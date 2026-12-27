-- Stage 6: the weekly review, the year summary and the closing of the year.
-- Applies on top of 0006, as the owner of its tables, without touching any row.
-- The published client keeps working: it gets the same answers from the same calls.
--
-- A closed year must read the same whenever it is read. Points never depended on
-- the date, but streaks and "expected to date" of a week of so many times wait
-- until the Monday after next; the year may be closed on January 2, before that.

-- ---------------------------------------------------------------------------
-- A closed year reads as if everything were final
--
-- plan_progress_base as in 0003 (still the calculation behind plan_progress),
-- except that a closed year is judged from January 4 at the earliest, when its
-- last week is over for good ("today" in the result stays the real date), and
-- that it also counts the complete weeks, so that year_summary does not have to
-- run habit_weeks() a second time.
-- ---------------------------------------------------------------------------

create or replace function public.plan_progress_base(p_plan uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_plan public.year_plans;
  v_today date;
  v_as_of date;
  v_open date[];
  v_result jsonb;
begin
  select * into v_plan from public.year_plans p where p.id = p_plan and p.user_id = auth.uid();
  if not found then
    raise exception 'not_found';
  end if;
  v_today := public.plan_today(v_plan.timezone);
  v_open := array(select public.open_dates(v_plan));
  v_as_of := case when v_plan.status = 'closed'
    then greatest(v_today, make_date(v_plan.year + 1, 1, 4)) else v_today end;

  with w as materialized (
    select * from public.habit_weeks(v_plan, v_as_of)
  ),
  habits as (
    select a.id, a.area_id, a.position, a.archived_at is not null as archived,
        public.week_start(greatest(
          least(v_today, make_date(v_plan.year, 12, 31)), a.starts_on, v_plan.starts_on)) as current_week
      from public.actions a
      where a.plan_id = p_plan and a.kind = 'habit'
  ),
  current_mode as (
    select h.id, h.current_week, w.mode
      from habits h join w on w.action_id = h.id and w.week_start = h.current_week
  ),
  -- Streaks only count since the current type of frequency: the unit changes with it.
  run_start as (
    select c.id, c.mode, c.current_week,
        coalesce(max(w.week_start) filter (where w.mode <> c.mode) + 7, min(w.week_start)) as first_week
      from current_mode c join w on w.action_id = c.id and w.week_start <= c.current_week
      group by c.id, c.mode, c.current_week
  ),
  run_weeks as (
    select r.id, w.week_start,
        w.in_streak and w.expected > 0 and case r.mode
          when 'days' then w.fails >= case when w.expected >= 3 then 2 else 1 end
          else v_as_of > w.week_start + 7 and w.done < w.expected
            and not (w.expected >= 3 and w.done = w.expected - 1)
        end as resets,
        case
          when not w.in_streak or w.expected = 0 then 0
          when r.mode = 'days' then w.done
          else (w.done = w.expected)::int
        end as adds,
        case when r.mode = 'days' then w.done_after_fail else 0 end as after_fail
      from run_start r
      join w on w.action_id = r.id and w.week_start between r.first_week and r.current_week
  ),
  last_reset as (
    select x.id, max(x.week_start) filter (where x.resets) as week from run_weeks x group by x.id
  ),
  streaks as (
    select x.id,
        sum(case
          when x.week_start = l.week then x.after_fail
          when l.week is null or x.week_start > l.week then x.adds
          else 0
        end) as count
      from run_weeks x join last_reset l on l.id = x.id
      group by x.id
  ),
  periods as (
    select w.action_id, v.period, sum(w.seal_done) as done, sum(w.seal_expected) as expected
      from w cross join lateral (values (0), (w.month)) as v (period)
      where v.period is not null
      group by w.action_id, v.period
  ),
  seals as (
    select h.id as action_id, m.period, coalesce(p.done, 0) as done, coalesce(p.expected, 0) as current,
        -- least() ignores a null: without a stored value it is the current one.
        least(s.expected, coalesce(p.expected, 0)) as expected
      from habits h
      cross join generate_series(0, 12) as m (period)
      left join periods p on p.action_id = h.id and p.period = m.period
      left join public.habit_seals s on s.action_id = h.id and s.period = m.period
  ),
  marks as (
    select s.action_id,
        jsonb_agg(
          case
            when s.current = 0 then 'none'
            when s.done * 5 >= s.expected * 4 then 'lit'
            else 'open'
          end order by s.period) filter (where s.period > 0) as months,
        bool_or(s.period = 0 and s.expected > 0 and s.done * 5 >= s.expected * 4) as sealed,
        max(case when s.period = 0 and s.expected > 0
          then least(1, round(s.done * 5.0 / (s.expected * 4), 4)) else 0 end) as progress
      from seals s
      group by s.action_id
  ),
  to_date as (
    select w.action_id, sum(w.to_date_done) as done, sum(w.to_date_expected) as expected
      from w group by w.action_id
  ),
  open_days as (
    select h.id as action_id,
        jsonb_agg(jsonb_build_object(
          'date', o.day,
          'available', coalesce(w.available & b.bit <> 0, false),
          'due', coalesce(w.due & b.bit <> 0, false),
          'marked', coalesce(w.marked & b.bit <> 0, false),
          'week', jsonb_build_object(
            'done', coalesce(w.done, 0),
            'expected', coalesce(w.expected, 0),
            -- Available and unmarked from that date to Sunday.
            'days_left', coalesce(bit_count((w.available & ~w.marked & ~(b.bit - 1))::bit(8))::int, 0))
        ) order by o.day desc) as days
      from habits h
      cross join unnest(v_open) as o (day)
      cross join lateral (select 1 << (extract(isodow from o.day)::int - 1) as bit) b
      left join w on w.action_id = h.id and w.week_start = public.week_start(o.day)
      group by h.id
  ),
  habit_rows as (
    select h.id, h.area_id, h.archived, m.progress, m.sealed as complete, h.position,
        jsonb_build_object(
          'action_id', h.id,
          'archived', h.archived,
          'has_history', exists (select 1 from public.habit_logs l where l.action_id = h.id),
          'days', coalesce(o.days, '[]'),
          'streak', jsonb_build_object(
            'count', coalesce(s.count, 0),
            'unit', case when c.mode = 'times' then 'weeks' else 'days' end),
          'done_to_date', coalesce(t.done, 0),
          'expected_to_date', coalesce(t.expected, 0),
          'progress', m.progress,
          'sealed', m.sealed,
          'months', m.months,
          'pause', (
            select jsonb_build_object('starts_on', p.starts_on, 'ends_on', p.ends_on)
              from public.habit_pauses p
              where p.action_id = h.id and p.ends_on >= v_today
              order by p.starts_on limit 1)
        ) as body
      from habits h
      join marks m on m.action_id = h.id
      left join current_mode c on c.id = h.id
      left join streaks s on s.id = h.id
      left join to_date t on t.action_id = h.id
      left join open_days o on o.action_id = h.id
  ),
  objective_rows as (
    select a.id, a.area_id, a.archived_at is not null as archived, a.position,
        a.completed_on is not null as complete,
        case
          when a.completed_on is not null then 1
          when t.total = 0 then 0
          else least(0.95, round(t.done::numeric / t.total, 4))
        end as progress,
        a.points_awarded, t.done > 0 as stepped
      from public.actions a
      cross join lateral (
        select count(*) as total, count(*) filter (where s.done) as done
          from public.objective_steps s where s.action_id = a.id
      ) t
      where a.plan_id = p_plan and a.kind = 'objective'
  ),
  area_rows as (
    select r.id, r.position, round(avg(x.progress), 4) as progress,
        coalesce(bool_and(x.complete), false) as complete
      from public.areas r
      left join (
        select h.area_id, h.progress, h.complete from habit_rows h where not h.archived
        union all
        select o.area_id, o.progress, o.complete from objective_rows o where not o.archived
      ) x on x.area_id = r.id
      where r.plan_id = p_plan and r.archived_at is null
      group by r.id, r.position
  ),
  totals as (
    select
      coalesce((select sum(10 * w.done + 20 * w.bonus::int) from w), 0)
        + coalesce((select sum(o.points_awarded) from objective_rows o), 0) as earned,
      coalesce((select sum(r.cost) from public.redemptions r where r.plan_id = p_plan), 0) as spent
  )
  select jsonb_build_object(
    'today', v_today,
    'open_dates', to_jsonb(v_open),
    'points', (
      select jsonb_build_object('balance', t.earned - t.spent, 'earned', t.earned, 'spent', t.spent)
        from totals t),
    'habits', coalesce((select jsonb_agg(h.body order by h.position, h.id) from habit_rows h), '[]'),
    'objectives', coalesce((
      select jsonb_agg(jsonb_build_object(
        'action_id', o.id,
        'archived', o.archived,
        'has_history', o.complete or o.stepped,
        'progress', o.progress,
        'points', o.points_awarded) order by o.position, o.id)
      from objective_rows o), '[]'),
    'areas', coalesce((
      select jsonb_agg(jsonb_build_object(
        'area_id', r.id, 'progress', r.progress, 'complete', r.complete) order by r.position)
      from area_rows r), '[]'),
    'center', (select round(avg(r.progress), 4) from area_rows r),
    -- One for each habit and week in which it met what was expected.
    'complete_weeks', (select count(*) from w where w.expected > 0 and w.done >= w.expected)
  ) into v_result;
  return v_result;
end
$$;

-- ---------------------------------------------------------------------------
-- Helpers (the client cannot call them)
-- ---------------------------------------------------------------------------

-- The weeks that can be reviewed: from the one of the start to the one of today
-- or of December 31, whichever comes first.
create function public.require_review_week(p_plan public.year_plans, p_week date)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_today date := public.plan_today(p_plan.timezone);
begin
  if p_plan.status = 'preparation' then
    raise exception 'plan_not_active';
  end if;
  if v_today < p_plan.starts_on then
    raise exception 'year_not_started';
  end if;
  if p_week is null
    or extract(isodow from p_week) <> 1
    or p_week < public.week_start(p_plan.starts_on)
    or p_week > public.week_start(least(v_today, make_date(p_plan.year, 12, 31)))
  then
    raise exception 'invalid_week';
  end if;
end
$$;

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------

create function public.week_review(p_plan uuid, p_week date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_plan public.year_plans;
  v_today date;
  v_closed boolean;
  v_first date;
  v_last date;
  v_default date;
  v_week date;
  v_open date[];
  v_ended boolean;
  v_result jsonb;
begin
  select * into v_plan from public.year_plans p where p.id = p_plan and p.user_id = auth.uid();
  if not found then
    raise exception 'not_found';
  end if;
  v_today := public.plan_today(v_plan.timezone);
  v_closed := v_plan.status = 'closed';
  v_first := public.week_start(v_plan.starts_on);
  v_last := public.week_start(least(v_today, make_date(v_plan.year, 12, 31)));
  -- The last finished week (on Sunday, the current one); the first one if none has.
  v_default := case when v_closed then v_last
    else greatest(v_first, least(v_last, public.week_start(v_today + 1) - 7)) end;
  v_week := coalesce(p_week, v_default);
  perform public.require_review_week(v_plan, v_week);
  v_open := array(select public.open_dates(v_plan));
  -- A closed year no longer changes, whatever the date.
  v_ended := v_closed or v_today > v_week + 6;

  with weeks as materialized (
    select * from public.habit_weeks(v_plan, v_today) w where w.week_start = v_week
  ),
  habits as (
    select a.id, a.title, a.icon, a.archived_at is not null as archived, r.mandala_id,
        public.week_start(greatest(a.starts_on, v_plan.starts_on)) as first_week,
        row_number() over (order by m.position, m.id, r.position, r.id, a.position, a.id) as place,
        w.mode, w.expected, w.done, w.available, w.due, w.marked
      from weeks w
      join public.actions a on a.id = w.action_id and a.user_id = auth.uid()
      join public.areas r on r.id = a.area_id
      join public.mandalas m on m.id = r.mandala_id
      where w.expected > 0 or w.marked <> 0
  ),
  rows as (
    select h.place, jsonb_build_object(
        'action_id', h.id,
        'title', h.title,
        'icon', h.icon,
        'mandala_id', h.mandala_id,
        'archived', h.archived,
        'mode', h.mode,
        'expected', h.expected,
        'done', h.done,
        'complete', h.expected > 0 and h.done >= h.expected,
        'days', (
          select jsonb_agg(
              case
                when h.marked & (1 << i) <> 0 then 'done'
                when h.due & (1 << i) = 0 then 'none'
                when v_plan.status = 'active' and (v_week + i >= v_today - 1 or v_week + i = any (v_open))
                  then 'open'
                else 'missed'
              end order by i)
            from generate_series(0, 6) as i)
      ) as body
      from habits h
  ),
  hardest as (
    select h.id
      from habits h
      where v_ended and not h.archived and h.expected >= 2 and h.done * 3 < h.expected * 2
        and h.first_week < v_week and bit_count((h.available)::bit(8)) >= 4
      order by h.done::numeric / h.expected, h.expected - h.done desc, h.place
      limit 1
  )
  select jsonb_build_object(
    'week_start', v_week,
    'first_week', v_first,
    'last_week', v_last,
    'default_week', v_default,
    'ended', v_ended,
    -- Nothing can be corrected after the next Monday, nor after January 1.
    'final', v_closed or (v_ended and v_today > least(v_week + 7, make_date(v_plan.year + 1, 1, 1))),
    'points',
      coalesce((select sum(10 * w.done + 20 * w.bonus::int) from weeks w), 0)
      + coalesce((select sum(a.points_awarded) from public.actions a
        where a.plan_id = p_plan and a.user_id = auth.uid()
          and public.week_start(a.completed_on) = v_week), 0),
    'habits', coalesce((select jsonb_agg(r.body order by r.place) from rows r), '[]'),
    'hardest', (select h.id from hardest h),
    'review', (
      select jsonb_build_object('worked', v.worked, 'hindered', v.hindered, 'adjust', v.adjust)
        from public.weekly_reviews v
        where v.plan_id = p_plan and v.user_id = auth.uid() and v.week_start = v_week)
  ) into v_result;
  return v_result;
end
$$;

-- A null answer is left as it was: another device may have written it.
create function public.save_review(p_plan uuid, p_week date, p_worked text, p_hindered text, p_adjust text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_plan public.year_plans;
begin
  v_plan := public.lock_own_plan(p_plan);
  perform public.require_review_week(v_plan, p_week);
  if p_worked is null and p_hindered is null and p_adjust is null then
    return;
  end if;
  insert into public.weekly_reviews as v (user_id, plan_id, week_start, worked, hindered, adjust)
    values (auth.uid(), p_plan, p_week,
      coalesce(p_worked, ''), coalesce(p_hindered, ''), coalesce(p_adjust, ''))
    on conflict (plan_id, week_start) do update set
      worked = coalesce(p_worked, v.worked),
      hindered = coalesce(p_hindered, v.hindered),
      adjust = coalesce(p_adjust, v.adjust);
end
$$;

-- Seals and lit months are those of the active habits, as the mandala shows them:
-- an archived one is only expected what came before archiving it.
create function public.year_summary(p_plan uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_plan public.year_plans;
  v_closes date;
  v_progress jsonb;
  v_result jsonb;
begin
  select * into v_plan from public.year_plans p where p.id = p_plan and p.user_id = auth.uid();
  if not found then
    raise exception 'not_found';
  end if;
  v_closes := make_date(v_plan.year + 1, 1, 2);
  -- The same figures the other screens show.
  v_progress := public.plan_progress_base(p_plan);

  with active as (
    select h.body
      from jsonb_array_elements(v_progress -> 'habits') as h (body)
      where not (h.body ->> 'archived')::boolean
  )
  select jsonb_build_object(
    -- The marks that count: those over the weekly number do not.
    'marks', coalesce((
      select sum((h.body ->> 'done_to_date')::int)
        from jsonb_array_elements(v_progress -> 'habits') as h (body)), 0),
    'complete_weeks', v_progress -> 'complete_weeks',
    'earned', v_progress -> 'points' -> 'earned',
    'spent', v_progress -> 'points' -> 'spent',
    'balance', v_progress -> 'points' -> 'balance',
    'objectives_done', count(*) filter (where a.completed_on is not null),
    'objectives_total', count(*) filter (where a.completed_on is not null or a.archived_at is null),
    'seals', (select count(*) from active h where (h.body ->> 'sealed')::boolean),
    'months_lit', (
      select count(*) from active h cross join jsonb_array_elements_text(h.body -> 'months') as m (state)
        where m.state = 'lit'),
    'redemptions', (select count(*) from public.redemptions r where r.plan_id = p_plan and r.user_id = auth.uid()),
    'can_close', v_plan.status = 'active' and public.plan_today(v_plan.timezone) >= v_closes,
    'closes_on', v_closes,
    'closed_at', v_plan.closed_at
  ) into v_result
    from public.actions a
    where a.plan_id = p_plan and a.user_id = auth.uid() and a.kind = 'objective';
  return v_result;
end
$$;

-- p_expected_balance: the points left that were shown on confirming.
create function public.close_year(p_plan uuid, p_expected_balance int)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_plan public.year_plans;
begin
  v_plan := public.lock_own_plan(p_plan);
  if v_plan.status <> 'active' then
    raise exception 'plan_not_active';
  end if;
  if public.plan_today(v_plan.timezone) < make_date(v_plan.year + 1, 1, 2) then
    raise exception 'close_too_early';
  end if;
  if public.plan_balance(v_plan) is distinct from p_expected_balance then
    raise exception 'balance_changed';
  end if;
  update public.year_plans set status = 'closed', closed_at = public.app_now()
    where id = p_plan and user_id = auth.uid();
end
$$;

-- ---------------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------------

-- save_review checks the week; the published app never wrote here directly.
revoke insert, update on public.weekly_reviews from authenticated;

-- plan_progress_base keeps its grants: nobody.
revoke all on function
  public.require_review_week(public.year_plans, date),
  public.week_review(uuid, date),
  public.save_review(uuid, date, text, text, text),
  public.year_summary(uuid),
  public.close_year(uuid, int)
from public, anon, authenticated;

grant execute on function
  public.week_review(uuid, date),
  public.save_review(uuid, date, text, text, text),
  public.year_summary(uuid),
  public.close_year(uuid, int)
to authenticated;
