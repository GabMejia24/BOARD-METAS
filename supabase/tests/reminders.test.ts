// Stage 4B: devices, reminder settings and what claim_reminders picks.
import { beforeEach, describe, expect, it } from 'vitest';
import type { Claim } from '../functions/send-reminders/logic.ts';
import { isPushEndpoint } from '../functions/send-reminders/logic.ts';
import { device, fails, insert, run, seedAccounts, useDb, USER_A, USER_B } from './helpers';

const a = { user: USER_A };
const b = { user: USER_B };

const context = useDb(seedAccounts);
const year = () => context().data.a;

/** A time of the plan's zone, which has no daylight saving. */
const at = (date: string, time: string) => `${date}T${time}:00-04:00`;

async function setNow(now: string): Promise<void> {
  await context().db.exec(
    `create or replace function public.app_now() returns timestamptz
     language sql stable set search_path = '' as $$ select '${now}'::timestamptz $$`,
  );
}

async function query<R = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<R[]> {
  return (await context().db.query<R>(sql, params)).rows;
}
const direct = (sql: string, params: unknown[] = [], actor = a) => run(context().db, actor, sql, params);

/** What the function would get at that moment, for account A (B has a plan of its own). */
async function claim(date: string, time: string): Promise<Claim[]> {
  const now = at(date, time);
  await setNow(now);
  const { rows } = await run<{ v: Claim[] }>(context().db, 'service_role', 'select public.claim_reminders($1) as v', [now]);
  const own = new Set((await query<{ id: string }>('select id from public.push_devices where user_id = $1', [USER_A])).map((r) => r.id));
  return rows[0]!.v.filter((row) => own.has(row.device_id));
}
const kinds = (claims: Claim[]) => claims.map((row) => row.kind).sort();

const mark = (action: string, date: string) =>
  insert(context().db, 'habit_logs', {
    user_id: USER_A,
    plan_id: year().plan,
    action_id: action,
    log_date: date,
    marked_at: at(date, '12:00'),
  });

async function addHabit(
  title: string,
  position: number,
  frequency: { days: number[] } | { times: number },
  time: string | null = null,
): Promise<string> {
  const own = { user_id: USER_A, plan_id: year().plan };
  const id = await insert(context().db, 'actions', {
    ...own,
    area_id: year().area,
    position,
    kind: 'habit',
    title,
    icon: 'x',
    starts_on: '2027-01-01',
    reminder_time: time,
  });
  await insert(context().db, 'habit_schedules', {
    ...own,
    action_id: id,
    mode: 'days' in frequency ? 'days' : 'times',
    weekdays: 'days' in frequency ? `{${frequency.days.join(',')}}` : null,
    times: 'times' in frequency ? frequency.times : null,
    effective_from: '2027-01-01',
  });
  return id;
}
const everyDay = { days: [1, 2, 3, 4, 5, 6, 7] };
const remindAt = (action: string, time: string) =>
  direct('update public.actions set reminder_time = $2 where id = $1', [action, time]);

// Wednesday 10 March 2027. The seeded habit "Correr" (3 times a week) was marked on Tuesday.
const TODAY = '2027-03-10';
beforeEach(async () => {
  await setNow(at(TODAY, '12:00'));
  await mark(year().habit, '2027-03-09');
});

describe('claim_reminders', () => {
  it('sends a habit at its hour, once a day and device, and not an hour late', async () => {
    await remindAt(year().habit, '07:00');
    expect(await claim(TODAY, '06:59')).toEqual([]);
    const sent = await claim(TODAY, '07:03');
    expect(sent).toMatchObject([
      {
        kind: 'habit',
        ref: year().habit,
        date: TODAY,
        level: 'hard',
        endpoint: device(USER_A).endpoint,
        p256dh: device(USER_A).p256dh,
        auth: device(USER_A).auth,
        facts: { title: 'Correr', at_risk: false },
      },
    ]);
    expect(await claim(TODAY, '07:08')).toEqual([]);

    // A device added within the hour still gets it; the first one does not twice.
    await run(context().db, a, 'select public.register_device($1, $2, $3)', Object.values(device('otro')));
    expect((await claim(TODAY, '07:13')).map((row) => row.endpoint)).toEqual([device('otro').endpoint]);
    // The next day it goes again.
    await mark(year().habit, TODAY);
    expect(kinds(await claim('2027-03-11', '07:00'))).toEqual(['habit', 'habit']);
  });

  it('omits what is more than an hour late, also across midnight', async () => {
    await remindAt(year().habit, '07:00');
    expect(await claim(TODAY, '08:01')).toEqual([]);
    await remindAt(year().habit, '23:30');
    expect(await claim('2027-03-11', '00:05')).toEqual([]);
  });

  const expiry = (claims: Claim[]) => claims.map((row) => new Date(row.expires_at).toISOString());

  it('expires an hour after its time, and never after midnight', async () => {
    await remindAt(year().habit, '07:00');
    expect(await claim(TODAY, '08:00')).toEqual([]);
    expect(expiry(await claim(TODAY, '07:59'))).toEqual(['2027-03-10T12:00:00.000Z']);
    await mark(year().habit, TODAY);
    await addHabit('Leer', 3, everyDay, '23:30');
    expect(expiry(await claim(TODAY, '23:35'))).toEqual(['2027-03-11T04:00:00.000Z']);
  });

  /** A habit of 3 times a week with the last three weeks met. */
  async function weekly(): Promise<string> {
    const habit = await addHabit('Leer', 3, { times: 3 }, '07:00');
    for (const day of ['02-15', '02-16', '02-17', '02-22', '02-23', '02-24', '03-01', '03-02', '03-03']) {
      await mark(habit, `2027-${day}`);
    }
    return habit;
  }
  const ofHabit = async (habit: string, date: string) =>
    (await claim(date, '07:00')).filter((row) => row.ref === habit).map((row) => row.facts);

  it.each([
    ['there are spare days', [], '2027-03-10', false],
    ['only today can keep it', ['03-13'], '2027-03-14', true],
    ['yesterday is blank and would do instead', [], '2027-03-13', false],
    ['it needs yesterday too', [], '2027-03-14', false],
    ['one is left, and yesterday would do as well', ['03-08'], '2027-03-14', false],
  ] as const)('says a weekly streak is at risk only when it is: %s', async (_, days, date, atRisk) => {
    const habit = await weekly();
    for (const day of days) await mark(habit, `2027-${day}`);
    expect(await ofHabit(habit, date)).toMatchObject([{ unit: 'weeks', at_risk: atRisk }]);
  });

  it('does not call a weekly streak at risk once it cannot be kept', async () => {
    const habit = await weekly();
    // Sunday with nothing marked all week: two are needed and there is one day.
    await mark(habit, '2027-03-07');
    const [facts] = await ofHabit(habit, '2027-03-14');
    expect(facts).toMatchObject({ unit: 'weeks', at_risk: false });
    expect((facts as { streak: number }).streak).toBeGreaterThanOrEqual(2);
  });

  it('says nothing of a daily streak while yesterday is blank', async () => {
    const habit = await addHabit('Leer', 3, everyDay, '07:00');
    for (const date of ['2027-03-05', '2027-03-06', '2027-03-07']) await mark(habit, date);
    // Monday is a definitive miss; Tuesday can still be marked.
    const [facts] = await ofHabit(habit, TODAY);
    expect(facts).toMatchObject({ at_risk: false });
    expect((facts as { streak: number }).streak).toBeGreaterThanOrEqual(2);
  });

  it.each([
    ['fixed days', { days: [1] }],
    ['once a week', { times: 1 }],
  ])('never calls back someone who does everything on Mondays (%s)', async (_, frequency) => {
    await query('delete from public.habit_logs');
    await query('update public.actions set archived_at = now() where id = $1', [year().habit]);
    await query("update public.year_plans set activated_at = $2 where id = $1", [year().plan, at('2027-02-01', '08:00')]);
    const habit = await addHabit('Lunes', 3, frequency, '07:00');
    for (const day of ['02-01', '02-08', '02-15', '02-22', '03-01', '03-08']) await mark(habit, `2027-${day}`);
    // Seven days without a mark, and nothing owed.
    expect(kinds(await claim('2027-03-15', '07:00'))).toEqual(['habit']);
    // Monday the 15th stays blank: once its week is over, it is owed.
    expect(kinds(await claim('2027-03-29', '07:00'))).toEqual(['comeback']);
  });

  it('closes the night with one message for each mandala, with what is left', async () => {
    await addHabit('Leer', 3, everyDay);
    const done = await addHabit('Estirar', 4, everyDay);
    await mark(done, TODAY);
    const sent = await claim(TODAY, '21:00');
    expect(sent).toMatchObject([
      {
        kind: 'closing',
        // Correr, 3 times a week with days to spare, was not promised for tonight.
        facts: { mandala: 'Meta 2027', done: 1, total: 2, pending: [{ title: 'Leer' }] },
      },
    ]);
    expect(await claim(TODAY, '21:05')).toEqual([]);
  });

  it('uses the level of the account', async () => {
    await direct(
      `insert into public.reminder_settings (level) values ('merciless')
       on conflict (user_id) do update set level = excluded.level`,
    );
    // Saturday: Correr has no day to spare.
    expect(await claim('2027-03-13', '21:00')).toMatchObject([{ level: 'merciless' }]);
  });

  it.each([
    ['marked today', () => mark(year().habit, TODAY)],
    [
      'paused',
      () =>
        insert(context().db, 'habit_pauses', {
          user_id: USER_A,
          plan_id: year().plan,
          action_id: year().habit,
          starts_on: TODAY,
          ends_on: TODAY,
        }),
    ],
    ['archived', () => direct('select public.archive_action($1)', [year().habit])],
    ['done for the week', async () => {
      await mark(year().habit, '2027-03-08');
      await direct('select public.mark_habit($1, $2)', [year().habit, TODAY]);
      await query('delete from public.habit_logs where action_id = $1 and log_date = $2', [year().habit, TODAY]);
      await query(
        `insert into public.habit_logs (user_id, plan_id, action_id, log_date, marked_at)
         values ($1, $2, $3, '2027-03-11', now())`,
        [USER_A, year().plan, year().habit],
      );
    }],
    ['in a mandala turned off', () => direct('update public.mandalas set reminders_on = false')],
    ['in a closed year', () => query("update public.year_plans set status = 'closed', closed_at = now() where id = $1", [year().plan])],
    ['not active yet', () => query("update public.year_plans set status = 'preparation' where id = $1", [year().plan])],
    ['not started yet', () => query("update public.year_plans set starts_on = '2027-03-11' where id = $1", [year().plan])],
  ])('sends nothing for a habit that is %s', async (_, change) => {
    await remindAt(year().habit, '07:00');
    await change();
    expect(await claim(TODAY, '07:00')).toEqual([]);
    expect(await claim(TODAY, '21:00')).toEqual([]);
  });

  it('leaves a fixed-day habit alone on the other days', async () => {
    await mark(year().habit, TODAY);
    await addHabit('Gimnasio', 3, { days: [1] }, '07:00');
    expect(await claim(TODAY, '07:00')).toEqual([]);
    expect(await claim(TODAY, '21:00')).toEqual([]);
    expect(kinds(await claim('2027-03-15', '07:00'))).toEqual(['habit']);
  });

  it('sends nothing before the year or after it', async () => {
    await remindAt(year().habit, '07:00');
    expect(await claim('2026-12-31', '21:00')).toEqual([]);
    expect(await claim('2028-01-01', '07:00')).toEqual([]);
  });

  it('keeps archived mandalas quiet', async () => {
    const { rows } = await run<{ v: string }>(context().db, a, "select public.create_mandala($1, 'Finanzas', 'x', 'Ahorrar') as v", [year().plan]);
    await direct('select public.move_area_to($1, $2, 1, null)', [year().area, rows[0]!.v]);
    await direct('select public.remove_mandala($1)', [rows[0]!.v]);
    expect(await claim('2027-03-13', '21:00')).toEqual([]);
  });

  it('reports the same streak as the screen, and whether today can end it', async () => {
    const habit = await addHabit('Leer', 3, everyDay, '07:00');
    // Sunday to Tuesday done, Monday of this week missed: the grace of the week is used up.
    for (const date of ['2027-03-06', '2027-03-07', '2027-03-09']) await mark(habit, date);
    const sent = await claim(TODAY, '07:00');
    const screen = await run<{ v: { habits: { action_id: string; streak: { count: number; unit: string } }[] } }>(
      context().db,
      a,
      'select public.plan_progress($1) as v',
      [year().plan],
    );
    const streak = screen.rows[0]!.v.habits.find((h) => h.action_id === habit)!.streak;
    expect(streak.count).toBeGreaterThanOrEqual(2);
    expect(sent).toMatchObject([{ facts: { streak: streak.count, unit: 'days', at_risk: true } }]);
  });

  it('does not call a streak at risk while a miss is still forgiven', async () => {
    const habit = await addHabit('Leer', 3, everyDay, '07:00');
    for (const date of ['2027-03-07', '2027-03-08', '2027-03-09']) await mark(habit, date);
    expect(await claim(TODAY, '07:00')).toMatchObject([{ facts: { streak: 3, at_risk: false } }]);
  });

  it('counts the fixed days in a row left without a mark', async () => {
    const habit = await addHabit('Leer', 3, { days: [1, 3, 5] }, '07:00');
    await mark(habit, '2027-03-01');
    // Wednesday 3, Friday 5 and Monday 8.
    expect(await claim(TODAY, '07:00')).toMatchObject([{ facts: { missed: 3 } }]);
  });

  it('after 5 days without any mark sends a single message about one habit', async () => {
    await query('delete from public.habit_logs where log_date = $1', ['2027-03-09']);
    await mark(year().habit, '2027-03-04');
    await remindAt(year().habit, '07:00');
    await addHabit('Leer', 3, everyDay, '09:00');
    const sent = await claim(TODAY, '07:00');
    expect(sent).toMatchObject([{ kind: 'comeback', ref: year().plan, facts: { title: 'Correr', idle: 5 } }]);
    // The deadline is that of the time that triggered it.
    expect(expiry(sent)).toEqual(['2027-03-10T12:00:00.000Z']);
    expect(await claim(TODAY, '09:00')).toEqual([]);
    expect(await claim(TODAY, '21:00')).toEqual([]);
    expect(await claim('2027-03-11', '07:00')).toMatchObject([{ kind: 'comeback', facts: { idle: 6 } }]);
    // One mark and it is back to normal.
    await mark(year().habit, '2027-03-11');
    expect(kinds(await claim('2027-03-12', '09:00'))).toEqual(['habit']);
  });

  it('does not count paused days, or days before activation, as days without marking', async () => {
    await query('delete from public.habit_logs');
    await query("update public.year_plans set activated_at = $2 where id = $1", [year().plan, at('2027-03-08', '10:00')]);
    // Saturdays, when Correr has no day to spare.
    expect(kinds(await claim('2027-03-13', '21:00'))).toEqual(['closing']);
    await query('delete from public.reminder_log');
    await query("update public.year_plans set activated_at = null where id = $1", [year().plan]);
    await insert(context().db, 'habit_pauses', {
      user_id: USER_A,
      plan_id: year().plan,
      action_id: year().habit,
      starts_on: '2027-01-01',
      ends_on: '2027-03-09',
    });
    expect(kinds(await claim('2027-03-13', '21:00'))).toEqual(['closing']);
  });

  it('speaks for each account with its own plan, and leaves the caller as it was', async () => {
    await setNow(at(TODAY, '21:00'));
    await mark(context().data.a.habit, TODAY);
    const { db } = context();
    const { rows } = await run<{ v: Claim[] }>(db, 'service_role', 'select public.claim_reminders($1) as v', [at(TODAY, '21:00')]);
    // B has marked nothing since January: the single comeback message.
    expect(rows[0]!.v).toMatchObject([{ kind: 'comeback', ref: context().data.b.plan }]);
    const claims = await query<{ c: string | null }>("select nullif(current_setting('request.jwt.claims', true), '') as c");
    expect(claims[0]!.c ?? '').not.toContain(USER_B);
  });

  it('is for the server only', async () => {
    const { db } = context();
    const sql = 'select public.claim_reminders(now())';
    for (const actor of [a, 'anon', 'no_session'] as const) {
      await fails(db, actor, sql, [], '42501', 'permission denied for function claim_reminders');
    }
  });

  it('forgets old claims', async () => {
    await claim('2027-03-10', '21:00');
    const rows = await query('select 1 from public.reminder_log where local_date < $1', ['2027-02-01']);
    expect(rows).toEqual([]);
  });
});

// Since 0006: "of today" leaves out the habits of so many times a week that can wait.
describe('the closing of the night', () => {
  const closing = async (date: string) => (await claim(date, '21:00')).map((row) => ({ kind: row.kind, ...row.facts }));
  const of = (done: number, total: number, pending: string[]) => [
    { kind: 'closing', done, total, pending: pending.map((title) => ({ title })) },
  ];

  it.each([
    // Correr, 3 times a week, marked on Tuesday: 2 to go.
    ['5 days left', '2027-03-10'],
    ['3 days left', '2027-03-12'],
  ])('is not sent while there is a day to spare (%s)', async (_, date) => {
    expect(await closing(date)).toEqual([]);
  });

  it.each([
    ['as many days left as are missing', '2027-03-13'],
    ['fewer days left than are missing', '2027-03-14'],
  ])('counts a weekly habit with %s', async (_, date) => {
    expect(await closing(date)).toMatchObject(of(0, 1, ['Correr']));
  });

  it('counts a weekly habit marked today, spare days or not', async () => {
    await mark(year().habit, TODAY);
    await addHabit('Leer', 3, everyDay);
    expect(await closing(TODAY)).toMatchObject(of(1, 2, ['Leer']));
  });

  it('counts the fixed days of today, and only the weekly that cannot wait', async () => {
    await addHabit('Miércoles', 3, { days: [3] });
    await addHabit('Lunes', 4, { days: [1] });
    await addHabit('Holgado', 5, { times: 2 });
    // Every day left is needed: 5 times with 5 days left.
    await addHabit('Justo', 6, { times: 5 });
    expect(await closing(TODAY)).toMatchObject(of(0, 2, ['Miércoles', 'Justo']));
  });

  it('is not sent when the week is already met', async () => {
    for (const day of ['03-08', '03-11']) await mark(year().habit, `2027-${day}`);
    expect(await closing('2027-03-14')).toEqual([]);
  });

  it('still calls back after 5 days, on a night with no closing', async () => {
    await query('delete from public.habit_logs where log_date = $1', ['2027-03-09']);
    await mark(year().habit, '2027-03-04');
    const sent = await claim(TODAY, '21:00');
    expect(sent).toMatchObject([{ kind: 'comeback', ref: year().plan, facts: { title: 'Correr', idle: 5 } }]);
    expect(sent).toHaveLength(1);
  });
});

describe('devices', () => {
  const register = async (input: ReturnType<typeof device>, actor = a) =>
    (await run<{ v: string }>(context().db, actor, 'select public.register_device($1, $2, $3) as v', Object.values(input)))
      .rows[0]!.v;
  const rejects = (input: ReturnType<typeof device>, error: string, actor: typeof a | 'no_session' = a) =>
    fails(context().db, actor, 'select public.register_device($1, $2, $3)', Object.values(input), 'P0001', error);
  const owners = (endpoint: string) =>
    query<{ user_id: string }>('select user_id from public.push_devices where endpoint = $1', [endpoint]);

  it('registers again without a second row', async () => {
    const id = await register(device('x'));
    expect(await register({ ...device('x'), auth: 'c'.repeat(22) })).toBe(id);
    expect(await owners(device('x').endpoint)).toEqual([{ user_id: USER_A }]);
  });

  it('moves to the account the browser signed in with, without the old claims', async () => {
    const old = await register(device(USER_A));
    expect(await register(device(USER_A), b)).not.toBe(old);
    expect(await owners(device(USER_A).endpoint)).toEqual([{ user_id: USER_B }]);
    expect(await query('select 1 from public.reminder_log where device_id = $1', [old])).toEqual([]);
  });

  it.each(['p256dh', 'auth'] as const)('is not taken by another account with a different %s', async (key) => {
    const mine = device(USER_A);
    const before = await query('select * from public.push_devices order by endpoint');
    const claims = await query('select * from public.reminder_log order by id');
    const other = key === 'auth' ? 'c'.repeat(22) : `B${'c'.repeat(86)}`;
    await rejects({ ...mine, [key]: other }, 'invalid_device', b);
    expect(await query('select * from public.push_devices order by endpoint')).toEqual(before);
    expect(await query('select * from public.reminder_log order by id')).toEqual(claims);
  });

  it('allows 10 for each account', async () => {
    for (let i = 2; i <= 10; i += 1) await register(device(`d${i}`));
    await rejects(device('d11'), 'device_limit');
    await register(device('d5'));
    await register(device('d11'), b);
  });

  it('removes only the own one', async () => {
    const remove = (actor: typeof a) =>
      run(context().db, actor, 'select public.remove_device($1)', [device(USER_A).endpoint]);
    await remove(b);
    expect(await owners(device(USER_A).endpoint)).toHaveLength(1);
    await remove(a);
    expect(await owners(device(USER_A).endpoint)).toEqual([]);
  });

  const allowed = [
    'https://fcm.googleapis.com/fcm/send/abc:def_-',
    'https://fcm.googleapis.com/wp/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://wns2-by3p.notify.windows.com/w/?token=BQYAAAD%2b',
    'https://web.push.apple.com/QGk',
    'https://fcm.googleapis.com:443/fcm/send/abc',
  ];
  const refused = [
    'http://fcm.googleapis.com/fcm/send/abc',
    'https://example.com/fcm.googleapis.com/',
    'https://fcm.googleapis.com.example.com/abc',
    'https://evilfcm.googleapis.com/abc',
    'https://fcm.googleapis.com@example.com/abc',
    'https://example.com@fcm.googleapis.com/abc',
    'https://fcm.googleapis.com:8443/abc',
    'https://fcm.googleapis.com\\@example.com/abc',
    'https://evilpush.apple.com/abc',
    'https://notify.windows.com.example.com/abc',
    'https://127.0.0.1/abc',
    'https://[::1]/abc',
    'https://169.254.169.254/latest',
    'https://fcm.googleapis.com',
    'https://fcm.googleapis.com/a b',
    'https://fcm.googleapis.com/abc\nHost: example.com',
    `https://fcm.googleapis.com/${'a'.repeat(2048)}`,
    '',
  ];

  it('accepts only the known push services, in the database and in the function alike', async () => {
    for (const [endpoint, expected] of [
      ...allowed.map((e) => [e, true] as const),
      ...refused.map((e) => [e, false] as const),
    ]) {
      const rows = await query<{ v: boolean }>('select public.is_push_endpoint($1) as v', [endpoint]);
      expect(rows[0]!.v, endpoint).toBe(expected);
      expect(isPushEndpoint(endpoint), endpoint).toBe(expected);
    }
    for (const endpoint of refused) await rejects({ ...device('x'), endpoint }, 'invalid_device');
  });

  it('refuses keys that are not keys, and no session', async () => {
    await rejects({ ...device('x'), p256dh: 'corta' }, 'invalid_device');
    await rejects({ ...device('x'), auth: '' }, 'invalid_device');
    await rejects(device('x'), 'not_found', 'no_session');
    await fails(
      context().db,
      'anon',
      'select public.register_device($1, $2, $3)',
      Object.values(device('x')),
      '42501',
      'permission denied for function register_device',
    );
  });

  it('goes away with the account, with its claims', async () => {
    const { db } = context();
    await run(db, 'auth_admin', 'delete from auth.users where id = $1', [USER_A]);
    for (const table of ['push_devices', 'reminder_log', 'reminder_settings']) {
      expect(await query(`select 1 from public.${table} where user_id = $1`, [USER_A]), table).toEqual([]);
    }
  });
});

describe('the reminder columns', () => {
  it('start on at 21:00, and the owner changes them', async () => {
    const rows = await query('select reminders_on, reminder_time from public.mandalas where plan_id = $1', [year().plan]);
    expect(rows).toEqual([{ reminders_on: true, reminder_time: '21:00:00' }]);
    const changed = await direct("update public.mandalas set reminders_on = false, reminder_time = '22:15'");
    expect(changed.affected).toBe(1);
    expect((await remindAt(year().habit, '05:00')).affected).toBe(1);
    expect((await direct('update public.actions set reminder_time = null where id = $1', [year().habit])).affected).toBe(1);
  });

  it.each([
    ["update public.mandalas set reminder_time = '11:59'", 'mandalas_reminder_time_range'],
    ["update public.mandalas set reminder_time = '23:31'", 'mandalas_reminder_time_range'],
    ["update public.actions set reminder_time = '04:59' where kind = 'habit'", 'actions_reminder_time_range'],
    ["update public.actions set reminder_time = '23:31' where kind = 'habit'", 'actions_reminder_time_range'],
    ["update public.actions set reminder_time = '08:00' where kind = 'objective'", 'actions_reminder_time_habit'],
  ])('refuses %s', async (sql, constraint) => {
    await fails(context().db, a, sql, [], '23514', constraint);
  });

  it('refuses an unknown level', async () => {
    await fails(context().db, a, "update public.reminder_settings set level = 'cruel'", [], '23514', 'reminder_settings_level_check');
  });

  it('are set by create_habit, and the older calls still work', async () => {
    const create = async (position: number, extra: string) =>
      (
        await run<{ v: string }>(
          context().db,
          a,
          `select public.create_habit(p_area => $1, p_position => $2, p_title => 'Leer', p_icon => 'x',
             p_mode => 'times', p_weekdays => null, p_times => 2${extra}) as v`,
          [year().area, position],
        )
      ).rows[0]!.v;
    const ids = [
      await create(3, ''),
      await create(4, ', p_minutes => 20'),
      await create(5, ", p_minutes => null, p_reminder_time => '06:30'"),
    ];
    const rows = await query('select minutes, reminder_time from public.actions where id = any ($1) order by position', [
      `{${ids.join(',')}}`,
    ]);
    expect(rows).toEqual([
      { minutes: null, reminder_time: null },
      { minutes: 20, reminder_time: null },
      { minutes: null, reminder_time: '06:30:00' },
    ]);
  });
});
