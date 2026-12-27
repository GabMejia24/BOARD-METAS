-- Stage 5: rewards, spent points that stay earned, and the closing of the night.
-- Applies on top of 0005, as the owner of its tables, without touching any row.
-- The published client keeps working: it goes on inserting and archiving rewards
-- with direct writes, and the server function calls claim_reminders as before.

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------

-- As for areas and actions: a direct write takes the plan before the reward, or
-- it could deadlock with a redemption, which takes them in that order.
create trigger a_lock_plan before update or delete on public.rewards
  for each statement execute function public.lock_plans_for_write();

-- ---------------------------------------------------------------------------
-- Helpers (the client cannot call them)
-- ---------------------------------------------------------------------------

create function public.lock_own_reward(p_reward uuid)
returns public.rewards
language plpgsql
set search_path = ''
as $$
declare
  v_reward public.rewards;
begin
  select * into v_reward from public.rewards w where w.id = p_reward and w.user_id = auth.uid();
  if not found then
    raise exception 'not_found';
  end if;
  perform public.lock_own_plan(v_reward.plan_id);
  select * into v_reward from public.rewards w where w.id = p_reward and w.user_id = auth.uid();
  if not found then
    raise exception 'not_found';
  end if;
  return v_reward;
end
$$;

-- The redemption this request of the caller already made; null if it is new.
create function public.redeemed_by_request(p_reward uuid, p_request uuid)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_op public.processed_ops;
begin
  select * into v_op from public.processed_ops o where o.user_id = auth.uid() and o.op_id = p_request;
  if not found then
    return null;
  end if;
  if v_op.kind <> 'redeem' or v_op.result ->> 'reward_id' is distinct from p_reward::text then
    raise exception 'request_reused';
  end if;
  return (v_op.result ->> 'redemption_id')::uuid;
end
$$;

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------

-- p_expected_cost: the cost shown on confirming; another device may have changed it.
-- p_request: what was asked is written down in processed_ops, by account, and
-- kept when the redemption is undone: a late retry must not charge again.
create function public.redeem_reward(p_reward uuid, p_expected_cost int, p_request uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reward public.rewards;
  v_plan public.year_plans;
  v_id uuid;
begin
  -- Before asking for the reward: it may have been deleted since, or its year closed.
  v_id := public.redeemed_by_request(p_reward, p_request);
  if v_id is not null then
    return v_id;
  end if;
  v_reward := public.lock_own_reward(p_reward);
  v_plan := public.lock_own_plan(v_reward.plan_id);
  if p_request is null then
    raise exception 'invalid_request';
  end if;
  -- After the lock: a repeat that had to wait sees what the first one did.
  v_id := public.redeemed_by_request(p_reward, p_request);
  if v_id is not null then
    return v_id;
  end if;

  if v_plan.status <> 'active' then
    raise exception 'plan_not_active';
  end if;
  if public.plan_today(v_plan.timezone) < v_plan.starts_on then
    raise exception 'year_not_started';
  end if;
  if v_reward.archived_at is not null then
    raise exception 'reward_archived';
  end if;
  if p_expected_cost is distinct from v_reward.cost then
    raise exception 'cost_changed';
  end if;
  if public.plan_balance(v_plan) < v_reward.cost then
    raise exception 'not_enough_points';
  end if;

  insert into public.redemptions (user_id, plan_id, reward_id, reward_name, cost, redeemed_at)
    values (auth.uid(), v_plan.id, p_reward, v_reward.name, v_reward.cost, public.app_now())
    returning id into v_id;
  insert into public.processed_ops (user_id, op_id, kind, result)
    values (auth.uid(), p_request, 'redeem', jsonb_build_object('reward_id', p_reward, 'redemption_id', v_id));
  return v_id;
end
$$;

create function public.undo_redemption(p_redemption uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_redemption public.redemptions;
  v_plan public.year_plans;
begin
  select * into v_redemption from public.redemptions r where r.id = p_redemption and r.user_id = auth.uid();
  if not found then
    raise exception 'not_found';
  end if;
  v_plan := public.lock_own_plan(v_redemption.plan_id);
  select * into v_redemption from public.redemptions r where r.id = p_redemption and r.user_id = auth.uid();
  if not found then
    raise exception 'not_found';
  end if;
  if public.local_date(v_redemption.redeemed_at, coalesce(v_plan.timezone, 'UTC'))
    <> public.plan_today(v_plan.timezone)
  then
    raise exception 'undo_too_late';
  end if;
  delete from public.redemptions where id = p_redemption and user_id = auth.uid();
end
$$;

create function public.archive_reward(p_reward uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reward public.rewards;
begin
  v_reward := public.lock_own_reward(p_reward);
  if v_reward.archived_at is not null then
    raise exception 'reward_archived';
  end if;
  update public.rewards set archived_at = public.app_now() where id = p_reward and user_id = auth.uid();
end
$$;

create function public.restore_reward(p_reward uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reward public.rewards;
begin
  v_reward := public.lock_own_reward(p_reward);
  if v_reward.archived_at is null then
    raise exception 'reward_not_archived';
  end if;
  update public.rewards set archived_at = null where id = p_reward and user_id = auth.uid();
end
$$;

create function public.delete_unused_reward(p_reward uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.lock_own_reward(p_reward);
  if exists (select 1 from public.redemptions r where r.reward_id = p_reward) then
    raise exception 'reward_has_history';
  end if;
  delete from public.rewards where id = p_reward and user_id = auth.uid();
end
$$;

-- Points a week brings, to say how many weeks a reward is away. 'recent': the
-- average of the last 4 finished weeks of the year, from habit_weeks and the
-- objectives, as in points_history. 'planned', while no week has finished: what
-- the habits would give if all were met (10 a time and 20 for the week).
create function public.points_pace(p_plan uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_plan public.year_plans;
  v_today date;
  v_starts date;
  v_day date;
  v_weekly float8;
begin
  select * into v_plan from public.year_plans p where p.id = p_plan and p.user_id = auth.uid();
  if not found then
    raise exception 'not_found';
  end if;
  v_today := public.plan_today(v_plan.timezone);
  v_starts := coalesce(v_plan.starts_on, make_date(v_plan.year, 1, 1));

  if v_plan.status <> 'preparation' then
    with finished as (
      select public.week_start(v_starts) + 7 * g.i as week
        from generate_series(0,
          (least(public.week_start(v_today) - 7, make_date(v_plan.year, 12, 31)) - public.week_start(v_starts)) / 7
        ) as g (i)
        -- Dividing a negative number of days by 7 rounds towards 0.
        where public.week_start(v_today) > public.week_start(v_starts)
        order by 1 desc
        limit 4
    ),
    earned as (
      select w.week_start as week, 10 * w.done + 20 * w.bonus::int as points
        from public.habit_weeks(v_plan, v_today) w
      union all
      select public.week_start(a.completed_on), a.points_awarded
        from public.actions a where a.plan_id = p_plan and a.completed_on is not null
    )
    select sum(coalesce(e.points, 0))::float8 / count(distinct f.week)
      into v_weekly
      from finished f left join earned e on e.week = f.week;
    if v_weekly is not null then
      return jsonb_build_object('weekly', v_weekly, 'basis', 'recent');
    end if;
  end if;

  v_day := greatest(v_today, v_starts);
  select coalesce(sum(10 * case s.mode when 'days' then cardinality(s.weekdays) else s.times end + 20), 0)
    into v_weekly
    from public.actions a
    cross join lateral (
      -- The frequency in force by that Sunday, as habit_weeks takes it.
      select c.mode, c.weekdays, c.times from public.habit_schedules c
        where c.action_id = a.id and c.effective_from <= public.week_start(v_day) + 6
        order by c.effective_from desc limit 1
    ) s
    where a.plan_id = p_plan and a.kind = 'habit' and a.archived_at is null
      and not exists (
        select 1 from public.habit_pauses h
        where h.action_id = a.id and v_day between h.starts_on and h.ends_on);
  return jsonb_build_object('weekly', v_weekly, 'basis', 'planned');
end
$$;

-- ---------------------------------------------------------------------------
-- Points already spent
--
-- A week judged with days lost can have paid its bonus: an archive or a pause
-- leaves fewer to meet. Giving those days back raises what was expected, and
-- losing more can leave a short week, which pays none. Each function that does
-- either is as it was, plus the rule that unmarking already follows. restore_area
-- goes through restore_area_to, and resume_habit has had the rule since 0003.
-- ---------------------------------------------------------------------------

create or replace function public.archive_action(p_action uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_plan public.year_plans;
  v_before bigint;
  v_action public.actions;
  v_now timestamptz := public.app_now();
begin
  v_action := public.lock_own_action(p_action);
  if v_action.archived_at is not null then
    raise exception 'action_archived';
  end if;
  v_plan := public.lock_own_plan(v_action.plan_id);
  v_before := public.plan_balance(v_plan);
  update public.actions set archived_at = v_now where id = p_action and user_id = auth.uid();
  insert into public.action_archives (user_id, plan_id, action_id, archived_at)
    values (auth.uid(), v_action.plan_id, p_action, v_now);
  perform public.require_unspent(v_plan, v_before);
end
$$;

create or replace function public.restore_action(p_action uuid, p_area uuid, p_position int)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_plan public.year_plans;
  v_before bigint;
  v_action public.actions;
begin
  v_action := public.lock_own_action(p_action);
  if v_action.archived_at is null then
    raise exception 'action_not_archived';
  end if;
  perform public.require_target_area(p_area, v_action.plan_id);
  if exists (
    select 1 from public.actions a
    where a.area_id = p_area and a.position = p_position and a.archived_at is null
  ) then
    raise exception 'square_taken';
  end if;
  v_plan := public.lock_own_plan(v_action.plan_id);
  v_before := public.plan_balance(v_plan);
  update public.actions
    set archived_at = null, area_id = p_area, position = p_position
    where id = p_action and user_id = auth.uid();
  -- now() is when the transaction began, which may be before an archive it waited for.
  update public.action_archives
    set restored_at = greatest(public.app_now(), archived_at)
    where action_id = p_action and user_id = auth.uid() and restored_at is null;
  perform public.require_unspent(v_plan, v_before);
end
$$;

create or replace function public.remove_area(p_area uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_plan public.year_plans;
  v_before bigint;
  v_area public.areas;
  v_now timestamptz := public.app_now();
begin
  v_area := public.lock_own_area(p_area);
  if v_area.archived_at is not null then
    raise exception 'area_archived';
  end if;
  if not exists (select 1 from public.actions a where a.area_id = p_area) then
    delete from public.areas where id = p_area and user_id = auth.uid();
    return 'deleted';
  end if;

  v_plan := public.lock_own_plan(v_area.plan_id);
  v_before := public.plan_balance(v_plan);
  insert into public.action_archives (user_id, plan_id, action_id, archived_at)
    select a.user_id, a.plan_id, a.id, v_now from public.actions a
    where a.area_id = p_area and a.user_id = auth.uid() and a.archived_at is null;
  update public.actions set archived_at = v_now
    where area_id = p_area and user_id = auth.uid() and archived_at is null;
  update public.areas set archived_at = v_now where id = p_area and user_id = auth.uid();
  perform public.require_unspent(v_plan, v_before);
  return 'archived';
end
$$;

create or replace function public.restore_area_to(p_area uuid, p_mandala uuid, p_position int)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_plan public.year_plans;
  v_before bigint;
  v_area public.areas;
begin
  v_area := public.lock_own_area(p_area);
  if v_area.archived_at is null then
    raise exception 'area_not_archived';
  end if;
  perform public.require_target_mandala(p_mandala, v_area.plan_id);
  if exists (
    select 1 from public.areas r
    where r.mandala_id = p_mandala and r.position = p_position and r.archived_at is null
      and r.user_id = auth.uid()
  ) then
    raise exception 'square_taken';
  end if;
  v_plan := public.lock_own_plan(v_area.plan_id);
  v_before := public.plan_balance(v_plan);
  -- The area first: guard_action refuses an active action in an archived area.
  update public.areas set archived_at = null, mandala_id = p_mandala, position = p_position
    where id = p_area and user_id = auth.uid();
  with restored as (
    update public.actions set archived_at = null
      where area_id = p_area and user_id = auth.uid() and archived_at = v_area.archived_at
      returning id
  )
  update public.action_archives x
    set restored_at = greatest(public.app_now(), x.archived_at)
    from restored
    where x.action_id = restored.id and x.user_id = auth.uid() and x.restored_at is null;
  perform public.require_unspent(v_plan, v_before);
end
$$;

create or replace function public.remove_mandala(p_mandala uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_plan public.year_plans;
  v_before bigint;
  v_mandala public.mandalas;
  v_now timestamptz := public.app_now();
begin
  v_mandala := public.lock_own_mandala(p_mandala);
  if v_mandala.archived_at is not null then
    raise exception 'mandala_archived';
  end if;
  if not exists (
    select 1 from public.mandalas m
    where m.plan_id = v_mandala.plan_id and m.id <> p_mandala and m.archived_at is null
      and m.user_id = auth.uid()
  ) then
    raise exception 'last_mandala';
  end if;

  if not exists (select 1 from public.areas r where r.mandala_id = p_mandala) then
    delete from public.mandalas where id = p_mandala and user_id = auth.uid();
    -- No trigger on delete (the account cascade must not write): the goal of the
    -- mandala that is now first is copied here.
    update public.year_plans p set central_goal = f.goal
      from (
        select m.goal from public.mandalas m
        where m.plan_id = v_mandala.plan_id and m.archived_at is null
        order by m.position limit 1
      ) f
      where p.id = v_mandala.plan_id and p.central_goal is distinct from f.goal;
    return 'deleted';
  end if;

  v_plan := public.lock_own_plan(v_mandala.plan_id);
  v_before := public.plan_balance(v_plan);
  insert into public.action_archives (user_id, plan_id, action_id, archived_at)
    select a.user_id, a.plan_id, a.id, v_now
    from public.actions a join public.areas r on r.id = a.area_id
    where r.mandala_id = p_mandala and a.user_id = auth.uid() and a.archived_at is null;
  update public.actions a set archived_at = v_now
    from public.areas r
    where r.id = a.area_id and r.mandala_id = p_mandala
      and a.user_id = auth.uid() and a.archived_at is null;
  update public.areas set archived_at = v_now
    where mandala_id = p_mandala and user_id = auth.uid() and archived_at is null;
  update public.mandalas set archived_at = v_now where id = p_mandala and user_id = auth.uid();
  perform public.require_unspent(v_plan, v_before);
  return 'archived';
end
$$;

create or replace function public.restore_mandala(p_mandala uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_plan public.year_plans;
  v_before bigint;
  v_mandala public.mandalas;
  v_areas uuid[];
begin
  v_mandala := public.lock_own_mandala(p_mandala);
  if v_mandala.archived_at is null then
    raise exception 'mandala_not_archived';
  end if;
  v_plan := public.lock_own_plan(v_mandala.plan_id);
  v_before := public.plan_balance(v_plan);
  -- Outside in: the guards refuse an active row inside an archived one.
  update public.mandalas
    set archived_at = null, position = public.free_mandala_position(v_mandala.plan_id)
    where id = p_mandala and user_id = auth.uid();
  with restored as (
    update public.areas set archived_at = null
      where mandala_id = p_mandala and user_id = auth.uid() and archived_at = v_mandala.archived_at
      returning id
  )
  select array_agg(restored.id) into v_areas from restored;
  with restored as (
    update public.actions set archived_at = null
      where area_id = any (v_areas) and user_id = auth.uid() and archived_at = v_mandala.archived_at
      returning id
  )
  update public.action_archives x
    set restored_at = greatest(public.app_now(), x.archived_at)
    from restored
    where x.action_id = restored.id and x.user_id = auth.uid() and x.restored_at is null;
  perform public.require_unspent(v_plan, v_before);
end
$$;

create or replace function public.pause_habit(p_action uuid, p_ends_on date)
returns date
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before bigint;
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
  v_before := public.plan_balance(v_plan);
  insert into public.habit_pauses (user_id, plan_id, action_id, starts_on, ends_on)
    values (auth.uid(), v_plan.id, p_action, v_starts, v_ends);
  perform public.require_unspent(v_plan, v_before);
  return v_starts;
end
$$;

-- ---------------------------------------------------------------------------
-- The closing of the night
--
-- As in 0005, except for what the closing counts. A habit of so many times a
-- week is only "of today" if it was marked today or there is no day to spare:
-- with room left it was not promised for tonight. The hour of the mandala still
-- triggers the comeback message while anything is pending, closing or not.
-- ---------------------------------------------------------------------------

create or replace function public.claim_reminders(p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_claims text := current_setting('request.jwt.claims', true);
  v_sub text := current_setting('request.jwt.claim.sub', true);
  v_plan public.year_plans;
  v_date date;
  v_floor date;
  v_activated date;
  v_loading boolean;
  v_progress jsonb;
  v_items jsonb;
  v_result jsonb := '[]';
begin
  -- One run at a time: the second one sees what the first one claimed.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('claim_reminders', 0));
  delete from public.reminder_log l where l.local_date < (p_now at time zone 'UTC')::date - 30;

  for v_plan in
    select p.* from public.year_plans p
    where p.status = 'active'
      and exists (select 1 from public.push_devices d where d.user_id = p.user_id)
    order by p.id
    for share
  loop
    v_date := public.local_date(p_now, v_plan.timezone);
    continue when v_date < v_plan.starts_on or v_date > make_date(v_plan.year, 12, 31);
    -- Anything at this hour? An hour late is too late, and so is the next day.
    continue when not exists (
      select 1
        from public.mandalas m
        left join public.areas r on r.mandala_id = m.id and r.archived_at is null
        left join public.actions a on a.area_id = r.id and a.archived_at is null and a.kind = 'habit'
        cross join lateral (values (m.reminder_time), (a.reminder_time)) as t (at_time)
       where m.plan_id = v_plan.id and m.archived_at is null and m.reminders_on
         and (v_date + t.at_time) at time zone v_plan.timezone > p_now - interval '1 hour'
         and (v_date + t.at_time) at time zone v_plan.timezone <= p_now
    );

    -- plan_progress_base reads the caller: this run speaks for the owner of the plan.
    perform set_config('request.jwt.claims', jsonb_build_object('sub', v_plan.user_id)::text, true);
    perform set_config('request.jwt.claim.sub', v_plan.user_id::text, true);
    v_progress := public.plan_progress_base(v_plan.id);
    continue when (v_progress ->> 'today')::date <> v_date;

    -- Days before the app was in use are nobody's broken promise.
    v_activated := public.local_date(v_plan.activated_at, v_plan.timezone);
    v_floor := greatest(v_plan.starts_on, v_activated);
    -- The two days of the initial load, when older days can still be marked.
    v_loading := coalesce(v_activated > v_plan.starts_on and v_date - v_activated in (0, 1), false);

    with weeks as materialized (
      select * from public.habit_weeks(v_plan, v_date)
    ),
    days as (
      select w.action_id, w.mode, w.week_start, w.week_start + g.i as day,
          w.available & (1 << g.i) <> 0 as available,
          w.due & (1 << g.i) <> 0 as due,
          w.marked & (1 << g.i) <> 0 as marked
        from weeks w cross join generate_series(0, 6) as g (i)
    ),
    last_mark as (
      select coalesce(max(l.log_date), v_floor - 1) as day
        from public.habit_logs l where l.plan_id = v_plan.id and l.log_date <= v_date
    ),
    idle as (
      select count(distinct d.day)::int as n
        from days d cross join last_mark k
       where d.available and d.day >= v_floor and d.day < v_date and d.day > k.day
    ),
    -- Something was really left undone since then: a fixed day that can no longer
    -- be marked, or a week of so many times that ended short of it.
    owed as (
      select exists (
        select 1
          from days d
          join public.actions a on a.id = d.action_id and a.archived_at is null
          cross join last_mark k
         where d.due and not d.marked and d.day >= v_floor and d.day > k.day and d.day < v_date - 1
      ) or exists (
        select 1
          from weeks w
          join public.actions a on a.id = w.action_id and a.archived_at is null
          cross join last_mark k
         where w.mode = 'times' and w.done < w.expected and w.week_start >= v_floor
           and w.week_start + 6 > k.day and v_date > w.week_start + 7
      ) as yes
    ),
    -- Fixed days only: how many in a row, before today, were left unmarked.
    missed as (
      select d.action_id, count(*)::int as n
        from days d
       where d.due and d.day >= v_floor and d.day < v_date
         and d.day > coalesce(
           (select max(k.day) from days k
             where k.action_id = d.action_id and k.day < v_date and (k.marked or k.mode = 'times')),
           v_floor - 1)
       group by d.action_id
    ),
    habits as (
      select a.id, a.title, a.reminder_time as at_time, m.id as mandala_id, a.position as square,
          m.position as mandala_position, r.position as area_position,
          h.body -> 'streak' ->> 'unit' as unit,
          (h.body -> 'streak' ->> 'count')::int as streak,
          (t.day ->> 'marked')::boolean as marked,
          (t.day ->> 'available')::boolean and case h.body -> 'streak' ->> 'unit'
            when 'days' then (t.day ->> 'due')::boolean
            else (t.day ->> 'marked')::boolean
              or (t.day -> 'week' ->> 'done')::int < (t.day -> 'week' ->> 'expected')::int
          end as today,
          (t.day -> 'week' ->> 'done')::int as week_done,
          (t.day -> 'week' ->> 'expected')::int as week_expected,
          (t.day -> 'week' ->> 'days_left')::int as days_left
        from jsonb_array_elements(v_progress -> 'habits') as h (body)
        cross join lateral jsonb_array_elements(h.body -> 'days') as t (day)
        join public.actions a on a.id = (h.body ->> 'action_id')::uuid and a.archived_at is null
        join public.areas r on r.id = a.area_id and r.archived_at is null
        join public.mandalas m on m.id = r.mandala_id and m.archived_at is null and m.reminders_on
       where (t.day ->> 'date')::date = v_date
    ),
    -- At risk: today's mark keeps the streak and leaving today blank loses it, by
    -- the rules of habit_weeks. Yesterday can still be marked, so while it is
    -- blank that is not certain either way (today may be spare, or the streak
    -- only be saved by yesterday too): then nothing is said about the streak.
    pending as (
      select p.*,
          coalesce(x.n, 0) as missed,
          coalesce(not v_loading and p.streak >= 2 and w.in_streak and case p.unit
            when 'days' then
              -- No miss left to forgive this week.
              (w.expected < 3 or w.fails >= 1)
              and not coalesce(y.due and not y.marked and (
                y.week_start = w.week_start
                or (l.in_streak and (l.expected < 3 or l.fails >= 1))), false)
            else
              -- Every day left is needed, after the miss that is forgiven.
              p.week_expected - p.week_done - (p.week_expected >= 3)::int > 0
              and p.days_left = p.week_expected - p.week_done - (p.week_expected >= 3)::int
              and not coalesce(case when y.week_start = w.week_start
                then y.available and not y.marked
                else l.in_streak and l.expected - l.done - (l.expected >= 3)::int > 0
              end, false)
          end, false) as at_risk
        from habits p
        left join weeks w on w.action_id = p.id and w.week_start = public.week_start(v_date)
        left join days y on y.action_id = p.id and y.day = v_date - 1
        left join weeks l on l.action_id = p.id and l.week_start = y.week_start and l.week_start < w.week_start
        left join missed x on x.action_id = p.id
       where p.today and not p.marked
    ),
    facts as (
      select p.*,
          -- Unmarked, and leaving it for another day is not possible.
          p.unit = 'days' or p.days_left <= p.week_expected - p.week_done as tonight,
          jsonb_build_object('title', p.title, 'streak', p.streak, 'unit', p.unit,
            'at_risk', p.at_risk, 'missed', p.missed) as body
        from pending p
    ),
    triggers as (
      select 'habit'::text as kind, f.id as ref, f.at_time, f.mandala_position, f.area_position, f.square,
          f.body, f.title, true as send
        from facts f
       where (v_date + f.at_time) at time zone v_plan.timezone > p_now - interval '1 hour'
         and (v_date + f.at_time) at time zone v_plan.timezone <= p_now
      union all
      select 'closing', m.id, m.reminder_time, m.position, 0, 0,
          jsonb_build_object(
            'mandala', m.name,
            'total', (select count(*) from habits h where h.mandala_id = m.id and h.today and h.marked)
              + (select count(*) from facts f where f.mandala_id = m.id and f.tonight),
            'done', (select count(*) from habits h where h.mandala_id = m.id and h.today and h.marked),
            'pending', (select jsonb_agg(f.body order by f.area_position, f.square)
              from facts f where f.mandala_id = m.id and f.tonight)),
          (select f.title from facts f where f.mandala_id = m.id order by f.area_position, f.square limit 1),
          exists (select 1 from facts f where f.mandala_id = m.id and f.tonight)
        from public.mandalas m
       where m.plan_id = v_plan.id and m.archived_at is null and m.reminders_on
         and (v_date + m.reminder_time) at time zone v_plan.timezone > p_now - interval '1 hour'
         and (v_date + m.reminder_time) at time zone v_plan.timezone <= p_now
         and exists (select 1 from facts f where f.mandala_id = m.id)
    ),
    -- After 5 days without a mark and with something owed, a single message
    -- about a single habit.
    back as (
      select i.n >= 5 and o.yes as yes, i.n as idle from idle i cross join owed o
    ),
    chosen as (
      (select 'comeback'::text as kind, v_plan.id as ref, t.at_time,
          jsonb_build_object('title', t.title, 'idle', b.idle) as body
        from triggers t cross join back b
       where b.yes
       order by t.at_time, t.mandala_position, t.area_position, t.square
       limit 1)
      union all
      select t.kind, t.ref, t.at_time, t.body from triggers t cross join back b where not b.yes and t.send
    ),
    claimed as (
      insert into public.reminder_log (user_id, device_id, local_date, kind, ref)
        select v_plan.user_id, d.id, v_date, c.kind, c.ref
          from chosen c cross join public.push_devices d
         where d.user_id = v_plan.user_id
      on conflict (device_id, local_date, kind, ref) do nothing
      returning id, device_id, kind, ref
    )
    select coalesce(jsonb_agg(jsonb_build_object(
        'log_id', k.id,
        'device_id', d.id,
        'endpoint', d.endpoint,
        'p256dh', d.p256dh,
        'auth', d.auth,
        'level', coalesce(
          (select s.level from public.reminder_settings s where s.user_id = v_plan.user_id), 'hard'),
        'kind', k.kind,
        'ref', k.ref,
        'date', v_date,
        -- An hour after its time, and never into the next day.
        'expires_at', least(
          (v_date + c.at_time) at time zone v_plan.timezone + interval '1 hour',
          (v_date + 1)::timestamp at time zone v_plan.timezone),
        'facts', c.body)), '[]')
      into v_items
      from claimed k
      join chosen c on c.kind = k.kind and c.ref = k.ref
      join public.push_devices d on d.id = k.device_id;
    v_result := v_result || v_items;
  end loop;

  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
  return v_result;
end
$$;

-- ---------------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------------

-- The functions replaced above keep their grants.
revoke all on function
  public.lock_own_reward(uuid),
  public.redeemed_by_request(uuid, uuid),
  public.redeem_reward(uuid, int, uuid),
  public.undo_redemption(uuid),
  public.archive_reward(uuid),
  public.restore_reward(uuid),
  public.delete_unused_reward(uuid),
  public.points_pace(uuid)
from public, anon, authenticated;

grant execute on function
  public.redeem_reward(uuid, int, uuid),
  public.undo_redemption(uuid),
  public.archive_reward(uuid),
  public.restore_reward(uuid),
  public.delete_unused_reward(uuid),
  public.points_pace(uuid)
to authenticated;
