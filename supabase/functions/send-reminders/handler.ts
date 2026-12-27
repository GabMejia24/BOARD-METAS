// The requests of send-reminders, with everything from outside passed in.
import { type Claim, compose, corsHeaders, isPushEndpoint, type Notice, type Outcome, secondsLeft, testNotice } from './logic.ts';
import type { Level } from './phrases.ts';

export interface Device {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

export interface Deps {
  /** The signed-in user of this token, checked with the server; null if none. */
  userId(token: string): Promise<string | null>;
  isCronSecret(secret: string): Promise<boolean>;
  readKeys(): Promise<VapidKeys | null>;
  /** Stores the pair unless there is one already. */
  insertKeys(keys: VapidKeys): Promise<void>;
  generateKeys(): VapidKeys;
  claim(now: Date): Promise<Claim[]>;
  findDevice(userId: string, endpoint: string): Promise<Device | null>;
  level(userId: string): Promise<Level>;
  removeDevice(deviceId: string): Promise<void>;
  releaseClaim(logId: string): Promise<void>;
  /** Encrypts and posts, without following redirects. */
  push(device: Device, notice: Notice, keys: VapidKeys, ttl: number): Promise<Outcome>;
  now(): Date;
}

/** Two first runs at once both insert; only one pair stays, and both read it. */
export async function vapidKeys(deps: Deps): Promise<VapidKeys> {
  const stored = await deps.readKeys();
  if (stored) return stored;
  await deps.insertKeys(deps.generateKeys());
  const winner = await deps.readKeys();
  if (!winner) throw new Error('no VAPID keys');
  return winner;
}

/** A test notification is only worth this long. */
const TEST_TTL = 600;

async function deliver(deps: Deps, device: Device, notice: Notice, keys: VapidKeys, ttl: number): Promise<Outcome> {
  if (!isPushEndpoint(device.endpoint)) return 'failed';
  let result: Outcome;
  try {
    result = await deps.push(device, notice, keys, ttl);
  } catch {
    // Broken keys or no answer in time: it may have arrived, so no retry.
    return 'failed';
  }
  if (result === 'gone') await deps.removeDevice(device.id);
  return result;
}

type Count = Record<Outcome | 'expired', number>;

async function run(deps: Deps): Promise<Count> {
  const keys = await vapidKeys(deps);
  const count: Count = { sent: 0, gone: 0, retry: 0, failed: 0, expired: 0 };
  await Promise.all(
    (await deps.claim(deps.now())).map(async (claim) => {
      try {
        const device = { id: claim.device_id, endpoint: claim.endpoint, p256dh: claim.p256dh, auth: claim.auth };
        // Measured when it leaves: the claim may have been made just before the deadline.
        const ttl = secondsLeft(claim.expires_at, deps.now());
        if (ttl <= 0) {
          count.expired += 1;
          return;
        }
        const result = await deliver(deps, device, compose(claim), keys, ttl);
        if (result === 'retry') await deps.releaseClaim(claim.log_id);
        count[result] += 1;
      } catch {
        // One broken reminder does not stop the others.
        count.failed += 1;
      }
    }),
  );
  return count;
}

const word = (value: unknown) => (typeof value === 'string' && /^\w{1,40}$/.test(value) ? value : '');

const describe = (error: unknown) => {
  const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown };
  return [word(name) || 'Error', word(code)];
};

export async function handle(request: Request, deps: Deps): Promise<Response> {
  const cors = corsHeaders(request.headers.get('origin'));
  const reply = (status: number, body: unknown) => Response.json(body, { status, headers: cors });

  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (request.method !== 'POST') return reply(405, { error: 'method_not_allowed' });
  try {
    const input = ((await request.json().catch(() => null)) ?? {}) as { action?: unknown; endpoint?: unknown };

    if (input.action === 'run') {
      const secret = request.headers.get('x-cron-secret');
      if (!secret || !(await deps.isCronSecret(secret))) return reply(401, { error: 'unauthorized' });
      return reply(200, await run(deps));
    }

    if (input.action !== 'public_key' && input.action !== 'test') return reply(400, { error: 'unknown_action' });
    const token = /^Bearer (.+)$/.exec(request.headers.get('authorization') ?? '')?.[1];
    const user = token ? await deps.userId(token) : null;
    if (!user) return reply(401, { error: 'unauthorized' });

    if (input.action === 'public_key') return reply(200, { publicKey: (await vapidKeys(deps)).publicKey });

    // Only a device registered to this account: never an address from the request.
    const device = isPushEndpoint(input.endpoint) ? await deps.findDevice(user, input.endpoint) : null;
    if (!device) return reply(404, { error: 'invalid_device' });
    const date = deps.now().toISOString().slice(0, 10);
    const expires = new Date(deps.now().getTime() + TEST_TTL * 1000);
    const notice = testNotice(await deps.level(user), date, device.id, expires);
    const result = await deliver(deps, device, notice, await vapidKeys(deps), TEST_TTL);
    if (result === 'sent') return reply(200, { ok: true });
    return result === 'gone' ? reply(410, { error: 'invalid_device' }) : reply(502, { error: 'send_failed' });
  } catch (error) {
    // Kind and code only: a message or an object can quote an address or a key.
    console.error('send-reminders:', ...describe(error));
    return reply(500, { error: 'internal' });
  }
}
