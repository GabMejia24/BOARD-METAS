-- Only for Supabase (pg_cron, pg_net, Vault). Run it in the SQL editor after
-- migration 0005 and after deploying send-reminders. It can be run again: it
-- keeps the secret and replaces the job. It never prints the secret.

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- The secret of the scheduled call: generated here, kept in Vault.
select vault.create_secret(
    replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
    'reminders_cron_secret')
  where not exists (select 1 from vault.secrets where name = 'reminders_cron_secret');

-- The function cannot read Vault: it asks whether what it received is the secret.
create or replace function public.is_cron_secret(p_secret text)
returns boolean
language sql stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from vault.decrypted_secrets s
    where s.name = 'reminders_cron_secret'
      and sha256(convert_to(s.decrypted_secret, 'UTF8')) = sha256(convert_to(p_secret, 'UTF8')))
$$;

revoke all on function public.is_cron_secret(text) from public, anon, authenticated;
grant execute on function public.is_cron_secret(text) to service_role;

-- A job with the same name is replaced.
select cron.schedule(
  'send-reminders',
  '*/5 * * * *',
  $job$
  select net.http_post(
    url := 'https://nvbwvwuapxgmzdhtotov.supabase.co/functions/v1/send-reminders',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret',
      (select s.decrypted_secret from vault.decrypted_secrets s where s.name = 'reminders_cron_secret')),
    body := '{"action":"run"}'::jsonb,
    timeout_milliseconds := 60000)
  $job$
);
