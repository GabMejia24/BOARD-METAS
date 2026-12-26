-- Mis planes en 5 años: base schema.
-- Needs what every Supabase project already has: auth.users, auth.uid() and the
-- roles anon and authenticated.
--
-- The database is the authority on the rules. Signed-in users read their rows
-- through RLS and may write only the columns granted at the end of this file.

-- ---------------------------------------------------------------------------
-- Tables
--
-- Year tables carry (plan_id, user_id) -> year_plans and point at each other with
-- composite keys that include plan_id, so two years can never be mixed. Only the
-- account key cascades; between year tables nothing does.
-- ---------------------------------------------------------------------------

create table public.vision (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  body text not null default '' check (char_length(body) <= 4000),
  updated_at timestamptz not null default now()
);

create table public.year_plans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  year int not null check (year between 2000 and 2200),
  status text not null default 'preparation' check (status in ('preparation', 'active', 'closed')),
  central_goal text not null default '' check (char_length(central_goal) <= 200),
  -- Validated against pg_timezone_names by a trigger (a check cannot query).
  timezone text,
  starts_on date,
  activated_at timestamptz,
  closed_at timestamptz,
  unique (user_id, year),
  unique (id, user_id),
  constraint year_plans_started
    check (status = 'preparation' or (starts_on is not null and timezone is not null)),
  constraint year_plans_closed_at check ((status = 'closed') = (closed_at is not null))
);

create table public.areas (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  plan_id uuid not null,
  position int not null check (position between 1 and 8),
  name text not null check (char_length(name) between 1 and 40),
  icon text not null check (char_length(icon) between 1 and 40),
  foreign key (plan_id, user_id) references public.year_plans (id, user_id),
  unique (plan_id, position),
  unique (id, plan_id)
);

create table public.actions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  plan_id uuid not null,
  area_id uuid not null,
  position int not null check (position between 1 and 8),
  kind text not null check (kind in ('habit', 'objective')),
  title text not null check (char_length(title) between 1 and 80),
  icon text not null check (char_length(icon) between 1 and 40),
  starts_on date not null,
  due_on date,
  size text check (size in ('small', 'medium', 'large')),
  completed_on date,
  points_awarded int check (points_awarded >= 0),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (plan_id, user_id) references public.year_plans (id, user_id),
  foreign key (area_id, plan_id) references public.areas (id, plan_id),
  unique (id, plan_id),
  constraint actions_kind_fields check (
    case kind
      when 'habit' then
        due_on is null and size is null and completed_on is null and points_awarded is null
      else due_on is not null and size is not null
    end
  ),
  constraint actions_completion check ((completed_on is null) = (points_awarded is null))
);

-- One active action per mandala square; archived ones free it.
create unique index actions_active_square
  on public.actions (area_id, position)
  where archived_at is null;

-- Note for stage 3: a frequency change applies from the next Monday. In the last
-- days of December that Monday is in the following year, and effective_from is
-- rejected (effective_from_outside_plan_year): block or explain the change.
create table public.habit_schedules (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  plan_id uuid not null,
  action_id uuid not null,
  mode text not null check (mode in ('days', 'times')),
  weekdays smallint[],
  times int,
  effective_from date not null,
  foreign key (plan_id, user_id) references public.year_plans (id, user_id),
  foreign key (action_id, plan_id) references public.actions (id, plan_id),
  unique (action_id, effective_from),
  -- Every branch is null-safe: a check that evaluates to null would pass.
  constraint habit_schedules_mode_fields check (
    case mode
      when 'days' then
        times is null
        and weekdays is not null
        and coalesce(array_ndims(weekdays) = 1, false)
        and array_position(weekdays, null) is null
        -- ISO days 1-7 without repeats: each day counts once, and nothing else counts.
        and cardinality(weekdays) =
          coalesce((1 = any (weekdays))::int + (2 = any (weekdays))::int
            + (3 = any (weekdays))::int + (4 = any (weekdays))::int
            + (5 = any (weekdays))::int + (6 = any (weekdays))::int
            + (7 = any (weekdays))::int, 0)
      else weekdays is null and times is not null and times between 1 and 6
    end
  )
);

-- Note for stage 3: a pause cannot cross December 31 (ends_on_outside_plan_year):
-- cut it off at that date.
create table public.habit_pauses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  plan_id uuid not null,
  action_id uuid not null,
  starts_on date not null,
  ends_on date not null,
  foreign key (plan_id, user_id) references public.year_plans (id, user_id),
  foreign key (action_id, plan_id) references public.actions (id, plan_id),
  check (ends_on >= starts_on)
);

create table public.habit_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  plan_id uuid not null,
  action_id uuid not null,
  log_date date not null,
  marked_at timestamptz not null,
  received_at timestamptz not null default now(),
  foreign key (plan_id, user_id) references public.year_plans (id, user_id),
  foreign key (action_id, plan_id) references public.actions (id, plan_id),
  unique (action_id, log_date)
);

create table public.objective_steps (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  plan_id uuid not null,
  action_id uuid not null,
  position int not null check (position >= 1),
  title text not null check (char_length(title) between 1 and 120),
  done boolean not null default false,
  foreign key (plan_id, user_id) references public.year_plans (id, user_id),
  foreign key (action_id, plan_id) references public.actions (id, plan_id),
  unique (action_id, position)
);

create table public.rewards (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  plan_id uuid not null,
  name text not null check (char_length(name) between 1 and 80),
  icon text not null check (char_length(icon) between 1 and 40),
  cost int not null check (cost > 0),
  archived_at timestamptz,
  foreign key (plan_id, user_id) references public.year_plans (id, user_id),
  unique (id, plan_id)
);

create table public.redemptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  plan_id uuid not null,
  reward_id uuid not null,
  -- Name and cost as they were when redeemed.
  reward_name text not null,
  cost int not null check (cost > 0),
  redeemed_at timestamptz not null default now(),
  foreign key (plan_id, user_id) references public.year_plans (id, user_id),
  foreign key (reward_id, plan_id) references public.rewards (id, plan_id)
);

create table public.weekly_reviews (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  plan_id uuid not null,
  week_start date not null check (extract(isodow from week_start) = 1),
  worked text not null default '' check (char_length(worked) <= 2000),
  hindered text not null default '' check (char_length(hindered) <= 2000),
  adjust text not null default '' check (char_length(adjust) <= 2000),
  foreign key (plan_id, user_id) references public.year_plans (id, user_id),
  unique (plan_id, week_start)
);

create table public.processed_ops (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  op_id uuid not null,
  kind text not null,
  result jsonb,
  processed_at timestamptz not null default now(),
  primary key (user_id, op_id)
);

-- No 'infinity' in any date: it slips through date arithmetic and comparisons.
do $$
declare
  c record;
begin
  for c in
    select cl.relname as t, a.attname as col
    from pg_catalog.pg_class cl
    join pg_catalog.pg_attribute a on a.attrelid = cl.oid and a.attnum > 0 and not a.attisdropped
    where cl.relnamespace = 'public'::regnamespace
      and cl.relname in (
        'vision', 'year_plans', 'areas', 'actions', 'habit_schedules', 'habit_pauses',
        'habit_logs', 'objective_steps', 'rewards', 'redemptions', 'weekly_reviews',
        'processed_ops'
      )
      and a.atttypid in ('date'::regtype, 'timestamp'::regtype, 'timestamptz'::regtype)
  loop
    execute format(
      'alter table public.%I add constraint %I check (isfinite(%I))',
      c.t, c.t || '_' || c.col || '_finite', c.col);
  end loop;
end
$$;

-- ---------------------------------------------------------------------------
-- Date functions
-- ---------------------------------------------------------------------------

-- Stable, not immutable: time zone rules change with server updates.
create function public.local_date(p_at timestamptz, p_tz text)
returns date
language sql stable
set search_path = ''
as $$
  select (p_at at time zone p_tz)::date
$$;

-- A day can be marked until the end of the next one. A mark sent later (offline)
-- is accepted for 14 days. Hours, not days, so DST in the session zone is irrelevant.
create function public.can_mark(
  p_log_date date,
  p_marked_at timestamptz,
  p_received_at timestamptz,
  p_tz text
)
returns boolean
language sql stable
set search_path = ''
as $$
  select coalesce(
    public.local_date(p_marked_at, p_tz) - p_log_date in (0, 1)
      and p_marked_at <= p_received_at + interval '5 minutes'
      and p_received_at <= p_marked_at + interval '336 hours',
    false
  )
$$;

create function public.week_quota(p_times int, p_available_days int)
returns int
language sql immutable
set search_path = ''
as $$
  select case
    when p_available_days <= 0 then 0
    else least(p_available_days, greatest(1, round(p_times * p_available_days / 7.0)::int))
  end
$$;

-- The Monday of the week.
create function public.week_start(p_date date)
returns date
language sql immutable
set search_path = ''
as $$
  select p_date - (extract(isodow from p_date)::int - 1)
$$;

-- ---------------------------------------------------------------------------
-- Triggers
--
-- All security invoker. Triggers of one table fire in name order, hence the
-- a_ / b_ prefixes: "plan_closed" wins over any other complaint.
-- ---------------------------------------------------------------------------

-- A closed plan is read-only. The one exception is deleting the whole account:
-- the cascade runs after the auth.users row is gone, as the owner of the table,
-- which may read auth.users. A signed-in user cannot reach that state: they have
-- no delete privilege here, nor on auth.users.
-- auth.users is only queried inside the delete branch on purpose: authenticated
-- has no right to read it, and an update must still report plan_closed.
create function public.reject_closed_plan()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- A year is closed by updating it; it is never born closed.
  if tg_op = 'INSERT' then
    if new.status = 'closed' then
      raise exception 'plan_closed';
    end if;
    return new;
  end if;
  if old.status = 'closed' then
    if tg_op <> 'DELETE' then
      raise exception 'plan_closed';
    end if;
    if exists (select 1 from auth.users u where u.id = old.user_id) then
      raise exception 'plan_closed';
    end if;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end
$$;

-- Same rule for the year tables. "for share" makes a write wait for a
-- concurrent close (and then see it) instead of slipping in behind it.
create function public.reject_closed_year()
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

-- Arguments: the columns that never change.
create function public.keep_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_column text;
begin
  foreach v_column in array tg_argv loop
    if (to_jsonb(old) -> v_column) is distinct from (to_jsonb(new) -> v_column) then
      raise exception 'immutable_column' using detail = v_column;
    end if;
  end loop;
  return new;
end
$$;

-- Argument: the kind of action this table accepts. Kind never changes, so checking
-- on write is enough. An action that is not visible is left to the foreign key.
create function public.require_action_kind()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_kind text;
begin
  select a.kind into v_kind from public.actions a where a.id = new.action_id;
  if v_kind <> tg_argv[0] then
    raise exception 'wrong_action_kind';
  end if;
  return new;
end
$$;

-- Date rules of the plan year. Ranges rather than extract(): they also hold for
-- infinite dates. A plan that is not visible gives a null year, so nothing is
-- raised here and the foreign key rejects the row.

-- Habits start inside the year. Objectives are due inside it, and may start as
-- early as January 1 of the previous year (planning ahead), never after due_on.
create function public.require_action_dates()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_year int;
begin
  select p.year into v_year from public.year_plans p where p.id = new.plan_id;
  if new.kind = 'habit' then
    if new.starts_on not between make_date(v_year, 1, 1) and make_date(v_year, 12, 31) then
      raise exception 'starts_on_outside_plan_year';
    end if;
  else
    if new.due_on not between make_date(v_year, 1, 1) and make_date(v_year, 12, 31) then
      raise exception 'due_on_outside_plan_year';
    end if;
    if new.starts_on < make_date(v_year - 1, 1, 1) then
      raise exception 'starts_on_too_early';
    end if;
    if new.due_on < new.starts_on then
      raise exception 'due_on_before_starts_on';
    end if;
  end if;
  return new;
end
$$;

-- Arguments: date columns that must fall inside the plan year.
create function public.require_in_plan_year()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_year int;
  v_column text;
begin
  select p.year into v_year from public.year_plans p where p.id = new.plan_id;
  foreach v_column in array tg_argv loop
    if (to_jsonb(new) ->> v_column)::date
      not between make_date(v_year, 1, 1) and make_date(v_year, 12, 31)
    then
      raise exception '%_outside_plan_year', v_column;
    end if;
  end loop;
  return new;
end
$$;

-- The week of a review only has to overlap the year: the first and last weeks
-- of a year usually reach into the neighbouring ones.
create function public.require_week_in_plan_year()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_year int;
begin
  select p.year into v_year from public.year_plans p where p.id = new.plan_id;
  if new.week_start not between make_date(v_year, 1, 1) - 6 and make_date(v_year, 12, 31) then
    raise exception 'week_outside_plan_year';
  end if;
  return new;
end
$$;

create function public.require_known_timezone()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.timezone is not null
    and not exists (select 1 from pg_catalog.pg_timezone_names z where z.name = new.timezone)
  then
    raise exception 'invalid_timezone';
  end if;
  return new;
end
$$;

create function public.require_start_in_plan_year()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.starts_on not between make_date(new.year, 1, 1) and make_date(new.year, 12, 31) then
    raise exception 'starts_on_outside_plan_year';
  end if;
  return new;
end
$$;

create function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end
$$;

create trigger c_touch before update on public.vision
  for each row execute function public.touch_updated_at();
create trigger b_immutable before update on public.vision
  for each row execute function public.keep_immutable('user_id');
create trigger b_immutable before update on public.processed_ops
  for each row execute function public.keep_immutable('user_id');

create trigger a_closed before insert or update or delete on public.year_plans
  for each row execute function public.reject_closed_plan();
create trigger b_immutable before update on public.year_plans
  for each row execute function public.keep_immutable('id', 'user_id', 'year');
create trigger c_timezone before insert or update of timezone on public.year_plans
  for each row execute function public.require_known_timezone();

create trigger d_start before insert or update of starts_on on public.year_plans
  for each row execute function public.require_start_in_plan_year();

create trigger b_immutable before update on public.actions
  for each row execute function public.keep_immutable('id', 'user_id', 'plan_id', 'kind');
create trigger c_dates before insert or update of starts_on, due_on on public.actions
  for each row execute function public.require_action_dates();

create trigger d_year before insert or update on public.habit_schedules
  for each row execute function public.require_in_plan_year('effective_from');
create trigger d_year before insert or update on public.habit_pauses
  for each row execute function public.require_in_plan_year('starts_on', 'ends_on');
create trigger d_year before insert or update on public.habit_logs
  for each row execute function public.require_in_plan_year('log_date');
create trigger d_year before insert or update of week_start on public.weekly_reviews
  for each row execute function public.require_week_in_plan_year();

create trigger c_kind before insert or update on public.habit_schedules
  for each row execute function public.require_action_kind('habit');
create trigger c_kind before insert or update on public.habit_pauses
  for each row execute function public.require_action_kind('habit');
create trigger c_kind before insert or update on public.habit_logs
  for each row execute function public.require_action_kind('habit');
create trigger c_kind before insert or update on public.objective_steps
  for each row execute function public.require_action_kind('objective');

do $$
declare
  t text;
begin
  foreach t in array array[
    'areas', 'actions', 'habit_schedules', 'habit_pauses', 'habit_logs',
    'objective_steps', 'rewards', 'redemptions', 'weekly_reviews'
  ] loop
    execute format(
      'create trigger a_closed before insert or update or delete on public.%I
         for each row execute function public.reject_closed_year()', t);
    if t <> 'actions' then
      execute format(
        'create trigger b_immutable before update on public.%I
           for each row execute function public.keep_immutable(''id'', ''user_id'', ''plan_id'')', t);
    end if;
  end loop;
end
$$;

-- ---------------------------------------------------------------------------
-- Access
--
-- Supabase grants broad privileges on new objects by default, so everything is
-- revoked first. anon gets nothing. There is no direct delete at this stage.
-- ---------------------------------------------------------------------------

do $$
declare
  t text;
begin
  foreach t in array array[
    'vision', 'year_plans', 'areas', 'actions', 'habit_schedules', 'habit_pauses',
    'habit_logs', 'objective_steps', 'rewards', 'redemptions', 'weekly_reviews',
    'processed_ops'
  ] loop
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

grant insert (body), update (body) on public.vision to authenticated;

grant insert (year, central_goal, timezone), update (central_goal)
  on public.year_plans to authenticated;

grant insert (plan_id, position, name, icon), update (position, name, icon)
  on public.areas to authenticated;

grant insert (plan_id, name, icon, cost, archived_at), update (name, icon, cost, archived_at)
  on public.rewards to authenticated;

grant
  insert (plan_id, area_id, position, kind, title, icon, starts_on, due_on, size),
  update (title, icon, due_on, size)
  on public.actions to authenticated;

grant insert (plan_id, action_id, position, title, done), update (title, position, done)
  on public.objective_steps to authenticated;

grant insert (plan_id, week_start, worked, hindered, adjust), update (worked, hindered, adjust)
  on public.weekly_reviews to authenticated;

revoke all on function
  public.local_date(timestamptz, text),
  public.can_mark(date, timestamptz, timestamptz, text),
  public.week_quota(int, int),
  public.week_start(date),
  public.reject_closed_plan(),
  public.reject_closed_year(),
  public.keep_immutable(),
  public.require_action_kind(),
  public.require_action_dates(),
  public.require_in_plan_year(),
  public.require_week_in_plan_year(),
  public.require_start_in_plan_year(),
  public.require_known_timezone(),
  public.touch_updated_at()
from public, anon, authenticated;

grant execute on function
  public.local_date(timestamptz, text),
  public.can_mark(date, timestamptz, timestamptz, text),
  public.week_quota(int, int),
  public.week_start(date)
to authenticated;
