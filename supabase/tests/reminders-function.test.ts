// The pure parts of send-reminders: phrases, decisions and requests.
import { describe, expect, it, vi } from 'vitest';
import { type Deps, type Device, handle, type VapidKeys } from '../functions/send-reminders/handler.ts';
import { type Claim, compose, type HabitFacts, outcome, pushOptions } from '../functions/send-reminders/logic.ts';
import { type Level, phrase, PHRASES, type Situation } from '../functions/send-reminders/phrases.ts';

const LEVELS: Level[] = ['soft', 'hard', 'merciless'];
const all = LEVELS.flatMap((level) =>
  Object.entries(PHRASES[level]).flatMap(([situation, list]) =>
    list.map((text) => ({ level, situation: situation as Situation, text })),
  ),
);

const SLOTS: Record<Situation, string[]> = {
  pending: [],
  closing_one: ['habit'],
  closing_some: ['left', 'done', 'total'],
  closing_low: ['left', 'done', 'total'],
  streak_risk: ['habit', 'streak'],
  missed: ['habit', 'missed'],
  comeback: ['habit', 'days'],
  test: [],
};

describe('the phrases', () => {
  it('has several for every level and situation, all different', () => {
    for (const level of LEVELS) {
      expect(Object.keys(PHRASES[level]).sort()).toEqual(Object.keys(SLOTS).sort());
      for (const [situation, list] of Object.entries(PHRASES[level])) {
        expect(list.length, `${level} ${situation}`).toBeGreaterThanOrEqual(4);
      }
    }
    expect(new Set(all.map((p) => p.text)).size).toBe(all.length);
  });

  // Never the body, the weight, what the person is worth or food as guilt; no
  // threats, punishments, skipping meals or training more. Same limit on every level.
  const FORBIDDEN = [
    'cuerpo|peso\\b|gord|flac|barriga|panza|figura|espejo|talla|feo|fea\\b',
    'vales|no sirves|in[uú]til|fracas|perdedor|basura|mediocre|pat[eé]tic|d[eé]bil|floj|vag[oa]\\b|verg[uü]enza|asco|idiota|est[uú]pid|nadie te|decepci',
    'comida|comer|come\\b|cena|desayun|almuerz|dieta|calor[ií]a|hambre|ayun',
    'castig|merec|paga(r[aá]s)? caro|o si no|te vas a arrepentir|sufr|dolor|golpe|muer',
    'salt(a|ar|ate) |sin dormir|el doble|doble sesi|compensa|de m[aá]s\\b|entrena|sudor',
  ];

  it('stay inside the tone limits', () => {
    for (const { level, situation, text } of all) {
      for (const pattern of FORBIDDEN) {
        expect(text, `${level} ${situation}`).not.toMatch(new RegExp(pattern, 'iu'));
      }
      expect(text).not.toMatch(/[!¡]/);
    }
  });

  // Only what is recorded: no motives, no time available, nothing about real life.
  const UNRECORDED = [
    'sin hacer|no (lo )?hiciste|no (lo )?has hecho|sigue sin hacerse|sin cumplir(te)? nada',
    'descuido|evitando|evitas|flojera|pereza|falta de tiempo|tiempo libre|fue (una )?decisi|elegiste (no|la excusa)',
    'costumbre|como siempre|otra vez|de nuevo|no pude|ya sabes|va ganando|para después',
    'estás (apostando|mostrando|negociando|dejando)|regalaste|el d[ií]a, no|palabra tambi[eé]n|te cost[oó]|quer[ií]as',
  ];

  it('assert only what is recorded', () => {
    for (const { level, situation, text } of all) {
      for (const pattern of UNRECORDED) {
        expect(text, `${level} ${situation}`).not.toMatch(new RegExp(pattern, 'iu'));
      }
    }
  });

  it('claim no more than the app knows', () => {
    for (const { text } of all) expect(text).not.toMatch(/pasaron|callad|un d[ií]a en blanco/iu);
  });

  it('lower the tone to come back, also on the hard levels', () => {
    const calm = all.filter((p) => p.situation === 'comeback');
    for (const { level, text } of calm) {
      expect(text, level).not.toMatch(/excusa|pretexto|promes|promet|palabra|fall|romp|arrepent|explicar|en serio|[¿?]/iu);
      expect(text, level).toContain('{habit}');
    }
  });

  it('use only the facts of their situation and fit a notification', () => {
    const slots = { habit: 'h'.repeat(40), streak: '52 semanas', left: 64, done: 64, total: 64, missed: 365, days: 365 };
    for (const { level, situation, text } of all) {
      const used = [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
      for (const slot of used) expect(SLOTS[situation], `${level} ${situation}: ${text}`).toContain(slot);
      const filled = text.replace(/\{(\w+)\}/g, (_, name: keyof typeof slots) => String(slots[name]));
      expect(filled.length, filled).toBeLessThanOrEqual(130);
      expect(text.replace(/\{\w+\}/g, '').length, text).toBeLessThanOrEqual(80);
    }
  });

  it('does not repeat the one of the day before', () => {
    const dates = ['2027-02-27', '2027-02-28', '2027-03-01', '2027-03-02', '2027-12-31', '2028-01-01'];
    for (const level of LEVELS) {
      for (const situation of Object.keys(SLOTS) as Situation[]) {
        for (let i = 1; i < dates.length; i += 1) {
          if (Date.parse(dates[i]!) - Date.parse(dates[i - 1]!) !== 86_400_000) continue;
          expect(phrase(level, situation, dates[i]!, 'ref')).not.toBe(phrase(level, situation, dates[i - 1]!, 'ref'));
        }
      }
    }
  });
});

const habit = (facts: Partial<HabitFacts> = {}): HabitFacts => ({
  title: 'Leer',
  streak: 0,
  unit: 'days',
  at_risk: false,
  missed: 0,
  ...facts,
});
const base = {
  log_id: 'l',
  device_id: 'd',
  endpoint: 'https://fcm.googleapis.com/fcm/send/x',
  p256dh: 'p',
  auth: 'a',
  level: 'hard' as const,
  ref: 'r',
  date: '2027-03-10',
  expires_at: '2027-03-10T13:00:00+00:00',
};
const closing = (done: number, pending: HabitFacts[]): Claim => ({
  ...base,
  kind: 'closing',
  facts: { mandala: 'Salud', done, total: done + pending.length, pending },
});

/** The situation whose list the body came from. */
function situationOf(claim: Claim): Situation {
  const body = compose(claim).body;
  const found = (Object.entries(PHRASES[claim.level]) as [Situation, string[]][]).find(([, list]) =>
    list.some((text) => new RegExp(`^${text.replace(/[.?*+()]/g, '\\$&').replace(/\{\w+\}/g, '.+')}$`).test(body)),
  );
  return found![0];
}

describe('compose', () => {
  it('picks the situation from the facts', () => {
    const one = (facts: HabitFacts): Claim => ({ ...base, kind: 'habit', facts });
    expect(situationOf(one(habit()))).toBe('pending');
    expect(situationOf(one(habit({ missed: 2 })))).toBe('missed');
    expect(situationOf(one(habit({ streak: 4, at_risk: true, missed: 1 })))).toBe('streak_risk');
    expect(situationOf(closing(2, [habit()]))).toBe('closing_one');
    expect(situationOf(closing(2, [habit({ missed: 3 })]))).toBe('missed');
    expect(situationOf(closing(0, [habit(), habit()]))).toBe('closing_low');
    expect(situationOf(closing(2, [habit(), habit()]))).toBe('closing_some');
    expect(situationOf(closing(2, [habit(), habit({ streak: 9, at_risk: true })]))).toBe('streak_risk');
    expect(situationOf({ ...base, kind: 'comeback', facts: { title: 'Leer', idle: 8 } })).toBe('comeback');
  });

  it('titles with the habit or the mandala, opens Hoy and shortens long names', () => {
    expect(compose(closing(0, [habit()]))).toMatchObject({ title: 'Salud', tag: 'closing-r', url: '' });
    const long = compose({ ...base, kind: 'habit', facts: habit({ title: 'a'.repeat(80) }) });
    expect(long.title).toHaveLength(40);
  });

  it('names the device record and the deadline, which the worker checks', () => {
    expect(compose(closing(0, [habit()]))).toMatchObject({ device: 'd', expires_at: base.expires_at });
  });

  it('fills every slot', () => {
    for (const level of LEVELS) {
      for (let day = 1; day <= 7; day += 1) {
        const date = `2027-03-0${day}`;
        const claims: Claim[] = [
          { ...base, level, date, kind: 'habit', facts: habit({ streak: 1, unit: 'weeks', at_risk: true }) },
          { ...base, level, date, kind: 'habit', facts: habit({ missed: 4 }) },
          { ...closing(1, [habit(), habit()]), level, date },
          { ...closing(0, [habit(), habit()]), level, date },
          { ...closing(1, [habit()]), level, date },
          { ...base, level, date, kind: 'comeback', facts: { title: 'Leer', idle: 6 } },
        ];
        for (const claim of claims) expect(compose(claim).body).not.toMatch(/[{}]/);
      }
    }
  });
});

it('reads the answer of the push service', () => {
  expect([201, 404, 410, 429, 503, 301, 307, 400, 403].map(outcome)).toEqual([
    'sent', 'gone', 'gone', 'retry', 'retry', 'failed', 'failed', 'failed', 'failed',
  ]);
});

describe('the requests', () => {
  const own: Device = { id: 'd', endpoint: base.endpoint, p256dh: 'p', auth: 'a' };

  function fake(changes: Partial<Deps> = {}) {
    const log = { removed: [] as string[], released: [] as string[], pushed: [] as string[] };
    let keys: VapidKeys | null = null;
    let generated = 0;
    const deps: Deps = {
      userId: async (token) => (token === 'good' ? 'user' : null),
      isCronSecret: async (secret) => secret === 'secret',
      readKeys: async () => keys,
      // As the database does: the first insert stays.
      insertKeys: async (pair) => {
        keys ??= pair;
      },
      generateKeys: () => ({ publicKey: `public${++generated}`, privateKey: `private${generated}` }),
      claim: async () => [{ ...base, kind: 'habit', facts: habit() }],
      findDevice: async (user, endpoint) => (user === 'user' && endpoint === own.endpoint ? own : null),
      level: async () => 'soft',
      removeDevice: async (id) => void log.removed.push(id),
      releaseClaim: async (id) => void log.released.push(id),
      push: async (device) => {
        log.pushed.push(device.endpoint);
        return 'sent';
      },
      now: () => new Date('2027-03-10T12:00:00Z'),
      ...changes,
    };
    return { deps, log };
  }

  const call = async (deps: Deps, body: unknown, headers: Record<string, string> = {}) => {
    const response = await handle(
      new Request('https://example.test/send-reminders', { method: 'POST', headers, body: JSON.stringify(body) }),
      deps,
    );
    const text = await response.text();
    return { status: response.status, text, body: JSON.parse(text) as unknown, headers: response.headers };
  };
  const user = { authorization: 'Bearer good' };
  const cron = { 'x-cron-secret': 'secret' };

  it('runs only with the scheduled secret', async () => {
    const { deps, log } = fake();
    for (const headers of [{}, user, { 'x-cron-secret': 'other' }] as Record<string, string>[]) {
      expect((await call(deps, { action: 'run' }, headers)).status).toBe(401);
    }
    expect(log.pushed).toEqual([]);
    expect((await call(deps, { action: 'run' }, cron)).body).toEqual({ sent: 1, gone: 0, retry: 0, failed: 0, expired: 0 });
  });

  it('lets the push service keep a reminder only until its deadline', async () => {
    const ttls: number[] = [];
    const claims: Claim[] = ['12:00:00.000', '12:00:00.900', '11:00:00.000', '12:25:00.500'].map((time) => ({
      ...base,
      expires_at: `2027-03-10T${time}Z`,
      kind: 'habit',
      facts: habit(),
    }));
    const { deps, log } = fake({
      claim: async () => claims,
      push: async (_device, _notice, _keys, ttl) => {
        ttls.push(ttl);
        return 'sent';
      },
    });
    // It is 12:00: two have expired, and one has less than a second.
    expect((await call(deps, { action: 'run' }, cron)).body).toMatchObject({ sent: 1, expired: 3 });
    expect(ttls).toEqual([1500]);
    expect(log.released).toEqual([]);
  });

  it('signs as the project', () => {
    const keys = { publicKey: 'p', privateKey: 'k' };
    expect(pushOptions('https://project.example', keys, 90)).toEqual({
      vapidDetails: { subject: 'https://project.example', ...keys },
      TTL: 90,
      urgency: 'high',
    });
  });

  it('asks for a session for the public key and the test', async () => {
    const { deps } = fake();
    for (const action of ['public_key', 'test']) {
      expect((await call(deps, { action, endpoint: own.endpoint }, cron)).status).toBe(401);
      expect((await call(deps, { action }, { authorization: 'Bearer bad' })).status).toBe(401);
    }
    expect((await call(deps, { action: 'other' }, user)).status).toBe(400);
  });

  it('ends with one key pair when two first runs meet, and never returns the private one', async () => {
    const { deps } = fake();
    const replies = await Promise.all([1, 2].map(() => call(deps, { action: 'public_key' }, user)));
    expect(replies.map((r) => r.body)).toEqual([{ publicKey: 'public1' }, { publicKey: 'public1' }]);
    for (const reply of replies) expect(reply.text).not.toContain('private');
  });

  it('sends a test only to a device of the caller', async () => {
    const { deps, log } = fake();
    expect((await call(deps, { action: 'test', endpoint: 'https://fcm.googleapis.com/otro' }, user)).status).toBe(404);
    expect((await call(deps, { action: 'test', endpoint: 'https://example.com/x' }, user)).status).toBe(404);
    expect(log.pushed).toEqual([]);
    expect((await call(deps, { action: 'test', endpoint: own.endpoint }, user)).body).toEqual({ ok: true });
    expect(log.pushed).toEqual([own.endpoint]);
  });

  it('names them in a test notification too', async () => {
    const notices: unknown[] = [];
    const { deps } = fake({
      push: async (_device, notice) => {
        notices.push(notice);
        return 'sent';
      },
    });
    await call(deps, { action: 'test', endpoint: own.endpoint }, user);
    expect(notices).toEqual([expect.objectContaining({ device: 'd', expires_at: '2027-03-10T12:10:00.000Z' })]);
  });

  it('logs the kind of failure and its code, never the message', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { deps } = fake({
      claim: async () => {
        throw Object.assign(new Error(`duplicate key ${base.endpoint}`), { name: 'DatabaseError', code: '23505' });
      },
    });
    expect((await call(deps, { action: 'run' }, cron)).status).toBe(500);
    const odd = fake({
      claim: async () => {
        throw Object.assign(new Error('secret'), { code: 'secret text with spaces' });
      },
    });
    await call(odd.deps, { action: 'run' }, cron);
    expect(logged.mock.calls).toEqual([
      ['send-reminders:', 'DatabaseError', '23505'],
      ['send-reminders:', 'Error', ''],
    ]);
    logged.mockRestore();
  });

  it('removes a device the push service no longer knows', async () => {
    const { deps, log } = fake({ push: async () => 'gone' });
    expect((await call(deps, { action: 'run' }, cron)).body).toMatchObject({ gone: 1 });
    expect((await call(deps, { action: 'test', endpoint: own.endpoint }, user)).status).toBe(410);
    expect(log.removed).toEqual(['d', 'd']);
    expect(log.released).toEqual([]);
  });

  it('gives a claim back only when the service says it did not take it', async () => {
    const refused = fake({ push: async () => 'retry' });
    await call(refused.deps, { action: 'run' }, cron);
    expect(refused.log.released).toEqual(['l']);
    const broken = fake({
      push: async () => {
        throw new Error('timeout');
      },
    });
    expect((await call(broken.deps, { action: 'run' }, cron)).body).toMatchObject({ failed: 1 });
    expect(broken.log.released).toEqual([]);
    expect(broken.log.removed).toEqual([]);
  });

  it('never posts to an address outside the push services', async () => {
    const claim: Claim = { ...base, endpoint: 'https://example.com/x', kind: 'habit', facts: habit() };
    const { deps, log } = fake({ claim: async () => [claim] });
    expect((await call(deps, { action: 'run' }, cron)).body).toMatchObject({ failed: 1 });
    expect(log.pushed).toEqual([]);
  });

  it('answers the browser only for the app and localhost', async () => {
    const { deps } = fake();
    const preflight = async (origin: string) =>
      (
        await handle(new Request('https://example.test/', { method: 'OPTIONS', headers: { origin } }), deps)
      ).headers.get('access-control-allow-origin');
    for (const origin of ['https://gabmejia24.github.io', 'http://localhost:5173', 'http://127.0.0.1:4173']) {
      expect(await preflight(origin)).toBe(origin);
    }
    for (const origin of ['https://example.com', 'https://gabmejia24.github.io.example.com', 'null']) {
      expect(await preflight(origin)).toBeNull();
    }
  });
});
