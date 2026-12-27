-- Stage 4B: push reminders.
-- Applies on top of 0004, as the owner of its tables, with rows already there.
-- The published client keeps working: every new column has a default or is
-- optional, and create_habit still answers to its calls.
--
-- What only exists on Supabase (pg_cron, pg_net, Vault) is in ../schedule.sql.
-- The function send-reminders signs in as service_role: claim_reminders decides
-- what to send, the function words it and sends it.

-- ---------------------------------------------------------------------------
-- Structure
-- ---------------------------------------------------------------------------

alter table public.mandalas add column reminders_on boolean not null default true;
alter table public.mandalas add column reminder_time time not null default '21:00'
  constraint mandalas_reminder_time_range check (reminder_time between '12:00' and '23:30');

alter table public.actions add column reminder_time time
  constraint actions_reminder_time_range check (reminder_time between '05:00' and '23:30');
alter table public.actions add constraint actions_reminder_time_habit
  check (reminder_time is null or kind = 'habit');

-- Only the push services of the known browsers: the function sends requests to
-- whatever is stored here. The same pattern is in send-reminders/logic.ts.
create function public.is_push_endpoint(p_endpoint text)
returns boolean
language sql immutable
set search_path = ''
as $$
  select coalesce(
    length(p_endpoint) <= 2048
    and p_endpoint ~ '^https://(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)+notify\.windows\.com|([a-z0-9-]+\.)*push\.apple\.com)(:443)?/[!-~]*$',
    false)
$$;

create table public.reminder_settings (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  level text not null default 'hard' check (level in ('soft', 'hard', 'merciless'))
);

create table public.push_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  endpoint text not null unique,
  -- base64url: an uncompressed P-256 point (65 bytes) and a 16 byte secret.
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
    constraint push_devices_created_at_finite check (isfinite(created_at)),
  constraint push_devices_endpoint_allowed check (public.is_push_endpoint(endpoint)),
  constraint push_devices_p256dh check (p256dh ~ '^B[A-Za-z0-9_-]{86}=?$'),
  constraint push_devices_auth check (auth ~ '^[A-Za-z0-9_-]{22}(==)?$')
);

create index push_devices_user on public.push_devices (user_id);

-- One row, written once by the function. The primary key leaves room for no more.
create table public.push_config (
  id boolean primary key default true check (id),
  public_key text not null,
  private_key text not null,
  created_at timestamptz not null default now()
    constraint push_config_created_at_finite check (isfinite(created_at))
);

-- What was already claimed. ref is the action, the mandala or (comeback) the plan.
create table public.reminder_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  device_id uuid not null references public.push_devices (id) on delete cascade,
  local_date date not null constraint reminder_log_local_date_finite check (isfinite(local_date)),
  kind text not null check (kind in ('habit', 'closing', 'comeback')),
  ref uuid not null,
  claimed_at timestamptz not null default now()
    constraint reminder_log_claimed_at_finite check (isfinite(claimed_at)),
  unique (device_id, local_date, kind, ref)
);

create trigger b_immutable before update on public.reminder_settings
  for each row execute function public.keep_immutable('user_id');

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------

create function public.register_device(p_endpoint text, p_p256dh text, p_auth text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_id uuid;
begin
  if v_user is null then
    raise exception 'not_found';
  end if;
  if not public.is_push_endpoint(p_endpoint)
    or p_p256dh is null or p_p256dh !~ '^B[A-Za-z0-9_-]{86}=?$'
    or p_auth is null or p_auth !~ '^[A-Za-z0-9_-]{22}(==)?$'
  then
    raise exception 'invalid_device';
  end if;
  -- One registration at a time for each endpoint and for each account (or two
  -- could pass the limit). Always in this order, so that two cannot deadlock.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('register_endpoint:' || p_endpoint, 0));
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('register_device:' || v_user::text, 0));
  if (select count(*) from public.push_devices d where d.user_id = v_user and d.endpoint <> p_endpoint) >= 10 then
    raise exception 'device_limit';
  end if;

  -- Knowing an address is not enough to take a device from another account: the
  -- same browser also has the same keys.
  if exists (
    select 1 from public.push_devices d
    where d.endpoint = p_endpoint and d.user_id <> v_user and (d.p256dh <> p_p256dh or d.auth <> p_auth)
  ) then
    raise exception 'invalid_device';
  end if;
  -- The browser signed in with another account: what was claimed for the previous one goes.
  delete from public.push_devices d where d.endpoint = p_endpoint and d.user_id <> v_user;
  insert into public.push_devices (user_id, endpoint, p256dh, auth)
    values (v_user, p_endpoint, p_p256dh, p_auth)
    on conflict (endpoint) do update
      set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth
    returning id into v_id;
  return v_id;
end
$$;

create function public.remove_device(p_endpoint text)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.push_devices where endpoint = p_endpoint and user_id = auth.uid()
$$;

-- What has to be sent at p_now, written down and returned in one step.
--
-- Whether a habit is still pending, paused, or on a streak comes from
-- plan_progress_base, the same calculation the screen shows, and habit_weeks.
create function public.claim_reminders(p_now timestamptz)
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
          jsonb_build_object('title', p.title, 'streak', p.streak, 'unit', p.unit,
            'at_risk', p.at_risk, 'missed', p.missed) as body
        from pending p
    ),
    triggers as (
      select 'habit'::text as kind, f.id as ref, f.at_time, f.mandala_position, f.area_position, f.square,
          f.body, f.title
        from facts f
       where (v_date + f.at_time) at time zone v_plan.timezone > p_now - interval '1 hour'
         and (v_date + f.at_time) at time zone v_plan.timezone <= p_now
      union all
      select 'closing', m.id, m.reminder_time, m.position, 0, 0,
          jsonb_build_object(
            'mandala', m.name,
            'total', (select count(*) from habits h where h.mandala_id = m.id and h.today),
            'done', (select count(*) from habits h where h.mandala_id = m.id and h.today and h.marked),
            'pending', (select jsonb_agg(f.body order by f.area_position, f.square)
              from facts f where f.mandala_id = m.id)),
          (select f.title from facts f where f.mandala_id = m.id order by f.area_position, f.square limit 1)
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
      select t.kind, t.ref, t.at_time, t.body from triggers t cross join back b where not b.yes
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

-- Replaced, not overloaded: two candidates would make the old calls ambiguous.
drop function public.create_habit(uuid, int, text, text, text, smallint[], int, int);

create function public.create_habit(
  p_area uuid,
  p_position int,
  p_title text,
  p_icon text,
  p_mode text,
  p_weekdays smallint[],
  p_times int,
  p_minutes int default null,
  p_reminder_time time default null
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

  insert into public.actions (user_id, plan_id, area_id, position, kind, title, icon, starts_on, minutes, reminder_time)
    values (auth.uid(), v_plan.id, p_area, p_position, 'habit', p_title, p_icon, v_starts, p_minutes, p_reminder_time)
    returning id into v_id;
  insert into public.habit_schedules (user_id, plan_id, action_id, mode, weekdays, times, effective_from)
    values (auth.uid(), v_plan.id, v_id, p_mode, p_weekdays, p_times, v_starts);
  return v_id;
end
$$;

-- ---------------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------------

do $$
declare
  t text;
begin
  foreach t in array array['reminder_settings', 'push_devices', 'push_config', 'reminder_log'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
  end loop;
  -- push_config and reminder_log get no policy and no grant: the server only.
  foreach t in array array['reminder_settings', 'push_devices'] loop
    execute format(
      'create policy owner_only on public.%I for all to authenticated
         using (user_id = (select auth.uid()))
         with check (user_id = (select auth.uid()))', t);
  end loop;
end
$$;

grant select, insert (level), update (level) on public.reminder_settings to authenticated;
-- The keys of a device are not readable, not even by its owner.
grant select (id, user_id, endpoint, created_at) on public.push_devices to authenticated;
grant update (reminders_on, reminder_time) on public.mandalas to authenticated;
grant update (reminder_time) on public.actions to authenticated;

grant select, insert on public.push_config to service_role;
grant select, delete on public.push_devices, public.reminder_log to service_role;
grant select on public.reminder_settings to service_role;

revoke all on function
  public.is_push_endpoint(text),
  public.register_device(text, text, text),
  public.remove_device(text),
  public.claim_reminders(timestamptz),
  public.create_habit(uuid, int, text, text, text, smallint[], int, int, time)
from public, anon, authenticated;

grant execute on function
  public.register_device(text, text, text),
  public.remove_device(text),
  public.create_habit(uuid, int, text, text, text, smallint[], int, int, time)
to authenticated;

grant execute on function public.claim_reminders(timestamptz) to service_role;
