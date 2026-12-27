// Edge Function send-reminders: only wiring. Deploy with --no-verify-jwt; every
// request is authenticated in handler.ts.
import { createClient } from 'npm:@supabase/supabase-js@2.121.0';
import { generateRequestDetails, generateVAPIDKeys } from 'npm:web-push@4.0.0';
import { type Deps, handle } from './handler.ts';
import { outcome, pushOptions } from './logic.ts';

/** The new secret key; the legacy one where the project has no other. */
function secretKey(): string {
  const named = Deno.env.get('SUPABASE_SECRET_KEYS');
  return (named && (JSON.parse(named) as Record<string, string>).default) || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
}

const PROJECT_URL = Deno.env.get('SUPABASE_URL')!;

const db = createClient(PROJECT_URL, secretKey(), {
  auth: { persistSession: false, autoRefreshToken: false },
});

/** The data of a query, or its error as an exception. */
async function read<T>(query: PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>): Promise<T> {
  const { data, error } = await query;
  if (error) throw Object.assign(new Error('database'), { name: 'DatabaseError', code: error.code });
  return data as T;
}

const deps: Deps = {
  now: () => new Date(),
  async userId(token) {
    const { data, error } = await db.auth.getUser(token);
    return error ? null : (data.user?.id ?? null);
  },
  // Defined in schedule.sql, next to the secret it reads.
  isCronSecret: async (secret) => (await read(db.rpc('is_cron_secret', { p_secret: secret }))) === true,
  async readKeys() {
    const row = await read<{ public_key: string; private_key: string } | null>(
      db.from('push_config').select('public_key, private_key').maybeSingle(),
    );
    return row && { publicKey: row.public_key, privateKey: row.private_key };
  },
  async insertKeys({ publicKey, privateKey }) {
    await read(
      db
        .from('push_config')
        .upsert({ id: true, public_key: publicKey, private_key: privateKey }, { onConflict: 'id', ignoreDuplicates: true }),
    );
  },
  generateKeys: () => generateVAPIDKeys(),
  claim: (now) => read(db.rpc('claim_reminders', { p_now: now.toISOString() })),
  findDevice: (userId, endpoint) =>
    read(
      db.from('push_devices').select('id, endpoint, p256dh, auth').eq('user_id', userId).eq('endpoint', endpoint).maybeSingle(),
    ),
  async level(userId) {
    const row = await read<{ level: 'soft' | 'hard' | 'merciless' } | null>(
      db.from('reminder_settings').select('level').eq('user_id', userId).maybeSingle(),
    );
    return row?.level ?? 'hard';
  },
  async removeDevice(id) {
    await read(db.from('push_devices').delete().eq('id', id));
  },
  async releaseClaim(id) {
    await read(db.from('reminder_log').delete().eq('id', id));
  },
  async push(device, notice, keys, ttl) {
    const details = generateRequestDetails(
      { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
      JSON.stringify(notice),
      pushOptions(PROJECT_URL, keys, ttl),
    );
    // fetch sets Content-Length itself.
    const { 'Content-Length': _, ...headers } = details.headers as Record<string, string | number>;
    const response = await fetch(details.endpoint, {
      method: details.method,
      headers: Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, String(value)])),
      body: new Uint8Array(details.body!),
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
    await response.body?.cancel();
    return outcome(response.status);
  },
};

Deno.serve((request) => handle(request, deps));
