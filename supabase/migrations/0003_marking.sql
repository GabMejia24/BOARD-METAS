-- Stage 3: marking habits, objectives, pauses, points, streaks and seals.
-- Applies on top of 0002, as the owner of its tables, without touching any row.
--
-- Nothing that can be computed is stored: points, streaks and progress come from
-- the marks. habit_weeks() is the only calculation, so the balance, the history
-- and the screen cannot disagree.

-- ---------------------------------------------------------------------------
-- Structure
-- ---------------------------------------------------------------------------

-- What was expected of a period when its seal was already earned (0 = the year).
create table public.habit_seals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  plan_id uuid not null,
  action_id uuid not null,
  period int not null check (period between 0 and 12),
  expected int not null check (expected > 0),
  foreign key (plan_id, user_id) references public.year_plans (id, user_id),
  foreign key (action_id, plan_id) references public.actions (id, plan_id),
  unique (action_id, period)
);

create index actions_plan on public.actions (plan_id);
create index habit_pauses_action on public.habit_pauses (action_id);
create index action_archives_action on public.action_archives (action_id);
create index redemptions_plan on public.redemptions (plan_id);

create trigger a_closed before insert or update or delete on public.habit_seals
  for each row execute function public.reject_closed_year();
create trigger b_immutable before update on public.habit_seals
  for each row execute function public.keep_immutable('id', 'user_id', 'plan_id', 'action_id', 'period');
create trigger c_kind before insert or update on public.habit_seals
  for each row execute function public.require_action_kind('habit');

alter table public.habit_seals enable row level security;
revoke all on table public.habit_seals from public, anon, authenticated;
grant select on table public.habit_seals to authenticated;
create policy owner_only on public.habit_seals for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- Helpers (the client cannot call them)
--
-- Security invoker: they only run inside security definer functions, after the
-- ownership of the plan or the action has been checked.
-- ---------------------------------------------------------------------------

-- One row per habit and week, from the start of the habit to December 31.
-- Weeks, not days: 64 habits over a year are 3,400 rows instead of 23,000. The
-- days of a week are a bit mask, bit 0 for Monday, and bit_count() counts them.
-- A helper function would not be inlined (search_path) and would cost too much.
--
-- "full" counts ignore pauses and archives. "seal" counts only discount the days
-- before today, so that a pause into the future gives nothing away.
--
-- A pause or an archive made after some marks must not take back what they had
-- already earned: each mark is also judged with only the days lost before it.
create function public.habit_weeks(p_plan public.year_plans, p_today date, p_action uuid default null)
returns table (
  action_id uuid,
  week_start date,
  mode text,
  expected int,
  done int,
  bonus boolean,
  in_streak boolean,
  seal_expected int,
  seal_done int,
  month int,
  fails int,
  done_after_fail int,
  to_date_done int,
  to_date_expected int,
  available int,
  due int,
  marked int
)
language sql stable
set search_path = ''
as $$
  with habits as (
    select a.id, greatest(a.starts_on, p_plan.starts_on) as first_day,
        make_date(p_plan.year, 12, 31) as last_day
      from public.actions a
      where a.plan_id = p_plan.id and a.kind = 'habit' and (p_action is null or a.id = p_action)
  ),
  away as (
    select x.action_id, x.from_day + g.i as day
      from (
        select s.action_id, s.starts_on as from_day, s.ends_on as to_day
          from public.habit_pauses s join habits h on h.id = s.action_id
        union all
        select s.action_id,
            greatest(public.local_date(s.archived_at, coalesce(p_plan.timezone, 'UTC')), make_date(p_plan.year, 1, 1)),
            coalesce(public.local_date(s.restored_at, coalesce(p_plan.timezone, 'UTC')) - 1, make_date(p_plan.year, 12, 31))
          from public.action_archives s join habits h on h.id = s.action_id
      ) x
      cross join lateral generate_series(0, least(x.to_day, make_date(p_plan.year, 12, 31)) - x.from_day) as g (i)
  ),
  away_weeks as (
    select w.action_id, public.week_start(w.day) as week,
        bit_or(1 << (extract(isodow from w.day)::int - 1)) as days
      from away w group by 1, 2
  ),
  log_weeks as (
    -- The Monday is written out: this runs once per mark.
    select l.action_id, l.log_date - (extract(isodow from l.log_date)::int - 1) as week,
        bit_or(1 << (extract(isodow from l.log_date)::int - 1)) as days
      from public.habit_logs l join habits h on h.id = l.action_id
      group by 1, 2
  ),
  schedules as (
    select c.action_id, c.effective_from, c.mode, c.times,
        coalesce((select bit_or(1 << (d - 1)) from unnest(c.weekdays) as d), 0) as days,
        lead(c.effective_from) over (partition by c.action_id order by c.effective_from) as next_from
      from public.habit_schedules c join habits h on h.id = c.action_id
  ),
  weeks as (
    select h.id as action_id, w.week, s.mode, s.times, s.days as scheduled,
        -- The days of this week between the start of the habit and December 31.
        ((2 << least(h.last_day - w.week, 6)) - 1) & ~((1 << greatest(h.first_day - w.week, 0)) - 1) as in_range,
        -- The days before today, and those that can no longer be marked.
        (1 << least(greatest(p_today - w.week, 0), 7)) - 1 as past,
        (1 << least(greatest(p_today - 1 - w.week, 0), 7)) - 1 as definitive
      from habits h
      cross join lateral (
        select public.week_start(h.first_day) + 7 * g.i as week
          from generate_series(0, (h.last_day - public.week_start(h.first_day)) / 7) as g (i)
      ) w
      -- The latest frequency in force by that Sunday.
      join schedules s on s.action_id = h.id and s.effective_from <= w.week + 6
        and (s.next_from is null or s.next_from > w.week + 6)
  ),
  masks as materialized (
    select w.*,
        coalesce(l.days, 0) & w.in_range as marked,
        -- A day with a mark is always available.
        coalesce(x.days, 0) & w.in_range & ~coalesce(l.days, 0) as lost
      from weeks w
      left join log_weeks l on l.action_id = w.action_id and l.week = w.week
      left join away_weeks x on x.action_id = w.action_id and x.week = w.week
  ),
  counts as materialized (
    select m.*,
        m.in_range & ~m.lost as available,
        m.scheduled & m.in_range & ~m.lost as due,
        m.lost & m.past as seal_lost,
        bit_count((m.in_range)::bit(8))::int as n_full,
        bit_count((m.in_range & ~m.lost)::bit(8))::int as n,
        bit_count((m.in_range & ~(m.lost & m.past))::bit(8))::int as n_seal,
        bit_count((m.marked)::bit(8))::int as marks,
        bit_count((m.scheduled & m.in_range)::bit(8))::int as due_full,
        bit_count((m.scheduled & m.marked)::bit(8))::int as due_done
      from masks m
  ),
  judged as materialized (
    select c.*, held.marks as held, held.complete as was_complete, seal.marks as seal_held
      from counts c
      -- Only a week that lost days can differ from the plain count.
      left join lateral (
        select
            max(least(bit_count((c.marked & ((2 << i) - 1))::bit(8))::int,
              public.week_quota(c.times, c.n_full - bit_count((c.lost & ((1 << i) - 1))::bit(8))::int))) as marks,
            bool_or(
              c.n_full - bit_count((c.lost & ((1 << i) - 1))::bit(8))::int > 3
              and case c.mode
                when 'times' then bit_count((c.marked & ((2 << i) - 1))::bit(8))::int
                  >= public.week_quota(c.times, c.n_full - bit_count((c.lost & ((1 << i) - 1))::bit(8))::int)
                else bit_count((c.scheduled & c.marked & ((2 << i) - 1))::bit(8))::int
                  >= greatest(1, c.due_full - bit_count((c.scheduled & c.lost & ((1 << i) - 1))::bit(8))::int)
              end) as complete
          from generate_series(0, 6) as i
          where c.lost <> 0 and c.marked & (1 << i) <> 0
      ) held on true
      left join lateral (
        select max(least(bit_count((c.marked & ((2 << i) - 1))::bit(8))::int,
            public.week_quota(c.times, c.n_full - bit_count((c.seal_lost & ((1 << i) - 1))::bit(8))::int))) as marks
          from generate_series(0, 6) as i
          where c.seal_lost <> 0 and c.mode = 'times' and c.marked & (1 << i) <> 0
      ) seal on true
  ),
  goals as materialized (
    select j.*,
        case j.mode
          when 'days' then bit_count((j.due)::bit(8))::int
          else greatest(public.week_quota(j.times, j.n), coalesce(j.held, 0))
        end as goal,
        case j.mode
          when 'days' then bit_count((j.scheduled & j.in_range & ~j.seal_lost)::bit(8))::int
          else greatest(public.week_quota(j.times, j.n_seal), coalesce(j.seal_held, 0),
            public.week_quota(j.times, j.n), coalesce(j.held, 0))
        end as seal_goal,
        case j.mode when 'days' then j.due_full else public.week_quota(j.times, j.n_full) end as full_goal,
        j.due & ~j.marked & j.definitive as failed
      from judged j
  ),
  results as materialized (
    select g.*, case g.mode when 'days' then g.due_done else least(g.marks, g.goal) end as made
      from goals g
  ),
  scored as materialized (
    select r.*,
        coalesce(
          (r.goal >= 1 and r.made = r.goal and r.n > 3)
          or (r.full_goal >= 1 and r.n_full > 3
            and case r.mode when 'days' then r.due_done else r.marks end >= r.full_goal)
          or r.was_complete, false) as has_bonus
      from results r
  )
  select s.action_id, s.week, s.mode, s.goal, s.made, s.has_bonus,
      s.n > 3 or s.has_bonus,
      s.seal_goal,
      case s.mode when 'days' then s.due_done else least(s.marks, s.seal_goal) end,
      case when s.in_range & ~s.seal_lost <> 0
        then extract(month from s.week + bit_count((((s.in_range & ~s.seal_lost) | ((s.in_range & ~s.seal_lost) >> 1) | ((s.in_range & ~s.seal_lost) >> 2) | ((s.in_range & ~s.seal_lost) >> 3) | ((s.in_range & ~s.seal_lost) >> 4) | ((s.in_range & ~s.seal_lost) >> 5) | ((s.in_range & ~s.seal_lost) >> 6)))::bit(8))::int - 1)::int
      end,
      bit_count((s.failed)::bit(8))::int,
      bit_count((s.due & s.marked & ~((s.failed) | ((s.failed) >> 1) | ((s.failed) >> 2) | ((s.failed) >> 3) | ((s.failed) >> 4) | ((s.failed) >> 5) | ((s.failed) >> 6)))::bit(8))::int,
      s.made,
      case
        when s.mode = 'days' then bit_count((s.due & (s.marked | s.definitive))::bit(8))::int
        when p_today > s.week + 7 then s.goal
        else s.made
      end,
      s.available, s.due, s.marked
    from scored s
$$;

create function public.plan_balance(p_plan public.year_plans)
returns bigint
language sql stable
set search_path = ''
as $$
  select
    coalesce((
      select sum(10 * w.done + 20 * w.bonus::int)
      from public.habit_weeks(p_plan, public.plan_today(p_plan.timezone)) w), 0)
    + coalesce((select sum(a.points_awarded) from public.actions a where a.plan_id = p_plan.id), 0)
    - coalesce((select sum(r.cost) from public.redemptions r where r.plan_id = p_plan.id), 0)
$$;

-- Undoing something is refused when the points it gave have already been spent.
create function public.require_unspent(p_plan public.year_plans, p_before bigint)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_after bigint := public.plan_balance(p_plan);
begin
  if v_after < 0 and v_after < p_before then
    raise exception 'points_spent';
  end if;
end
$$;

-- The days that can be marked or unmarked today.
create function public.open_dates(p_plan public.year_plans)
returns setof date
language plpgsql
stable
set search_path = ''
as $$
declare
  v_today date := public.plan_today(p_plan.timezone);
  v_activated date := public.local_date(p_plan.activated_at, coalesce(p_plan.timezone, 'UTC'));
begin
  if p_plan.status <> 'active' or v_today < p_plan.starts_on then
    return;
  end if;
  return query
    select u.day
      from (
        select v_today as day
        union
        select v_today - 1
        union
        -- Initial load: activated after day one, on that day and the next.
        select p_plan.starts_on + g.i
          from generate_series(0, v_activated - p_plan.starts_on - 1) as g (i)
          where v_today in (v_activated, v_activated + 1)
      ) u
      where u.day between p_plan.starts_on and make_date(p_plan.year, 12, 31)
      order by u.day desc;
end
$$;

-- The checks shared by marking and unmarking. Call with the plan locked.
create function public.require_loggable(p_action public.actions, p_plan public.year_plans)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if p_plan.status <> 'active' then
    raise exception 'plan_not_active';
  end if;
  if p_action.kind <> 'habit' then
    raise exception 'wrong_action_kind';
  end if;
end
$$;

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------

create function public.mark_habit(p_action uuid, p_date date)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action public.actions;
  v_plan public.year_plans;
  v_zone text;
  v_schedule public.habit_schedules;
begin
  v_action := public.lock_own_action(p_action);
  v_plan := public.lock_own_plan(v_action.plan_id);
  perform public.require_loggable(v_action, v_plan);
  if exists (select 1 from public.habit_logs l where l.action_id = p_action and l.log_date = p_date) then
    return;
  end if;
  if v_action.archived_at is not null then
    raise exception 'action_archived';
  end if;
  v_zone := v_plan.timezone;
  if p_date is null
    or p_date not in (select public.open_dates(v_plan))
    or p_date < v_action.starts_on
    or exists (
      select 1 from public.action_archives x
      where x.action_id = p_action
        and p_date >= public.local_date(x.archived_at, v_zone)
        and (x.restored_at is null or p_date < public.local_date(x.restored_at, v_zone)))
  then
    raise exception 'day_not_open';
  end if;
  if exists (
    select 1 from public.habit_pauses s
    where s.action_id = p_action and p_date between s.starts_on and s.ends_on
  ) then
    raise exception 'habit_paused';
  end if;
  select * into v_schedule from public.habit_schedules s
    where s.action_id = p_action and s.effective_from <= public.week_start(p_date) + 6
    order by s.effective_from desc limit 1;
  if v_schedule.mode = 'days' and not extract(isodow from p_date)::int = any (v_schedule.weekdays) then
    raise exception 'day_not_scheduled';
  end if;
  insert into public.habit_logs (user_id, plan_id, action_id, log_date, marked_at)
    values (auth.uid(), v_plan.id, p_action, p_date, public.app_now());
end
$$;

create function public.unmark_habit(p_action uuid, p_date date)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action public.actions;
  v_plan public.year_plans;
  v_before bigint;
begin
  v_action := public.lock_own_action(p_action);
  v_plan := public.lock_own_plan(v_action.plan_id);
  perform public.require_loggable(v_action, v_plan);
  if not exists (select 1 from public.habit_logs l where l.action_id = p_action and l.log_date = p_date) then
    return;
  end if;
  if v_action.archived_at is not null then
    raise exception 'action_archived';
  end if;
  if p_date not in (select public.open_dates(v_plan)) then
    raise exception 'day_not_open';
  end if;
  v_before := public.plan_balance(v_plan);
  delete from public.habit_logs where action_id = p_action and log_date = p_date and user_id = auth.uid();
  perform public.require_unspent(v_plan, v_before);
end
$$;

-- p_expected: the points shown on confirming; another device may have changed the size.
create function public.complete_objective(p_action uuid, p_expected int)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action public.actions;
  v_plan public.year_plans;
  v_today date;
  v_points int;
begin
  v_action := public.lock_own_action(p_action);
  v_plan := public.lock_own_plan(v_action.plan_id);
  if v_action.kind <> 'objective' then
    raise exception 'wrong_action_kind';
  end if;
  if v_action.archived_at is not null then
    raise exception 'action_archived';
  end if;
  if v_action.completed_on is not null then
    return v_action.points_awarded;
  end if;
  if v_plan.status <> 'active' then
    raise exception 'plan_not_active';
  end if;
  v_today := public.plan_today(v_plan.timezone);
  if v_today < make_date(v_plan.year, 1, 1) then
    raise exception 'year_not_started';
  end if;
  if v_today > make_date(v_plan.year + 1, 1, 1) then
    raise exception 'year_over';
  end if;
  v_points := case v_action.size when 'small' then 50 when 'medium' then 150 else 400 end;
  if p_expected is distinct from v_points then
    raise exception 'points_changed';
  end if;
  update public.actions
    set completed_on = least(v_today, make_date(v_plan.year, 12, 31)), points_awarded = v_points
    where id = p_action and user_id = auth.uid();
  return v_points;
end
$$;

create function public.reopen_objective(p_action uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action public.actions;
  v_plan public.year_plans;
  v_before bigint;
begin
  v_action := public.lock_own_action(p_action);
  v_plan := public.lock_own_plan(v_action.plan_id);
  if v_action.kind <> 'objective' then
    raise exception 'wrong_action_kind';
  end if;
  if v_action.archived_at is not null then
    raise exception 'action_archived';
  end if;
  if v_action.completed_on is null then
    return;
  end if;
  if v_plan.status <> 'active' then
    raise exception 'plan_not_active';
  end if;
  if public.plan_today(v_plan.timezone) > make_date(v_plan.year + 1, 1, 1) then
    raise exception 'year_over';
  end if;
  v_before := public.plan_balance(v_plan);
  update public.actions set completed_on = null, points_awarded = null
    where id = p_action and user_id = auth.uid();
  perform public.require_unspent(v_plan, v_before);
end
$$;

create function public.pause_habit(p_action uuid, p_ends_on date)
returns date
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action public.actions;
  v_plan public.year_plans;
  v_today date;
  v_starts date;
  v_ends date;
begin
  v_action := public.lock_own_action(p_action);
  v_plan := public.lock_own_plan(v_action.plan_id);
  perform public.require_loggable(v_action, v_plan);
  if v_action.archived_at is not null then
    raise exception 'action_archived';
  end if;
  v_today := public.plan_today(v_plan.timezone);
  if exists (select 1 from public.habit_pauses s where s.action_id = p_action and s.ends_on >= v_today) then
    raise exception 'already_paused';
  end if;
  v_starts := v_today;
  if exists (select 1 from public.habit_logs l where l.action_id = p_action and l.log_date = v_today) then
    v_starts := v_today + 1;
  end if;
  v_starts := greatest(v_starts, v_plan.starts_on, v_action.starts_on);
  v_ends := coalesce(p_ends_on, make_date(v_plan.year, 12, 31));
  if v_ends < v_starts or v_ends > make_date(v_plan.year, 12, 31) then
    raise exception 'invalid_pause_end';
  end if;
  insert into public.habit_pauses (user_id, plan_id, action_id, starts_on, ends_on)
    values (auth.uid(), v_plan.id, p_action, v_starts, v_ends);
  return v_starts;
end
$$;

create function public.resume_habit(p_action uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action public.actions;
  v_plan public.year_plans;
  v_today date;
  v_pause public.habit_pauses;
  v_before bigint;
begin
  v_action := public.lock_own_action(p_action);
  v_plan := public.lock_own_plan(v_action.plan_id);
  perform public.require_loggable(v_action, v_plan);
  if v_action.archived_at is not null then
    raise exception 'action_archived';
  end if;
  v_today := public.plan_today(v_plan.timezone);
  select * into v_pause from public.habit_pauses s
    where s.action_id = p_action and s.ends_on >= v_today
    order by s.starts_on limit 1;
  if not found then
    raise exception 'not_paused';
  end if;
  v_before := public.plan_balance(v_plan);
  if v_pause.starts_on >= v_today then
    delete from public.habit_pauses where id = v_pause.id;
  else
    update public.habit_pauses set ends_on = v_today - 1 where id = v_pause.id;
  end if;
  perform public.require_unspent(v_plan, v_before);
end
$$;

create function public.plan_progress(p_plan uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_plan public.year_plans;
  v_today date;
  v_open date[];
  v_result jsonb;
begin
  select * into v_plan from public.year_plans p where p.id = p_plan and p.user_id = auth.uid();
  if not found then
    raise exception 'not_found';
  end if;
  v_today := public.plan_today(v_plan.timezone);
  v_open := array(select public.open_dates(v_plan));

  with w as materialized (
    select * from public.habit_weeks(v_plan, v_today)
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
          else v_today > w.week_start + 7 and w.done < w.expected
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
    'center', (select round(avg(r.progress), 4) from area_rows r)
  ) into v_result;
  return v_result;
end
$$;

-- "total" is the net of the week's items, so the totals add up to the balance.
create function public.points_history(p_plan uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_plan public.year_plans;
  v_result jsonb;
begin
  select * into v_plan from public.year_plans p where p.id = p_plan and p.user_id = auth.uid();
  if not found then
    raise exception 'not_found';
  end if;

  with items as (
    select w.week_start as week, 1 as rank, null::date as day, a.id::text as tie,
        10 * w.done + 20 * w.bonus::int as points,
        jsonb_build_object(
          'kind', 'habit', 'action_id', a.id, 'title', a.title, 'icon', a.icon,
          'marks', w.done, 'points', 10 * w.done + 20 * w.bonus::int, 'bonus', 20 * w.bonus::int) as body
      from public.habit_weeks(v_plan, public.plan_today(v_plan.timezone)) w
      join public.actions a on a.id = w.action_id
      where w.done > 0 or w.bonus
    union all
    select public.week_start(a.completed_on), 2, a.completed_on, a.id::text, a.points_awarded,
        jsonb_build_object(
          'kind', 'objective', 'action_id', a.id, 'title', a.title, 'icon', a.icon,
          'points', a.points_awarded, 'date', a.completed_on)
      from public.actions a
      where a.plan_id = p_plan and a.completed_on is not null
    union all
    select public.week_start(d.day), 3, d.day, r.id::text, -r.cost,
        jsonb_build_object('kind', 'redemption', 'title', r.reward_name, 'points', -r.cost, 'date', d.day)
      from public.redemptions r
      cross join lateral (
        select public.local_date(r.redeemed_at, coalesce(v_plan.timezone, 'UTC')) as day
      ) d
      where r.plan_id = p_plan
  ),
  weeks as (
    select i.week, sum(i.points) as total, jsonb_agg(i.body order by i.rank, i.day, i.tie) as items
      from items i group by i.week
  )
  select coalesce(
      jsonb_agg(jsonb_build_object('week_start', w.week, 'total', w.total, 'items', w.items) order by w.week desc),
      '[]')
    into v_result from weeks w;
  return v_result;
end
$$;

-- As in 0002, plus: the seals already earned keep what was expected of them.
create or replace function public.set_habit_frequency(
  p_action uuid,
  p_mode text,
  p_weekdays smallint[],
  p_times int,
  p_from date
)
returns date
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action public.actions;
  v_plan public.year_plans;
  v_today date;
  v_date date;
  v_current public.habit_schedules;
  v_new public.habit_schedules;
  v_started boolean;
begin
  v_action := public.lock_own_action(p_action);
  v_plan := public.lock_own_plan(v_action.plan_id);
  if v_action.archived_at is not null then
    raise exception 'action_archived';
  end if;
  if v_action.kind <> 'habit' then
    raise exception 'wrong_action_kind';
  end if;
  v_date := public.next_frequency_date(v_action, v_plan);
  if v_date is null then
    raise exception 'frequency_change_too_late';
  end if;
  -- The date the user confirmed; the week may have turned since.
  if p_from is distinct from v_date then
    raise exception 'date_changed';
  end if;
  v_today := public.plan_today(v_plan.timezone);
  v_started := v_plan.status <> 'preparation'
    and v_today >= greatest(v_plan.starts_on, v_action.starts_on);

  insert into public.habit_seals as s (user_id, plan_id, action_id, period, expected)
    select auth.uid(), v_plan.id, p_action, x.period, least(o.expected, x.expected)
      from (
        select v.period, sum(w.seal_done) as done, sum(w.seal_expected)::int as expected
          from public.habit_weeks(v_plan, v_today, p_action) w
          cross join lateral (values (0), (w.month)) as v (period)
          where v.period is not null
          group by v.period
      ) x
      left join public.habit_seals o on o.action_id = p_action and o.period = x.period
      where x.expected > 0 and x.done * 5 >= least(o.expected, x.expected) * 4
  on conflict (action_id, period) do update set expected = least(s.expected, excluded.expected);

  -- Before the start the initial one is replaced; afterwards only what is pending.
  delete from public.habit_schedules s
    where s.action_id = p_action and s.user_id = auth.uid()
      and (not v_started or s.effective_from > v_today);
  insert into public.habit_schedules (user_id, plan_id, action_id, mode, weekdays, times, effective_from)
    values (auth.uid(), v_plan.id, p_action, p_mode, p_weekdays, p_times, v_date)
    returning * into v_new;

  if v_started then
    select * into v_current from public.habit_schedules s
      where s.action_id = p_action and s.user_id = auth.uid() and s.effective_from <= v_today
      order by s.effective_from desc limit 1;
    -- Both passed the table's check (no repeated days), so containment means equality.
    if found
      and v_current.mode = v_new.mode
      and v_current.times is not distinct from v_new.times
      and (v_new.mode <> 'days'
        or (v_current.weekdays @> v_new.weekdays and v_current.weekdays <@ v_new.weekdays))
    then
      delete from public.habit_schedules s where s.id = v_new.id;
    end if;
  end if;
  return v_date;
end
$$;

create or replace function public.delete_unused_action(p_action uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action public.actions;
begin
  v_action := public.lock_own_action(p_action);
  if v_action.completed_on is not null
    or exists (select 1 from public.habit_logs l where l.action_id = p_action)
    or exists (select 1 from public.objective_steps s where s.action_id = p_action and s.done)
  then
    raise exception 'action_has_history';
  end if;

  delete from public.habit_schedules where action_id = p_action and user_id = auth.uid();
  delete from public.habit_pauses where action_id = p_action and user_id = auth.uid();
  delete from public.habit_seals where action_id = p_action and user_id = auth.uid();
  perform pg_catalog.set_config('app.deleting_action', p_action::text, true);
  delete from public.objective_steps where action_id = p_action and user_id = auth.uid();
  perform pg_catalog.set_config('app.deleting_action', '', true);
  delete from public.action_archives where action_id = p_action and user_id = auth.uid();
  delete from public.actions where id = p_action and user_id = auth.uid();
end
$$;

-- ---------------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------------

revoke all on function
  public.habit_weeks(public.year_plans, date, uuid),
  public.plan_balance(public.year_plans),
  public.require_unspent(public.year_plans, bigint),
  public.open_dates(public.year_plans),
  public.require_loggable(public.actions, public.year_plans),
  public.mark_habit(uuid, date),
  public.unmark_habit(uuid, date),
  public.complete_objective(uuid, int),
  public.reopen_objective(uuid),
  public.pause_habit(uuid, date),
  public.resume_habit(uuid),
  public.plan_progress(uuid),
  public.points_history(uuid)
from public, anon, authenticated;

grant execute on function
  public.mark_habit(uuid, date),
  public.unmark_habit(uuid, date),
  public.complete_objective(uuid, int),
  public.reopen_objective(uuid),
  public.pause_habit(uuid, date),
  public.resume_habit(uuid),
  public.plan_progress(uuid),
  public.points_history(uuid)
to authenticated;
