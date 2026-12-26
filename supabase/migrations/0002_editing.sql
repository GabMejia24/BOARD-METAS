-- Stage 2: the guide and editing (areas, actions, objective steps).
-- Applies on top of 0001, as the owner of its tables, with rows already there.
--
-- Note for stage 3: a habit really starts on the later of actions.starts_on and
-- year_plans.starts_on, and the days it spent archived (action_archives) do not
-- count as expected days.
--
-- Locking: every function below locks the plan row "for update" before it reads
-- what it validates. Direct writes lock it "for share" before they lock any row
-- (a_lock_plan), so both sides always take the plan first.

-- ---------------------------------------------------------------------------
-- Structure
-- ---------------------------------------------------------------------------

alter table public.areas add column archived_at timestamptz
  constraint areas_archived_at_finite check (isfinite(archived_at));

-- Exclusion constraints rather than unique indexes: they can be partial and
-- deferrable at once, so a single update can swap two places.
alter table public.areas drop constraint areas_plan_id_position_key;
alter table public.areas add constraint areas_active_position
  exclude using btree (plan_id with =, position with =)
  where (archived_at is null) deferrable initially immediate;

drop index public.actions_active_square;
alter table public.actions add constraint actions_active_square
  exclude using btree (area_id with =, position with =)
  where (archived_at is null) deferrable initially immediate;

alter table public.objective_steps drop constraint objective_steps_action_id_position_key;
alter table public.objective_steps add constraint objective_steps_action_id_position_key
  unique (action_id, position) deferrable initially immediate;

create table public.action_archives (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  plan_id uuid not null,
  action_id uuid not null,
  archived_at timestamptz not null
    constraint action_archives_archived_at_finite check (isfinite(archived_at)),
  restored_at timestamptz
    constraint action_archives_restored_at_finite check (isfinite(restored_at)),
  foreign key (plan_id, user_id) references public.year_plans (id, user_id),
  foreign key (action_id, plan_id) references public.actions (id, plan_id),
  constraint action_archives_order check (restored_at >= archived_at)
);

create unique index action_archives_open
  on public.action_archives (action_id)
  where restored_at is null;

-- Before the triggers exist, so that no rule on the plan can stop the backfill.
insert into public.action_archives (user_id, plan_id, action_id, archived_at)
select user_id, plan_id, id, archived_at from public.actions where archived_at is not null;

-- Names made only of blanks could be written until now; give them one first,
-- also in closed years, which a_closed would otherwise refuse.
alter table public.areas disable trigger a_closed;
alter table public.actions disable trigger a_closed;
alter table public.objective_steps disable trigger a_closed;
alter table public.rewards disable trigger a_closed;
update public.areas set name = 'Sin nombre' where name !~ '[^[:space:]]';
update public.actions set title = 'Sin nombre' where title !~ '[^[:space:]]';
update public.objective_steps set title = 'Sin nombre' where title !~ '[^[:space:]]';
update public.rewards set name = 'Sin nombre' where name !~ '[^[:space:]]';
alter table public.areas enable trigger a_closed;
alter table public.actions enable trigger a_closed;
alter table public.objective_steps enable trigger a_closed;
alter table public.rewards enable trigger a_closed;

alter table public.areas add constraint areas_name_not_blank check (name ~ '[^[:space:]]');
alter table public.actions add constraint actions_title_not_blank check (title ~ '[^[:space:]]');
alter table public.objective_steps
  add constraint objective_steps_title_not_blank check (title ~ '[^[:space:]]');
alter table public.rewards add constraint rewards_name_not_blank check (name ~ '[^[:space:]]');

-- The clock of the functions below, apart so that tests can replace it.
create function public.app_now()
returns timestamptz
language sql stable
set search_path = ''
as $$
  select now()
$$;

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------

-- As in 0001, but a signed-in user can now delete steps, and has no right to read
-- auth.users: ask first, in its own statement, or the error would be "permission
-- denied" instead of plan_closed. Only the account cascade gets past it.
create or replace function public.reject_closed_year()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_status text;
begin
  if tg_op <> 'INSERT' then
    select p.status into v_status from public.year_plans p where p.id = old.plan_id for share;
    if v_status = 'closed' then
      if tg_op <> 'DELETE' then
        raise exception 'plan_closed';
      end if;
      if not pg_catalog.has_table_privilege('auth.users', 'select') then
        raise exception 'plan_closed';
      end if;
      if exists (select 1 from auth.users u where u.id = old.user_id) then
        raise exception 'plan_closed';
      end if;
    end if;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  select p.status into v_status from public.year_plans p where p.id = new.plan_id for share;
  if v_status = 'closed' then
    raise exception 'plan_closed';
  end if;
  return new;
end
$$;

-- Statement level: runs before the statement locks any row. Only for direct
-- writes: the functions already hold their plan, and locking the other plans after
-- it would invert the order. The account cascade and maintenance lock nothing.
create function public.lock_plans_for_write()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user = 'authenticated' then
    perform 1 from public.year_plans p where p.user_id = auth.uid() order by p.id for share;
  end if;
  return null;
end
$$;

create function public.guard_area()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.archived_at is not null and new.archived_at is not null then
    raise exception 'area_archived';
  end if;
  return new;
end
$$;

-- Archiving and restoring pass; an active action never sits in an archived area.
create function public.guard_action()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if old.archived_at is not null and new.archived_at is not null then
      raise exception 'action_archived';
    end if;
    if old.area_id = new.area_id and old.archived_at is null then
      return new;
    end if;
  end if;
  if new.archived_at is null and exists (
    select 1 from public.areas r where r.id = new.area_id and r.archived_at is not null
  ) then
    raise exception 'area_archived';
  end if;
  return new;
end
$$;

create function public.guard_step()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_action uuid;
  v_archived timestamptz;
  v_completed date;
  v_status text;
begin
  if tg_op = 'DELETE' then
    v_action := old.action_id;
  else
    v_action := new.action_id;
  end if;
  select a.archived_at, a.completed_on into v_archived, v_completed
    from public.actions a where a.id = v_action;

  if v_archived is not null or v_completed is not null then
    if tg_op = 'DELETE' then
      -- delete_unused_action, which runs as the owner, says which action it is removing.
      if current_user not in ('authenticated', 'anon')
        and current_setting('app.deleting_action', true) = v_action::text
      then
        return old;
      end if;
      -- The account cascade: its user is already gone.
      if pg_catalog.has_table_privilege('auth.users', 'select') then
        if not exists (select 1 from auth.users u where u.id = old.user_id) then
          return old;
        end if;
      end if;
    end if;
    if v_archived is not null then
      raise exception 'action_archived';
    end if;
    raise exception 'objective_completed';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  if new.done and (tg_op = 'INSERT' or not old.done) then
    select p.status into v_status from public.year_plans p where p.id = new.plan_id;
    if v_status <> 'active' then
      raise exception 'plan_not_active';
    end if;
  end if;
  return new;
end
$$;

create trigger a_closed before insert or update or delete on public.action_archives
  for each row execute function public.reject_closed_year();
create trigger b_immutable before update on public.action_archives
  for each row execute function public.keep_immutable('id', 'user_id', 'plan_id', 'action_id');

create trigger a_lock_plan before update or delete on public.areas
  for each statement execute function public.lock_plans_for_write();
create trigger a_lock_plan before update or delete on public.actions
  for each statement execute function public.lock_plans_for_write();
create trigger a_lock_plan before update or delete on public.objective_steps
  for each statement execute function public.lock_plans_for_write();

create trigger c_state before update on public.areas
  for each row execute function public.guard_area();
create trigger c_state before insert or update on public.actions
  for each row execute function public.guard_action();
create trigger d_state before insert or update or delete on public.objective_steps
  for each row execute function public.guard_step();

create trigger d_completed before insert or update of completed_on on public.actions
  for each row execute function public.require_in_plan_year('completed_on');

-- ---------------------------------------------------------------------------
-- Helpers of the functions (the client cannot call them)
--
-- Security invoker: they only ever run inside a security definer function, as the
-- owner, where RLS does not apply. Hence the explicit auth.uid() in every read.
-- ---------------------------------------------------------------------------

create function public.lock_own_plan(p_plan uuid)
returns public.year_plans
language plpgsql
set search_path = ''
as $$
declare
  v_plan public.year_plans;
begin
  select * into v_plan from public.year_plans p
    where p.id = p_plan and p.user_id = auth.uid()
    for update;
  if not found then
    raise exception 'not_found';
  end if;
  if v_plan.status = 'closed' then
    raise exception 'plan_closed';
  end if;
  return v_plan;
end
$$;

-- plan_id never changes, so it can be read before the lock; the row is read again after it.
create function public.lock_own_area(p_area uuid)
returns public.areas
language plpgsql
set search_path = ''
as $$
declare
  v_area public.areas;
begin
  select * into v_area from public.areas r where r.id = p_area and r.user_id = auth.uid();
  if not found then
    raise exception 'not_found';
  end if;
  perform public.lock_own_plan(v_area.plan_id);
  select * into v_area from public.areas r where r.id = p_area and r.user_id = auth.uid();
  if not found then
    raise exception 'not_found';
  end if;
  return v_area;
end
$$;

create function public.lock_own_action(p_action uuid)
returns public.actions
language plpgsql
set search_path = ''
as $$
declare
  v_action public.actions;
begin
  select * into v_action from public.actions a where a.id = p_action and a.user_id = auth.uid();
  if not found then
    raise exception 'not_found';
  end if;
  perform public.lock_own_plan(v_action.plan_id);
  select * into v_action from public.actions a where a.id = p_action and a.user_id = auth.uid();
  if not found then
    raise exception 'not_found';
  end if;
  return v_action;
end
$$;

-- The active area of this plan that will receive an action. Call with the plan locked.
create function public.require_target_area(p_area uuid, p_plan uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_archived timestamptz;
begin
  select r.archived_at into v_archived from public.areas r
    where r.id = p_area and r.plan_id = p_plan and r.user_id = auth.uid();
  if not found then
    raise exception 'not_found';
  end if;
  if v_archived is not null then
    raise exception 'area_archived';
  end if;
end
$$;

create function public.require_known_zone(p_timezone text)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if not exists (select 1 from pg_catalog.pg_timezone_names z where z.name = p_timezone) then
    raise exception 'invalid_timezone';
  end if;
end
$$;

-- Today where the plan lives.
create function public.plan_today(p_timezone text)
returns date
language sql stable
set search_path = ''
as $$
  select public.local_date(public.app_now(), coalesce(p_timezone, 'UTC'))
$$;

-- When a frequency change of this habit would apply; null if no longer this year.
create function public.next_frequency_date(p_action public.actions, p_plan public.year_plans)
returns date
language plpgsql
set search_path = ''
as $$
declare
  v_today date := public.plan_today(p_plan.timezone);
  v_monday date;
begin
  if p_plan.status = 'preparation'
    or v_today < greatest(p_plan.starts_on, p_action.starts_on)
  then
    return p_action.starts_on;
  end if;
  v_monday := public.week_start(v_today) + 7;
  if v_monday > make_date(p_plan.year, 12, 31) then
    return null;
  end if;
  return v_monday;
end
$$;

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------

create function public.start_plan(p_year int, p_timezone text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_id uuid;
  v_current int;
begin
  if v_user is null then
    raise exception 'not_found';
  end if;
  -- There is no plan row to lock yet: one start at a time for each account.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('start_plan:' || v_user::text, 0));

  select p.id into v_id from public.year_plans p where p.user_id = v_user and p.year = p_year;
  if found then
    return v_id;
  end if;
  if exists (
    select 1 from public.year_plans p where p.user_id = v_user and p.status <> 'closed'
  ) then
    raise exception 'other_year_open';
  end if;
  perform public.require_known_zone(p_timezone);
  v_current := extract(year from public.plan_today(p_timezone))::int;
  if p_year is null or p_year not in (v_current, v_current + 1) then
    raise exception 'year_not_available';
  end if;

  insert into public.year_plans (user_id, year, timezone)
    values (v_user, p_year, p_timezone)
    returning id into v_id;
  return v_id;
end
$$;

create function public.activate_year(p_plan uuid, p_timezone text, p_from_day_one boolean)
returns date
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_plan public.year_plans;
  v_today date;
  v_first date;
  v_starts date;
begin
  v_plan := public.lock_own_plan(p_plan);
  if v_plan.status = 'active' then
    raise exception 'plan_already_active';
  end if;
  perform public.require_known_zone(p_timezone);
  v_today := public.plan_today(p_timezone);
  v_first := make_date(v_plan.year, 1, 1);
  if v_today > make_date(v_plan.year, 12, 31) then
    raise exception 'year_over';
  end if;
  if v_plan.central_goal !~ '[^[:space:]]'
    or not exists (
      select 1 from public.actions a
      where a.plan_id = p_plan and a.user_id = auth.uid() and a.archived_at is null)
    or not exists (
      select 1 from public.rewards w
      where w.plan_id = p_plan and w.user_id = auth.uid() and w.archived_at is null)
  then
    raise exception 'plan_incomplete';
  end if;

  if v_today <= v_first then
    v_starts := v_first;
  elsif p_from_day_one then
    if v_today > make_date(v_plan.year, 1, 31) then
      raise exception 'day_one_not_available';
    end if;
    v_starts := v_first;
  else
    v_starts := v_today;
  end if;

  update public.year_plans
    set status = 'active', timezone = p_timezone, starts_on = v_starts, activated_at = public.app_now()
    where id = p_plan;
  return v_starts;
end
$$;

create function public.create_habit(
  p_area uuid,
  p_position int,
  p_title text,
  p_icon text,
  p_mode text,
  p_weekdays smallint[],
  p_times int
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_area public.areas;
  v_plan public.year_plans;
  v_today date;
  v_starts date;
  v_id uuid;
begin
  v_area := public.lock_own_area(p_area);
  v_plan := public.lock_own_plan(v_area.plan_id);
  perform public.require_target_area(p_area, v_plan.id);
  v_today := public.plan_today(v_plan.timezone);
  if v_today > make_date(v_plan.year, 12, 31) then
    raise exception 'year_over';
  end if;
  if v_plan.status = 'preparation' then
    v_starts := make_date(v_plan.year, 1, 1);
  else
    v_starts := greatest(v_today, v_plan.starts_on);
  end if;
  if exists (
    select 1 from public.actions a
    where a.area_id = p_area and a.position = p_position and a.archived_at is null
  ) then
    raise exception 'square_taken';
  end if;

  insert into public.actions (user_id, plan_id, area_id, position, kind, title, icon, starts_on)
    values (auth.uid(), v_plan.id, p_area, p_position, 'habit', p_title, p_icon, v_starts)
    returning id into v_id;
  insert into public.habit_schedules (user_id, plan_id, action_id, mode, weekdays, times, effective_from)
    values (auth.uid(), v_plan.id, v_id, p_mode, p_weekdays, p_times, v_starts);
  return v_id;
end
$$;

create function public.create_objective(
  p_area uuid,
  p_position int,
  p_title text,
  p_icon text,
  p_due_on date,
  p_size text,
  p_steps text[]
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_area public.areas;
  v_plan public.year_plans;
  v_today date;
  v_id uuid;
begin
  v_area := public.lock_own_area(p_area);
  v_plan := public.lock_own_plan(v_area.plan_id);
  perform public.require_target_area(p_area, v_plan.id);
  v_today := public.plan_today(v_plan.timezone);
  if v_today > make_date(v_plan.year, 12, 31) then
    raise exception 'year_over';
  end if;
  if exists (
    select 1 from public.actions a
    where a.area_id = p_area and a.position = p_position and a.archived_at is null
  ) then
    raise exception 'square_taken';
  end if;

  insert into public.actions (user_id, plan_id, area_id, position, kind, title, icon, starts_on, due_on, size)
    values (auth.uid(), v_plan.id, p_area, p_position, 'objective', p_title, p_icon, v_today, p_due_on, p_size)
    returning id into v_id;
  insert into public.objective_steps (user_id, plan_id, action_id, position, title)
    select auth.uid(), v_plan.id, v_id, s.n::int, s.title
    from unnest(p_steps) with ordinality as s (title, n);
  return v_id;
end
$$;

create function public.frequency_change_date(p_action uuid)
returns date
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action public.actions;
  v_plan public.year_plans;
begin
  v_action := public.lock_own_action(p_action);
  v_plan := public.lock_own_plan(v_action.plan_id);
  if v_action.archived_at is not null then
    raise exception 'action_archived';
  end if;
  if v_action.kind <> 'habit' then
    raise exception 'wrong_action_kind';
  end if;
  return public.next_frequency_date(v_action, v_plan);
end
$$;

create function public.set_habit_frequency(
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

create function public.move_action(p_action uuid, p_area uuid, p_position int, p_expected uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action public.actions;
  v_other uuid;
begin
  v_action := public.lock_own_action(p_action);
  if v_action.archived_at is not null then
    raise exception 'action_archived';
  end if;
  perform public.require_target_area(p_area, v_action.plan_id);
  if v_action.area_id = p_area and v_action.position = p_position then
    return;
  end if;
  select a.id into v_other from public.actions a
    where a.area_id = p_area and a.position = p_position and a.archived_at is null
      and a.user_id = auth.uid();
  -- The occupant the user saw, so that nothing unseen gets swapped.
  if v_other is distinct from p_expected then
    raise exception 'place_changed';
  end if;

  -- One statement: the exclusion constraint is checked when it ends.
  update public.actions a
    set area_id = case when a.id = p_action then p_area else v_action.area_id end,
        position = case when a.id = p_action then p_position else v_action.position end
    where a.id in (p_action, v_other) and a.user_id = auth.uid();
end
$$;

create function public.move_area(p_area uuid, p_position int, p_expected uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_area public.areas;
  v_other uuid;
begin
  v_area := public.lock_own_area(p_area);
  if v_area.archived_at is not null then
    raise exception 'area_archived';
  end if;
  if v_area.position = p_position then
    return;
  end if;
  select r.id into v_other from public.areas r
    where r.plan_id = v_area.plan_id and r.position = p_position and r.archived_at is null
      and r.user_id = auth.uid();
  if v_other is distinct from p_expected then
    raise exception 'place_changed';
  end if;

  update public.areas r
    set position = case when r.id = p_area then p_position else v_area.position end
    where r.id in (p_area, v_other) and r.user_id = auth.uid();
end
$$;

create function public.reorder_steps(p_action uuid, p_steps uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action public.actions;
begin
  v_action := public.lock_own_action(p_action);
  if v_action.archived_at is not null then
    raise exception 'action_archived';
  end if;
  if v_action.kind <> 'objective' then
    raise exception 'wrong_action_kind';
  end if;
  if v_action.completed_on is not null then
    raise exception 'objective_completed';
  end if;
  if p_steps is null
    or array(select u.id from unnest(p_steps) as u (id) order by u.id)
      is distinct from array(
        select s.id from public.objective_steps s
        where s.action_id = p_action and s.user_id = auth.uid() order by s.id)
  then
    raise exception 'steps_changed';
  end if;

  update public.objective_steps s
    set position = u.n::int
    from unnest(p_steps) with ordinality as u (id, n)
    where s.id = u.id and s.action_id = p_action and s.user_id = auth.uid();
end
$$;

create function public.archive_action(p_action uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action public.actions;
  v_now timestamptz := public.app_now();
begin
  v_action := public.lock_own_action(p_action);
  if v_action.archived_at is not null then
    raise exception 'action_archived';
  end if;
  update public.actions set archived_at = v_now where id = p_action and user_id = auth.uid();
  insert into public.action_archives (user_id, plan_id, action_id, archived_at)
    values (auth.uid(), v_action.plan_id, p_action, v_now);
end
$$;

create function public.restore_action(p_action uuid, p_area uuid, p_position int)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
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
  update public.actions
    set archived_at = null, area_id = p_area, position = p_position
    where id = p_action and user_id = auth.uid();
  -- now() is when the transaction began, which may be before an archive it waited for.
  update public.action_archives
    set restored_at = greatest(public.app_now(), archived_at)
    where action_id = p_action and user_id = auth.uid() and restored_at is null;
end
$$;

create function public.delete_unused_action(p_action uuid)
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
  perform pg_catalog.set_config('app.deleting_action', p_action::text, true);
  delete from public.objective_steps where action_id = p_action and user_id = auth.uid();
  perform pg_catalog.set_config('app.deleting_action', '', true);
  delete from public.action_archives where action_id = p_action and user_id = auth.uid();
  delete from public.actions where id = p_action and user_id = auth.uid();
end
$$;

create function public.remove_area(p_area uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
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

  insert into public.action_archives (user_id, plan_id, action_id, archived_at)
    select a.user_id, a.plan_id, a.id, v_now from public.actions a
    where a.area_id = p_area and a.user_id = auth.uid() and a.archived_at is null;
  update public.actions set archived_at = v_now
    where area_id = p_area and user_id = auth.uid() and archived_at is null;
  update public.areas set archived_at = v_now where id = p_area and user_id = auth.uid();
  return 'archived';
end
$$;

-- Brings back the area with the actions archived along with it (same moment);
-- those archived before stay archived.
create function public.restore_area(p_area uuid, p_position int)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_area public.areas;
begin
  v_area := public.lock_own_area(p_area);
  if v_area.archived_at is null then
    raise exception 'area_not_archived';
  end if;
  if exists (
    select 1 from public.areas r
    where r.plan_id = v_area.plan_id and r.position = p_position and r.archived_at is null
      and r.user_id = auth.uid()
  ) then
    raise exception 'square_taken';
  end if;
  -- The area first: guard_action refuses an active action in an archived area.
  update public.areas set archived_at = null, position = p_position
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
end
$$;

-- ---------------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------------

alter table public.action_archives enable row level security;
revoke all on table public.action_archives from public, anon, authenticated;
grant select on table public.action_archives to authenticated;
create policy owner_only on public.action_archives for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Revoking on the table also revokes the column grants of 0001.
revoke insert on table public.year_plans, public.actions from authenticated;
revoke insert, update on table public.objective_steps from authenticated;
revoke update on table public.areas from authenticated;

grant update (name, icon) on public.areas to authenticated;
grant insert (plan_id, action_id, position, title), update (title, done), delete
  on public.objective_steps to authenticated;

revoke all on function
  public.app_now(),
  public.lock_plans_for_write(),
  public.guard_area(),
  public.guard_action(),
  public.guard_step(),
  public.lock_own_plan(uuid),
  public.lock_own_area(uuid),
  public.lock_own_action(uuid),
  public.require_target_area(uuid, uuid),
  public.require_known_zone(text),
  public.plan_today(text),
  public.next_frequency_date(public.actions, public.year_plans),
  public.start_plan(int, text),
  public.activate_year(uuid, text, boolean),
  public.create_habit(uuid, int, text, text, text, smallint[], int),
  public.create_objective(uuid, int, text, text, date, text, text[]),
  public.frequency_change_date(uuid),
  public.set_habit_frequency(uuid, text, smallint[], int, date),
  public.move_action(uuid, uuid, int, uuid),
  public.move_area(uuid, int, uuid),
  public.reorder_steps(uuid, uuid[]),
  public.archive_action(uuid),
  public.restore_action(uuid, uuid, int),
  public.delete_unused_action(uuid),
  public.remove_area(uuid),
  public.restore_area(uuid, int)
from public, anon, authenticated;

grant execute on function
  public.start_plan(int, text),
  public.activate_year(uuid, text, boolean),
  public.create_habit(uuid, int, text, text, text, smallint[], int),
  public.create_objective(uuid, int, text, text, date, text, text[]),
  public.frequency_change_date(uuid),
  public.set_habit_frequency(uuid, text, smallint[], int, date),
  public.move_action(uuid, uuid, int, uuid),
  public.move_area(uuid, int, uuid),
  public.reorder_steps(uuid, uuid[]),
  public.archive_action(uuid),
  public.restore_action(uuid, uuid, int),
  public.delete_unused_action(uuid),
  public.remove_area(uuid),
  public.restore_area(uuid, int)
to authenticated;
