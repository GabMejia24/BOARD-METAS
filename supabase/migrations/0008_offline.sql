-- Stage 7: marking without connection, and the backup.
-- Applies on top of 0007, as the owner of its tables, without touching any row.
-- The published client keeps working: mark_habit and unmark_habit behave as
-- before and also write down when the mark changed.

-- ---------------------------------------------------------------------------
-- Structure
-- ---------------------------------------------------------------------------

-- The last change of each habit and day, unmarking included: between devices the
-- latest touch wins, not the latest to arrive. op_id is null for mark_habit and
-- unmark_habit.
create table public.habit_mark_changes (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  plan_id uuid not null,
  action_id uuid not null,
  log_date date not null constraint habit_mark_changes_log_date_finite check (isfinite(log_date)),
  changed_at timestamptz not null
    constraint habit_mark_changes_changed_at_finite check (isfinite(changed_at)),
  op_id uuid,
  primary key (action_id, log_date),
  foreign key (plan_id, user_id) references public.year_plans (id, user_id),
  foreign key (action_id, plan_id) references public.actions (id, plan_id)
);

create table public.account_backups (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  backed_up_at timestamptz not null
    constraint account_backups_backed_up_at_finite check (isfinite(backed_up_at))
);

create trigger a_closed before insert or update or delete on public.habit_mark_changes
  for each row execute function public.reject_closed_year();
create trigger b_immutable before update on public.habit_mark_changes
  for each row execute function public.keep_immutable('user_id', 'plan_id', 'action_id', 'log_date');
create trigger c_kind before insert or update on public.habit_mark_changes
  for each row execute function public.require_action_kind('habit');
create trigger d_year before insert or update on public.habit_mark_changes
  for each row execute function public.require_in_plan_year('log_date');
create trigger b_immutable before update on public.account_backups
  for each row execute function public.keep_immutable('user_id');

do $$
declare
  t text;
begin
  foreach t in array array['habit_mark_changes', 'account_backups'] loop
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

-- ---------------------------------------------------------------------------
-- Helpers (the client cannot call them)
-- ---------------------------------------------------------------------------

-- open_dates of 0003, as of any moment.
create function public.open_dates_at(p_plan public.year_plans, p_at timestamptz)
returns setof date
language plpgsql
stable
set search_path = ''
as $$
declare
  v_today date := public.local_date(p_at, coalesce(p_plan.timezone, 'UTC'));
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

create or replace function public.open_dates(p_plan public.year_plans)
returns setof date
language plpgsql
stable
set search_path = ''
as $$
begin
  return query select public.open_dates_at(p_plan, public.app_now());
end
$$;

-- What mark_habit asks of a date, besides being open.
create function public.require_markable(p_action public.actions, p_plan public.year_plans, p_date date)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_schedule public.habit_schedules;
begin
  if exists (
    select 1 from public.action_archives x
    where x.action_id = p_action.id
      and p_date >= public.local_date(x.archived_at, p_plan.timezone)
      and (x.restored_at is null or p_date < public.local_date(x.restored_at, p_plan.timezone)))
  then
    raise exception 'day_not_open';
  end if;
  if exists (
    select 1 from public.habit_pauses s
    where s.action_id = p_action.id and p_date between s.starts_on and s.ends_on
  ) then
    raise exception 'habit_paused';
  end if;
  select * into v_schedule from public.habit_schedules s
    where s.action_id = p_action.id and s.effective_from <= public.week_start(p_date) + 6
    order by s.effective_from desc limit 1;
  if v_schedule.mode = 'days' and not extract(isodow from p_date)::int = any (v_schedule.weekdays) then
    raise exception 'day_not_scheduled';
  end if;
end
$$;

-- The moment kept never goes back.
create function public.note_mark_change(p_action public.actions, p_date date, p_at timestamptz, p_op uuid)
returns void
language sql
set search_path = ''
as $$
  insert into public.habit_mark_changes as c (user_id, plan_id, action_id, log_date, changed_at, op_id)
    values (auth.uid(), p_action.plan_id, p_action.id, p_date, p_at, p_op)
    on conflict (action_id, log_date) do update
      set changed_at = greatest(c.changed_at, excluded.changed_at), op_id = excluded.op_id
$$;

-- The answer this operation of the caller already got; null if it is new.
create function public.synced_by_op(p_op uuid, p_action uuid, p_date date, p_marked boolean)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_op public.processed_ops;
begin
  select * into v_op from public.processed_ops o where o.user_id = auth.uid() and o.op_id = p_op;
  if not found then
    return null;
  end if;
  if v_op.kind <> 'mark'
    or (v_op.result ->> 'action_id')::uuid is distinct from p_action
    or (v_op.result ->> 'date')::date is distinct from p_date
    or (v_op.result ->> 'marked')::boolean is distinct from p_marked
  then
    raise exception 'op_reused';
  end if;
  return v_op.result ->> 'answer';
end
$$;

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------

-- p_seconds_ago rather than a time: a wrong clock on the device does not move the
-- day. p_after: the previous operation of the same device on this habit and day;
-- while that is the last change, the network cannot have inverted the two.
create function public.sync_mark(
  p_op uuid,
  p_action uuid,
  p_date date,
  p_marked boolean,
  p_seconds_ago numeric,
  p_after uuid default null
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action public.actions;
  v_plan public.year_plans;
  v_answer text;
  v_at timestamptz;
  v_last_at timestamptz;
  v_last_op uuid;
  v_before bigint;
begin
  if p_op is null then
    raise exception 'invalid_request';
  end if;
  -- Before anything else: the year may be closed or the action gone since.
  v_answer := public.synced_by_op(p_op, p_action, p_date, p_marked);
  if v_answer is not null then
    return v_answer;
  end if;
  v_action := public.lock_own_action(p_action);
  v_plan := public.lock_own_plan(v_action.plan_id);
  -- After the lock: a repeat that had to wait sees what the first one did.
  v_answer := public.synced_by_op(p_op, p_action, p_date, p_marked);
  if v_answer is not null then
    return v_answer;
  end if;
  perform public.require_loggable(v_action, v_plan);
  if p_marked is null then
    raise exception 'invalid_request';
  end if;
  -- NaN sorts above infinity, so the second test catches both.
  if p_seconds_ago is null or p_seconds_ago < 0 or p_seconds_ago >= 'Infinity'::numeric then
    raise exception 'invalid_moment';
  end if;
  if p_seconds_ago > 14 * 24 * 60 * 60 then
    raise exception 'mark_too_old';
  end if;
  v_at := public.app_now() - make_interval(secs => p_seconds_ago::double precision);
  -- Before the activation there was nothing to touch.
  if p_date is null
    or v_at < v_plan.activated_at
    or p_date not in (select public.open_dates_at(v_plan, v_at))
    or p_date < v_action.starts_on
  then
    raise exception 'day_not_open';
  end if;

  select c.changed_at, c.op_id into v_last_at, v_last_op from public.habit_mark_changes c
    where c.action_id = p_action and c.log_date = p_date and c.user_id = auth.uid();
  if not found then
    -- A mark older than this table.
    select l.marked_at into v_last_at from public.habit_logs l
      where l.action_id = p_action and l.log_date = p_date and l.user_id = auth.uid();
  end if;

  if v_last_at > v_at and (p_after is null or p_after is distinct from v_last_op) then
    v_answer := 'superseded';
  else
    v_answer := 'applied';
    if p_marked is distinct from exists (
      select 1 from public.habit_logs l where l.action_id = p_action and l.log_date = p_date)
    then
      -- Archived since the touch: only the days before the one of the archive.
      if v_action.archived_at is not null
        and not (v_at < v_action.archived_at
          and p_date < public.local_date(v_action.archived_at, v_plan.timezone))
      then
        raise exception 'action_archived';
      end if;
      if p_marked then
        perform public.require_markable(v_action, v_plan, p_date);
        insert into public.habit_logs (user_id, plan_id, action_id, log_date, marked_at)
          values (auth.uid(), v_plan.id, p_action, p_date, v_at);
      else
        v_before := public.plan_balance(v_plan);
        delete from public.habit_logs where action_id = p_action and log_date = p_date and user_id = auth.uid();
        perform public.require_unspent(v_plan, v_before);
      end if;
    end if;
    perform public.note_mark_change(v_action, p_date, v_at, p_op);
  end if;

  insert into public.processed_ops (user_id, op_id, kind, result)
    values (auth.uid(), p_op, 'mark',
      jsonb_build_object('action_id', p_action, 'date', p_date, 'marked', p_marked, 'answer', v_answer));
  return v_answer;
end
$$;

-- As in 0003, plus: the change is written down.
create or replace function public.mark_habit(p_action uuid, p_date date)
returns void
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
  perform public.require_loggable(v_action, v_plan);
  if exists (select 1 from public.habit_logs l where l.action_id = p_action and l.log_date = p_date) then
    if p_date in (select public.open_dates(v_plan)) then
      perform public.note_mark_change(v_action, p_date, public.app_now(), null);
    end if;
    return;
  end if;
  if v_action.archived_at is not null then
    raise exception 'action_archived';
  end if;
  if p_date is null
    or p_date not in (select public.open_dates(v_plan))
    or p_date < v_action.starts_on
  then
    raise exception 'day_not_open';
  end if;
  perform public.require_markable(v_action, v_plan, p_date);
  insert into public.habit_logs (user_id, plan_id, action_id, log_date, marked_at)
    values (auth.uid(), v_plan.id, p_action, p_date, public.app_now());
  perform public.note_mark_change(v_action, p_date, public.app_now(), null);
end
$$;

create or replace function public.unmark_habit(p_action uuid, p_date date)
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
    if p_date in (select public.open_dates(v_plan)) then
      perform public.note_mark_change(v_action, p_date, public.app_now(), null);
    end if;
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
  perform public.note_mark_change(v_action, p_date, public.app_now(), null);
end
$$;

-- As in 0004, plus: what was written down about its marks goes with the action.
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
  delete from public.habit_mark_changes where action_id = p_action and user_id = auth.uid();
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

-- Everything of the account but its devices, what was sent to them and the
-- processed operations. One statement, so one snapshot. A new table with data of
-- the user goes here and in tools/restore.ts.
create function public.export_backup()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_result jsonb;
begin
  if v_user is null then
    raise exception 'not_found';
  end if;
  select jsonb_build_object(
    'format', 'mi-plan',
    'version', 1,
    'exported_at', public.app_now(),
    'tables', jsonb_build_object(
      'vision', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.vision t where t.user_id = v_user),
      'year_plans', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.year_plans t where t.user_id = v_user),
      'mandalas', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.mandalas t where t.user_id = v_user),
      'areas', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.areas t where t.user_id = v_user),
      'actions', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.actions t where t.user_id = v_user),
      'action_links', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.action_links t where t.user_id = v_user),
      'action_archives', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.action_archives t where t.user_id = v_user),
      'habit_schedules', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.habit_schedules t where t.user_id = v_user),
      'habit_pauses', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.habit_pauses t where t.user_id = v_user),
      'habit_logs', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.habit_logs t where t.user_id = v_user),
      'habit_mark_changes', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.habit_mark_changes t where t.user_id = v_user),
      'habit_seals', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.habit_seals t where t.user_id = v_user),
      'objective_steps', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.objective_steps t where t.user_id = v_user),
      'rewards', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.rewards t where t.user_id = v_user),
      'redemptions', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.redemptions t where t.user_id = v_user),
      'weekly_reviews', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.weekly_reviews t where t.user_id = v_user),
      'reminder_settings', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.reminder_settings t where t.user_id = v_user),
      'account_backups', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.account_backups t where t.user_id = v_user)
    )
  ) into v_result;
  return v_result;
end
$$;

create function public.note_backup()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not_found';
  end if;
  insert into public.account_backups (user_id, backed_up_at) values (auth.uid(), public.app_now())
    on conflict (user_id) do update set backed_up_at = excluded.backed_up_at;
end
$$;

create function public.last_backup()
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select b.backed_up_at from public.account_backups b where b.user_id = auth.uid()
$$;

-- ---------------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------------

-- The functions replaced above keep their grants.
revoke all on function
  public.open_dates_at(public.year_plans, timestamptz),
  public.require_markable(public.actions, public.year_plans, date),
  public.note_mark_change(public.actions, date, timestamptz, uuid),
  public.synced_by_op(uuid, uuid, date, boolean),
  public.sync_mark(uuid, uuid, date, boolean, numeric, uuid),
  public.export_backup(),
  public.note_backup(),
  public.last_backup()
from public, anon, authenticated;

grant execute on function
  public.sync_mark(uuid, uuid, date, boolean, numeric, uuid),
  public.export_backup(),
  public.note_backup(),
  public.last_backup()
to authenticated;
