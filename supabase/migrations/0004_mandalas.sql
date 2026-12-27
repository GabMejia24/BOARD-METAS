-- Stage 4: several mandalas in a year, habit minutes and links between actions.
-- Applies on top of 0003, as the owner of its tables, with rows already there.
--
-- A year shares points, rewards, vision and status; a mandala has its own goal
-- and its own 8 places for areas. The stage 3 client keeps working: it does not
-- know about mandalas and lands in the first active one.

-- ---------------------------------------------------------------------------
-- Structure
-- ---------------------------------------------------------------------------

create table public.mandalas (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  plan_id uuid not null,
  position int not null check (position between 1 and 4),
  name text not null check (char_length(name) between 1 and 40),
  icon text not null check (char_length(icon) between 1 and 40),
  goal text not null default '' check (char_length(goal) <= 200),
  archived_at timestamptz
    constraint mandalas_archived_at_finite check (isfinite(archived_at)),
  foreign key (plan_id, user_id) references public.year_plans (id, user_id),
  unique (id, plan_id),
  constraint mandalas_name_not_blank check (name ~ '[^[:space:]]'),
  constraint mandalas_active_position
    exclude using btree (plan_id with =, position with =)
    where (archived_at is null) deferrable initially immediate
);

-- Every plan, closed ones too, gets its first mandala before the triggers exist.
insert into public.mandalas (user_id, plan_id, position, name, icon, goal)
select p.user_id, p.id, 1,
  case when p.central_goal ~ '[^[:space:]]'
    then left(regexp_replace(p.central_goal, '^[[:space:]]+', ''), 40)
    else 'Mi meta'
  end,
  'estrella', p.central_goal
from public.year_plans p;

alter table public.areas add column mandala_id uuid;

-- Closed years and archived areas refuse updates.
alter table public.areas disable trigger a_closed;
alter table public.areas disable trigger c_state;
update public.areas r set mandala_id = m.id from public.mandalas m where m.plan_id = r.plan_id;
alter table public.areas enable trigger a_closed;
alter table public.areas enable trigger c_state;

alter table public.areas alter column mandala_id set not null;
alter table public.areas add constraint areas_mandala_id_plan_id_fkey
  foreign key (mandala_id, plan_id) references public.mandalas (id, plan_id);
alter table public.areas drop constraint areas_active_position;
alter table public.areas add constraint areas_active_position
  exclude using btree (mandala_id with =, position with =)
  where (archived_at is null) deferrable initially immediate;

-- How long a habit takes, to warn about days that do not fit.
alter table public.actions add column minutes int
  constraint actions_minutes_range check (minutes between 1 and 600);
alter table public.actions add constraint actions_minutes_habit
  check (minutes is null or kind = 'habit');

-- What the user says about two actions: they clash, or a warning was dismissed.
create table public.action_links (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  plan_id uuid not null,
  action_a uuid not null,
  action_b uuid not null,
  kind text not null check (kind in ('clash', 'ok')),
  primary key (action_a, action_b),
  foreign key (plan_id, user_id) references public.year_plans (id, user_id),
  foreign key (action_a, plan_id) references public.actions (id, plan_id),
  foreign key (action_b, plan_id) references public.actions (id, plan_id),
  constraint action_links_order check (action_a < action_b)
);

create index action_links_plan on public.action_links (plan_id);
create index action_links_b on public.action_links (action_b);

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------

-- Every year is born with a mandala, so an area always has somewhere to go.
create function public.add_first_mandala()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  insert into public.mandalas (user_id, plan_id, position, name, icon, goal)
    values (new.user_id, new.id, 1,
      case when new.central_goal ~ '[^[:space:]]'
        then left(regexp_replace(new.central_goal, '^[[:space:]]+', ''), 40)
        else 'Mi meta'
      end,
      'estrella', new.central_goal);
  return null;
end
$$;

-- central_goal and the goal of the first active mandala are the same text. Both
-- directions only write what differs, so they stop after one round.
create function public.copy_goal_to_mandala()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  update public.mandalas m set goal = new.central_goal
    where m.id = (
        select f.id from public.mandalas f
        where f.plan_id = new.id and f.archived_at is null
        order by f.position limit 1)
      and m.goal is distinct from new.central_goal;
  return null;
end
$$;

create function public.copy_goal_to_plan()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  update public.year_plans p set central_goal = f.goal
    from (
      select m.goal from public.mandalas m
      where m.plan_id = new.plan_id and m.archived_at is null
      order by m.position limit 1
    ) f
    where p.id = new.plan_id and p.central_goal is distinct from f.goal;
  return null;
end
$$;

-- As lock_plans_for_write, but stronger: a goal change goes on to write the plan,
-- and two of them upgrading a shared lock would deadlock. Only the open year (there
-- is one): this also runs while that row is already locked, out of id order.
create function public.lock_plans_for_mandala()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user = 'authenticated' then
    perform 1 from public.year_plans p
      where p.user_id = auth.uid() and p.status <> 'closed'
      for no key update;
  end if;
  return null;
end
$$;

create function public.guard_mandala()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.archived_at is not null and new.archived_at is not null then
    raise exception 'mandala_archived';
  end if;
  return new;
end
$$;

-- An area without a mandala goes to the first active one; an active area never
-- sits in an archived mandala.
create function public.place_area()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.mandala_id is null then
      select m.id into new.mandala_id from public.mandalas m
        where m.plan_id = new.plan_id and m.archived_at is null
        order by m.position limit 1;
    end if;
  elsif old.mandala_id = new.mandala_id and old.archived_at is null then
    return new;
  end if;
  if new.archived_at is null and exists (
    select 1 from public.mandalas m where m.id = new.mandala_id and m.archived_at is not null
  ) then
    raise exception 'mandala_archived';
  end if;
  return new;
end
$$;

create trigger e_mandala after insert on public.year_plans
  for each row execute function public.add_first_mandala();
create trigger e_goal after update of central_goal on public.year_plans
  for each row when (old.central_goal is distinct from new.central_goal)
  execute function public.copy_goal_to_mandala();

create trigger a_closed before insert or update or delete on public.mandalas
  for each row execute function public.reject_closed_year();
create trigger a_lock_plan before update or delete on public.mandalas
  for each statement execute function public.lock_plans_for_mandala();
create trigger b_immutable before update on public.mandalas
  for each row execute function public.keep_immutable('id', 'user_id', 'plan_id');
create trigger c_state before update on public.mandalas
  for each row execute function public.guard_mandala();
create trigger e_goal after insert or update of goal, position, archived_at on public.mandalas
  for each row execute function public.copy_goal_to_plan();

create trigger c_mandala before insert or update on public.areas
  for each row execute function public.place_area();

create trigger a_closed before insert or update or delete on public.action_links
  for each row execute function public.reject_closed_year();
create trigger b_immutable before update on public.action_links
  for each row execute function public.keep_immutable('user_id', 'plan_id', 'action_a', 'action_b');

-- ---------------------------------------------------------------------------
-- Helpers (the client cannot call them)
-- ---------------------------------------------------------------------------

create function public.lock_own_mandala(p_mandala uuid)
returns public.mandalas
language plpgsql
set search_path = ''
as $$
declare
  v_mandala public.mandalas;
begin
  select * into v_mandala from public.mandalas m where m.id = p_mandala and m.user_id = auth.uid();
  if not found then
    raise exception 'not_found';
  end if;
  perform public.lock_own_plan(v_mandala.plan_id);
  select * into v_mandala from public.mandalas m where m.id = p_mandala and m.user_id = auth.uid();
  if not found then
    raise exception 'not_found';
  end if;
  return v_mandala;
end
$$;

-- The active mandala of this plan that will receive an area. Call with the plan locked.
create function public.require_target_mandala(p_mandala uuid, p_plan uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_archived timestamptz;
begin
  select m.archived_at into v_archived from public.mandalas m
    where m.id = p_mandala and m.plan_id = p_plan and m.user_id = auth.uid();
  if not found then
    raise exception 'not_found';
  end if;
  if v_archived is not null then
    raise exception 'mandala_archived';
  end if;
end
$$;

create function public.free_mandala_position(p_plan uuid)
returns int
language plpgsql
set search_path = ''
as $$
declare
  v_position int;
begin
  select g.i into v_position from generate_series(1, 4) as g (i)
    where not exists (
      select 1 from public.mandalas m
      where m.plan_id = p_plan and m.position = g.i and m.archived_at is null)
    order by g.i limit 1;
  if v_position is null then
    raise exception 'mandala_limit';
  end if;
  return v_position;
end
$$;

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------

create function public.create_mandala(p_plan uuid, p_name text, p_icon text, p_goal text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_plan public.year_plans;
  v_id uuid;
begin
  v_plan := public.lock_own_plan(p_plan);
  insert into public.mandalas (user_id, plan_id, position, name, icon, goal)
    values (auth.uid(), v_plan.id, public.free_mandala_position(v_plan.id), p_name, p_icon, p_goal)
    returning id into v_id;
  return v_id;
end
$$;

create function public.remove_mandala(p_mandala uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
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
  return 'archived';
end
$$;

-- Brings back the mandala with the areas and actions archived along with it
-- (same moment); those archived before stay archived.
create function public.restore_mandala(p_mandala uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_mandala public.mandalas;
  v_areas uuid[];
begin
  v_mandala := public.lock_own_mandala(p_mandala);
  if v_mandala.archived_at is null then
    raise exception 'mandala_not_archived';
  end if;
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
end
$$;

create function public.move_area_to(p_area uuid, p_mandala uuid, p_position int, p_expected uuid)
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
  perform public.require_target_mandala(p_mandala, v_area.plan_id);
  if v_area.mandala_id = p_mandala and v_area.position = p_position then
    return;
  end if;
  select r.id into v_other from public.areas r
    where r.mandala_id = p_mandala and r.position = p_position and r.archived_at is null
      and r.user_id = auth.uid();
  if v_other is distinct from p_expected then
    raise exception 'place_changed';
  end if;

  -- One statement: the exclusion constraint is checked when it ends.
  update public.areas r
    set mandala_id = case when r.id = p_area then p_mandala else v_area.mandala_id end,
        position = case when r.id = p_area then p_position else v_area.position end
    where r.id in (p_area, v_other) and r.user_id = auth.uid();
end
$$;

-- Within the area's own mandala, as the stage 3 client knows it.
create or replace function public.move_area(p_area uuid, p_position int, p_expected uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_area public.areas;
begin
  v_area := public.lock_own_area(p_area);
  perform public.move_area_to(p_area, v_area.mandala_id, p_position, p_expected);
end
$$;

create function public.restore_area_to(p_area uuid, p_mandala uuid, p_position int)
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
  perform public.require_target_mandala(p_mandala, v_area.plan_id);
  if exists (
    select 1 from public.areas r
    where r.mandala_id = p_mandala and r.position = p_position and r.archived_at is null
      and r.user_id = auth.uid()
  ) then
    raise exception 'square_taken';
  end if;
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
end
$$;

-- Back to its own mandala; the stage 3 client cannot restore a mandala, so an
-- area of an archived one goes to the first active mandala.
create or replace function public.restore_area(p_area uuid, p_position int)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_area public.areas;
  v_mandala uuid;
begin
  v_area := public.lock_own_area(p_area);
  select m.id into v_mandala from public.mandalas m
    where m.plan_id = v_area.plan_id and m.archived_at is null and m.user_id = auth.uid()
    order by (m.id = v_area.mandala_id) desc, m.position limit 1;
  perform public.restore_area_to(p_area, v_mandala, p_position);
end
$$;

create function public.set_action_link(p_a uuid, p_b uuid, p_kind text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action public.actions;
begin
  v_action := public.lock_own_action(p_a);
  -- Also refuses an action paired with itself.
  if p_b is null or p_b = p_a or not exists (
    select 1 from public.actions a
    where a.id = p_b and a.plan_id = v_action.plan_id and a.user_id = auth.uid()
  ) then
    raise exception 'not_found';
  end if;
  if p_kind is null then
    delete from public.action_links
      where action_a = least(p_a, p_b) and action_b = greatest(p_a, p_b) and user_id = auth.uid();
    return;
  end if;
  insert into public.action_links (user_id, plan_id, action_a, action_b, kind)
    values (auth.uid(), v_action.plan_id, least(p_a, p_b), greatest(p_a, p_b), p_kind)
    on conflict (action_a, action_b) do update set kind = excluded.kind;
end
$$;

-- Replaced, not overloaded: two candidates would make the old call ambiguous.
drop function public.create_habit(uuid, int, text, text, text, smallint[], int);

create function public.create_habit(
  p_area uuid,
  p_position int,
  p_title text,
  p_icon text,
  p_mode text,
  p_weekdays smallint[],
  p_times int,
  p_minutes int default null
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

  insert into public.actions (user_id, plan_id, area_id, position, kind, title, icon, starts_on, minutes)
    values (auth.uid(), v_plan.id, p_area, p_position, 'habit', p_title, p_icon, v_starts, p_minutes)
    returning id into v_id;
  insert into public.habit_schedules (user_id, plan_id, action_id, mode, weekdays, times, effective_from)
    values (auth.uid(), v_plan.id, v_id, p_mode, p_weekdays, p_times, v_starts);
  return v_id;
end
$$;

-- As in 0003, plus: the pairs of the action go with it.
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

  delete from public.action_links
    where (action_a = p_action or action_b = p_action) and user_id = auth.uid();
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

-- As in 0002, but any active mandala with a goal will do.
create or replace function public.activate_year(p_plan uuid, p_timezone text, p_from_day_one boolean)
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
  if not exists (
      select 1 from public.mandalas m
      where m.plan_id = p_plan and m.user_id = auth.uid() and m.archived_at is null
        and m.goal ~ '[^[:space:]]')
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

-- The calculation of 0003 stays as it is; the mandalas are added around it.
alter function public.plan_progress(uuid) rename to plan_progress_base;
alter function public.plan_progress_base(uuid) security invoker;

create function public.plan_progress(p_plan uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  -- Refuses a plan that is not the caller's.
  v_result jsonb := public.plan_progress_base(p_plan);
begin
  return v_result || jsonb_build_object('mandalas', (
    select coalesce(
        jsonb_agg(jsonb_build_object(
          'mandala_id', x.id, 'progress', x.progress, 'complete', x.complete) order by x.position),
        '[]')
      from (
        select m.id, m.position, round(avg(a.progress), 4) as progress,
            coalesce(bool_and(a.complete), false) as complete
          from public.mandalas m
          left join (
            select r.mandala_id, e.progress, e.complete
              from jsonb_to_recordset(v_result -> 'areas')
                as e (area_id uuid, progress numeric, complete boolean)
              join public.areas r on r.id = e.area_id
          ) a on a.mandala_id = m.id
          where m.plan_id = p_plan and m.user_id = auth.uid() and m.archived_at is null
          group by m.id, m.position
      ) x
  ));
end
$$;

-- ---------------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------------

do $$
declare
  t text;
begin
  foreach t in array array['mandalas', 'action_links'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
    execute format('grant select on table public.%I to authenticated', t);
    execute format(
      'create policy owner_only on public.%I for all to authenticated
         using (user_id = (select auth.uid()))
         with check (user_id = (select auth.uid()))', t);
  end loop;
end
$$;

grant update (name, icon, goal) on public.mandalas to authenticated;
grant insert (mandala_id) on public.areas to authenticated;
grant update (minutes) on public.actions to authenticated;

revoke all on function
  public.add_first_mandala(),
  public.copy_goal_to_mandala(),
  public.copy_goal_to_plan(),
  public.lock_plans_for_mandala(),
  public.guard_mandala(),
  public.place_area(),
  public.lock_own_mandala(uuid),
  public.require_target_mandala(uuid, uuid),
  public.free_mandala_position(uuid),
  public.create_mandala(uuid, text, text, text),
  public.remove_mandala(uuid),
  public.restore_mandala(uuid),
  public.move_area_to(uuid, uuid, int, uuid),
  public.restore_area_to(uuid, uuid, int),
  public.set_action_link(uuid, uuid, text),
  public.create_habit(uuid, int, text, text, text, smallint[], int, int),
  public.plan_progress_base(uuid),
  public.plan_progress(uuid)
from public, anon, authenticated;

grant execute on function
  public.create_mandala(uuid, text, text, text),
  public.remove_mandala(uuid),
  public.restore_mandala(uuid),
  public.move_area_to(uuid, uuid, int, uuid),
  public.restore_area_to(uuid, uuid, int),
  public.set_action_link(uuid, uuid, text),
  public.create_habit(uuid, int, text, text, text, smallint[], int, int),
  public.plan_progress(uuid)
to authenticated;
