// Stage 3. Every expected number is worked out by hand from "Definiciones".
//
// 2027: January 1 is a Friday, so the first week is Fri 1 - Sun 3 (3 days). Weeks
// then start on Mondays: Jan 4, 11, 18, 25 ... March 8, 15 ... The last one is
// Mon December 27 - Fri 31 (5 days).
import { beforeEach, describe, expect, it } from 'vitest';
import { fails, insert, run, useDb, USER_A, USER_B } from './helpers';

const a = { user: USER_A };
const b = { user: USER_B };
const ZONE = 'America/Santo_Domingo';

const context = useDb(async (db) => {
  await db.query('insert into auth.users (id) values ($1), ($2)', [USER_A, USER_B]);
  const plan = await insert(db, 'year_plans', {
    user_id: USER_A,
    year: 2027,
    status: 'active',
    central_goal: 'Meta',
    timezone: ZONE,
    starts_on: '2027-01-01',
    activated_at: '2026-12-20T12:00:00-04:00',
  });
  const area = await insert(db, 'areas', { user_id: USER_A, plan_id: plan, position: 1, name: 'Salud', icon: 'heart' });
  return { plan, area };
});

const data = () => context().data;
const db = () => context().db;

async function setNow(at: string): Promise<void> {
  await db().exec(
    `create or replace function public.app_now() returns timestamptz
     language sql stable set search_path = '' as $$ select '${at}'::timestamptz $$`,
  );
}
/** Noon in the plan's zone. */
const today = (date: string) => setNow(`${date}T12:00:00-04:00`);

beforeEach(() => today('2027-03-10')); // A Wednesday.

const placeholders = (params: unknown[]) => params.map((_, i) => `$${i + 1}`).join(', ');

async function call<T = unknown>(fn: string, params: unknown[], actor = a): Promise<T> {
  const { rows } = await run<{ v: T }>(db(), actor, `select to_jsonb(public.${fn}(${placeholders(params)})) as v`, params);
  return rows[0]!.v;
}
async function perform(fn: string, params: unknown[]): Promise<void> {
  await run(db(), a, `select public.${fn}(${placeholders(params)})`, params);
}
async function rejects(fn: string, params: unknown[], error: string, actor = a): Promise<void> {
  await fails(db(), actor, `select public.${fn}(${placeholders(params)})`, params, 'P0001', error);
}
async function query<R = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<R[]> {
  return (await db().query<R>(sql, params)).rows;
}

interface Day {
  date: string;
  available: boolean;
  due: boolean;
  marked: boolean;
  week: { done: number; expected: number; days_left: number };
}
interface Habit {
  action_id: string;
  archived: boolean;
  has_history: boolean;
  days: Day[];
  streak: { count: number; unit: 'days' | 'weeks' };
  done_to_date: number;
  expected_to_date: number;
  progress: number;
  sealed: boolean;
  months: ('lit' | 'open' | 'none')[];
  pause: { starts_on: string; ends_on: string } | null;
}
interface Progress {
  today: string;
  open_dates: string[];
  points: { balance: number; earned: number; spent: number };
  habits: Habit[];
  objectives: { action_id: string; archived: boolean; has_history: boolean; progress: number; points: number | null }[];
  areas: { area_id: string; progress: number | null; complete: boolean }[];
  center: number | null;
}
interface HistoryWeek {
  week_start: string;
  total: number;
  items: Record<string, unknown>[];
}

const progress = () => call<Progress>('plan_progress', [data().plan]);
const history = () => call<HistoryWeek[]>('points_history', [data().plan]);
const balance = async () => (await progress()).points.balance;
async function habitOf(id: string): Promise<Habit> {
  const found = (await progress()).habits.find((h) => h.action_id === id);
  if (!found) throw new Error('habit missing');
  return found;
}

let square = 0;
beforeEach(() => {
  square = 0;
});

type Frequency = { days: number[] } | { times: number };
const own = () => ({ user_id: USER_A, plan_id: data().plan });

async function action(row: Record<string, unknown>): Promise<string> {
  square += 1;
  return insert(db(), 'actions', {
    ...own(),
    area_id: data().area,
    position: square,
    title: `Acción ${square}`,
    icon: 'run',
    starts_on: '2027-01-01',
    ...row,
  });
}
async function schedule(id: string, frequency: Frequency, from = '2027-01-01'): Promise<void> {
  await insert(db(), 'habit_schedules', {
    ...own(),
    action_id: id,
    mode: 'days' in frequency ? 'days' : 'times',
    weekdays: 'days' in frequency ? `{${frequency.days.join(',')}}` : null,
    times: 'times' in frequency ? frequency.times : null,
    effective_from: from,
  });
}
async function habit(frequency: Frequency, startsOn = '2027-01-01'): Promise<string> {
  const id = await action({ kind: 'habit', starts_on: startsOn });
  await schedule(id, frequency, startsOn);
  return id;
}
const objective = (size = 'small') => action({ kind: 'objective', due_on: '2027-06-30', size });

/** Past marks, written by the owner of the table. Dates as MM-DD of 2027. */
async function marks(id: string, ...dates: string[]): Promise<void> {
  for (const date of dates) {
    await insert(db(), 'habit_logs', {
      ...own(),
      action_id: id,
      log_date: `2027-${date}`,
      marked_at: `2027-${date}T12:00:00-04:00`,
    });
  }
}
async function redeem(cost: number, at = '2027-03-10T12:00:00-04:00'): Promise<void> {
  const reward = await insert(db(), 'rewards', { ...own(), name: 'Cine', icon: 'film', cost });
  await insert(db(), 'redemptions', {
    ...own(),
    reward_id: reward,
    reward_name: 'Cine',
    cost,
    redeemed_at: at,
  });
}

describe.each([
  ['mark_habit', (id: string) => [id, '2027-03-10'], 'habit'],
  ['unmark_habit', (id: string) => [id, '2027-03-10'], 'habit'],
  ['pause_habit', (id: string) => [id, null], 'habit'],
  ['resume_habit', (id: string) => [id], 'habit'],
  ['complete_objective', (id: string) => [id, 50], 'objective'],
  ['reopen_objective', (id: string) => [id], 'objective'],
] as const)('%s', (fn, args, kind) => {
  const make = () => (kind === 'habit' ? habit({ times: 3 }) : objective());
  const other = () => (kind === 'habit' ? objective() : habit({ times: 3 }));

  it('does not work for another account or without a session', async () => {
    const params = args(await make());
    await rejects(fn, params, 'not_found', b);
    const sql = `select public.${fn}(${placeholders(params)})`;
    await fails(db(), 'no_session', sql, params, 'P0001', 'not_found');
    await fails(db(), 'anon', sql, params, '42501', 'permission denied');
  });

  it('does not work on a closed year', async () => {
    const id = await make();
    await query("update public.year_plans set status = 'closed', closed_at = now()");
    await rejects(fn, args(id), 'plan_closed');
  });

  it('rejects the other kind of action', async () => {
    await rejects(fn, args(await other()), 'wrong_action_kind');
  });

  it('rejects an archived action', async () => {
    const id = await make();
    await query("update public.actions set archived_at = '2027-03-01T12:00:00Z' where id = $1", [id]);
    // Unmarking a day without a mark does nothing, archived or not.
    if (fn === 'unmark_habit') await marks(id, '03-10');
    await rejects(fn, args(id), 'action_archived');
  });
});

describe.each([
  ['plan_progress'],
  ['points_history'],
])('%s', (fn) => {
  it('is for the owner of the plan only, and still reads a closed year', async () => {
    await rejects(fn, [data().plan], 'not_found', b);
    const sql = `select public.${fn}($1)`;
    await fails(db(), 'no_session', sql, [data().plan], 'P0001', 'not_found');
    await fails(db(), 'anon', sql, [data().plan], '42501', 'permission denied');
    await query("update public.year_plans set status = 'closed', closed_at = now()");
    expect(await call(fn, [data().plan])).toBeTruthy();
  });
});

describe('mark_habit', () => {
  it('saves the mark with the clock of the functions, once', async () => {
    const id = await habit({ times: 3 });
    await perform('mark_habit', [id, '2027-03-10']);
    await perform('mark_habit', [id, '2027-03-10']);
    expect(await query('select log_date::text, marked_at = public.app_now() as stamped from public.habit_logs')).toEqual([
      { log_date: '2027-03-10', stamped: true },
    ]);
  });

  it('allows today and yesterday only', async () => {
    const id = await habit({ times: 3 });
    await perform('mark_habit', [id, '2027-03-09']);
    await rejects('mark_habit', [id, '2027-03-08'], 'day_not_open');
    await rejects('mark_habit', [id, '2027-03-11'], 'day_not_open');
    await rejects('mark_habit', [id, null], 'day_not_open');
  });

  it('does not mark Monday from the Sunday before', async () => {
    const id = await habit({ days: [1] });
    await today('2027-03-14');
    await rejects('mark_habit', [id, '2027-03-15'], 'day_not_open');
  });

  it('marks December 31 on January 1 and not later', async () => {
    const id = await habit({ times: 3 });
    await today('2028-01-01');
    expect((await progress()).open_dates).toEqual(['2027-12-31']);
    await rejects('mark_habit', [id, '2028-01-01'], 'day_not_open');
    await perform('mark_habit', [id, '2027-12-31']);
    await today('2028-01-02');
    expect((await progress()).open_dates).toEqual([]);
    await rejects('unmark_habit', [id, '2027-12-31'], 'day_not_open');
  });

  it('does not mark before the habit starts, or before the plan does', async () => {
    const id = await habit({ times: 3 }, '2027-03-10');
    await rejects('mark_habit', [id, '2027-03-09'], 'day_not_open');
    const early = await habit({ times: 3 });
    await today('2027-01-01');
    expect((await progress()).open_dates).toEqual(['2027-01-01']);
    await rejects('mark_habit', [early, '2026-12-31'], 'day_not_open');
    await today('2026-12-31');
    expect((await progress()).open_dates).toEqual([]);
    await rejects('mark_habit', [early, '2026-12-31'], 'day_not_open');
  });

  it('respects pauses, the days of the frequency and the archive', async () => {
    const paused = await habit({ times: 3 });
    await insert(db(), 'habit_pauses', { ...own(), action_id: paused, starts_on: '2027-03-09', ends_on: '2027-03-20' });
    await rejects('mark_habit', [paused, '2027-03-10'], 'habit_paused');
    const mondays = await habit({ days: [1] });
    await rejects('mark_habit', [mondays, '2027-03-10'], 'day_not_scheduled');

    const id = await habit({ times: 3 });
    await today('2027-03-09');
    await perform('archive_action', [id]);
    await today('2027-03-10');
    await perform('restore_action', [id, data().area, 8]);
    await rejects('mark_habit', [id, '2027-03-09'], 'day_not_open');
    await perform('mark_habit', [id, '2027-03-10']);
  });

  it('needs an active plan', async () => {
    const id = await habit({ times: 3 });
    await query("update public.year_plans set status = 'preparation'");
    await rejects('mark_habit', [id, '2027-03-10'], 'plan_not_active');
    await rejects('unmark_habit', [id, '2027-03-10'], 'plan_not_active');
    await rejects('pause_habit', [id, null], 'plan_not_active');
    expect((await progress()).open_dates).toEqual([]);
  });
});

describe('the initial load', () => {
  const activatedOn = (date: string, startsOn: string) =>
    query('update public.year_plans set starts_on = $1, activated_at = $2', [startsOn, `${date}T12:00:00-04:00`]);
  const january = (from: number, to: number) =>
    Array.from({ length: from - to + 1 }, (_, i) => `2027-01-${String(from - i).padStart(2, '0')}`);

  it('opens the days since day one on the day of activation and the next', async () => {
    const id = await habit({ times: 3 });
    await activatedOn('2027-01-10', '2027-01-01');
    await today('2027-01-10');
    expect((await progress()).open_dates).toEqual(january(10, 1));
    await perform('mark_habit', [id, '2027-01-02']);
    await today('2027-01-11');
    expect((await progress()).open_dates).toEqual(january(11, 1));
    await perform('unmark_habit', [id, '2027-01-02']);
    await perform('mark_habit', [id, '2027-01-03']);
    await today('2027-01-12');
    expect((await progress()).open_dates).toEqual(january(12, 11));
    await rejects('unmark_habit', [id, '2027-01-03'], 'day_not_open');
  });

  it('follows activate_year on January 10 counting from day one', async () => {
    const id = await habit({ times: 3 });
    await insert(db(), 'rewards', { ...own(), name: 'Cine', icon: 'film', cost: 300 });
    await query("update public.year_plans set status = 'preparation', starts_on = null, activated_at = null");
    await today('2027-01-10');
    expect(await call('activate_year', [data().plan, ZONE, true])).toBe('2027-01-01');
    expect((await progress()).open_dates).toEqual(january(10, 1));
    await perform('mark_habit', [id, '2027-01-01']);
  });

  it('does not exist when the plan was not counted from day one', async () => {
    await habit({ times: 3 });
    await activatedOn('2027-01-10', '2027-01-10');
    await today('2027-01-10');
    expect((await progress()).open_dates).toEqual(['2027-01-10']);
  });
});

it('takes today from the zone of the plan, around midnight', async () => {
  const id = await habit({ times: 3 });
  await setNow('2027-03-11T03:30:00Z'); // 23:30 on the 10th.
  expect(await progress()).toMatchObject({ today: '2027-03-10', open_dates: ['2027-03-10', '2027-03-09'] });
  await rejects('mark_habit', [id, '2027-03-11'], 'day_not_open');
  await setNow('2027-03-11T04:30:00Z'); // 00:30 on the 11th.
  expect(await progress()).toMatchObject({ today: '2027-03-11', open_dates: ['2027-03-11', '2027-03-10'] });
  await rejects('mark_habit', [id, '2027-03-09'], 'day_not_open');
  await perform('mark_habit', [id, '2027-03-11']);
});

describe('points and short weeks', () => {
  it('gives points per mark but no bonus nor streak in the week of January 1', async () => {
    // 3 times a week over 3 days: round(9 / 7) = 1 expected.
    const times = await habit({ times: 3 });
    await marks(times, '01-01', '01-02', '01-03');
    const days = await habit({ days: [5, 6, 7] });
    await marks(days, '01-01', '01-02', '01-03');
    await today('2027-01-04');
    expect(await balance()).toBe(10 + 30);
    expect((await habitOf(times)).streak).toEqual({ count: 0, unit: 'weeks' });
    expect((await habitOf(days)).streak).toEqual({ count: 0, unit: 'days' });
  });

  it('gives the bonus in the week of December 27, which has 5 days', async () => {
    const days = await habit({ days: [1, 2, 3, 4, 5] }, '2027-12-27');
    await marks(days, '12-27', '12-28', '12-29', '12-30', '12-31');
    // round(15 / 7) = 2 expected: the third mark does not count.
    const times = await habit({ times: 3 }, '2027-12-27');
    await marks(times, '12-27', '12-28', '12-29');
    await today('2028-01-01');
    expect(await balance()).toBe(50 + 20 + 20 + 20);
    expect((await habitOf(days)).streak.count).toBe(5);
    expect((await habitOf(times)).streak.count).toBe(1);
  });

  it('counts the first N marks, and moves the bonus as marks come and go', async () => {
    const id = await habit({ times: 3 });
    await marks(id, '03-08', '03-09');
    expect(await balance()).toBe(20);
    await today('2027-03-11');
    await perform('mark_habit', [id, '2027-03-10']);
    expect(await balance()).toBe(50);
    await perform('mark_habit', [id, '2027-03-11']); // One more than asked.
    expect(await balance()).toBe(50);
    expect((await habitOf(id)).days[0]?.week).toEqual({ done: 3, expected: 3, days_left: 3 });
    await perform('unmark_habit', [id, '2027-03-10']); // One in the middle: the 11th takes its place.
    expect(await balance()).toBe(50);
    await perform('unmark_habit', [id, '2027-03-11']);
    expect(await balance()).toBe(20);
  });

  it('reports each open day of the week', async () => {
    const id = await habit({ days: [1, 3, 5] });
    await marks(id, '03-08');
    expect((await habitOf(id)).days).toEqual([
      // Left from Wednesday: 10, 11, 12, 13, 14. From Tuesday, the 9th too.
      { date: '2027-03-10', available: true, due: true, marked: false, week: { done: 1, expected: 3, days_left: 5 } },
      { date: '2027-03-09', available: true, due: false, marked: false, week: { done: 1, expected: 3, days_left: 6 } },
    ]);
    const late = await habit({ times: 2 }, '2027-03-10');
    expect((await habitOf(late)).days.map((d) => [d.available, d.due])).toEqual([
      [true, false],
      [false, false],
    ]);
  });
});

describe('pauses', () => {
  it('starts today, or tomorrow when today is marked, and ends on December 31 by default', async () => {
    const id = await habit({ times: 3 });
    expect(await call('pause_habit', [id, null])).toBe('2027-03-10');
    expect((await habitOf(id)).pause).toEqual({ starts_on: '2027-03-10', ends_on: '2027-12-31' });
    await rejects('pause_habit', [id, null], 'already_paused');
    const marked = await habit({ times: 3 });
    await marks(marked, '03-10');
    await rejects('pause_habit', [marked, '2027-03-10'], 'invalid_pause_end');
    await rejects('pause_habit', [marked, '2028-01-01'], 'invalid_pause_end');
    expect(await call('pause_habit', [marked, '2027-03-11'])).toBe('2027-03-11');
    await today('2027-03-12'); // A past pause does not block a new one.
    expect(await call('pause_habit', [marked, '2027-03-20'])).toBe('2027-03-12');
  });

  it('cannot start after December 31', async () => {
    const id = await habit({ times: 3 });
    await marks(id, '12-31');
    await today('2027-12-31');
    await rejects('pause_habit', [id, null], 'invalid_pause_end');
  });

  it('is deleted by resuming the same day, and cut at yesterday later', async () => {
    const id = await habit({ times: 3 });
    await rejects('resume_habit', [id], 'not_paused');
    await perform('pause_habit', [id, null]);
    await perform('resume_habit', [id]);
    expect(await query('select 1 from public.habit_pauses')).toEqual([]);
    await perform('pause_habit', [id, null]);
    await today('2027-03-15');
    await perform('resume_habit', [id]);
    expect(await query('select starts_on::text, ends_on::text from public.habit_pauses')).toEqual([
      { starts_on: '2027-03-10', ends_on: '2027-03-14' },
    ]);
    expect((await habitOf(id)).pause).toBeNull();
  });

  it('keeps the bonus and the marks of a week already complete', async () => {
    const id = await habit({ times: 3 });
    await marks(id, '03-08', '03-09', '03-10');
    expect(await balance()).toBe(50);
    expect(await call('pause_habit', [id, null])).toBe('2027-03-11');
    expect(await balance()).toBe(50);
    expect((await habitOf(id)).days[0]?.week).toEqual({ done: 3, expected: 3, days_left: 0 });
    expect((await habitOf(id)).streak.count).toBe(1);
    await today('2027-03-25');
    expect(await balance()).toBe(50);
  });

  // Confirmed reading: complete with 4 or more days available, then paused until
  // 3 or fewer, is not turned into a neutral short week.
  it('keeps the bonus and the streak step of a week complete before the pause', async () => {
    const id = await habit({ times: 3 });
    await marks(id, '03-01', '03-02', '03-03');
    await insert(db(), 'habit_pauses', { ...own(), action_id: id, starts_on: '2027-03-08', ends_on: '2027-03-09' });
    // 5 days available: round(15 / 7) = 2 expected.
    await marks(id, '03-10', '03-11');
    await today('2027-03-11');
    expect(await balance()).toBe(50 + 40);
    // Friday to Sunday off leaves 2 days in that week.
    expect(await call('pause_habit', [id, '2027-03-14'])).toBe('2027-03-12');
    expect(await balance()).toBe(50 + 40);
    expect((await habitOf(id)).streak.count).toBe(2);
    await today('2027-03-16');
    expect(await balance()).toBe(50 + 40);
    expect((await habitOf(id)).streak.count).toBe(2);
  });

  it('does not take back the points of marks made before it', async () => {
    const id = await habit({ times: 3 });
    await marks(id, '03-08', '03-09');
    await today('2027-03-09');
    await perform('pause_habit', [id, null]);
    // 2 days left would ask for 1, but both marks had counted. No bonus: 2 of 3.
    expect(await balance()).toBe(20);
  });

  it('lowers what is asked when it comes before the marks', async () => {
    const id = await habit({ times: 3 });
    await insert(db(), 'habit_pauses', { ...own(), action_id: id, starts_on: '2027-03-08', ends_on: '2027-03-09' });
    // 5 days: round(15 / 7) = 2. The third mark is extra.
    await marks(id, '03-10', '03-11', '03-12');
    await today('2027-03-12');
    expect(await balance()).toBe(20 + 20);
  });
});

describe('streaks of fixed days', () => {
  it('breaks on a miss when the week asked for 2', async () => {
    const id = await habit({ days: [1, 3] });
    await marks(id, '01-04', '01-06', '01-11', '01-18', '01-20');
    await today('2027-01-21');
    expect((await habitOf(id)).streak).toEqual({ count: 2, unit: 'days' });
  });

  it('forgives the first miss when the week asked for 3', async () => {
    const id = await habit({ days: [1, 3, 5] });
    await marks(id, '01-04', '01-06', '01-08', '01-11', '01-15', '01-18', '01-20');
    await today('2027-01-21');
    expect((await habitOf(id)).streak.count).toBe(3 + 2 + 2);
  });

  it('breaks on the second miss of a week', async () => {
    const id = await habit({ days: [1, 3, 5] });
    await marks(id, '01-04', '01-06', '01-08', '01-15', '01-18');
    await today('2027-01-19');
    expect((await habitOf(id)).streak.count).toBe(2);
  });

  it('neither adds nor breaks with a day that can still be marked', async () => {
    const id = await habit({ days: [1, 3] });
    await marks(id, '01-04', '01-06');
    await today('2027-01-12'); // Monday the 11th is yesterday.
    expect((await habitOf(id)).streak.count).toBe(2);
    await today('2027-01-13');
    expect((await habitOf(id)).streak.count).toBe(0);
  });

  it('counts fulfilment up to today over definitive days and marks', async () => {
    const id = await habit({ days: [1, 3, 5] });
    await marks(id, '01-04', '01-08', '01-13');
    await today('2027-01-13');
    // Definitive: 1, 4, 6, 8, 11. Marked today: 13.
    expect(await habitOf(id)).toMatchObject({ done_to_date: 3, expected_to_date: 6, has_history: true });
  });
});

describe('streaks of times a week', () => {
  it('stays at 0 for a once a week habit never done', async () => {
    const id = await habit({ times: 1 });
    expect(await habitOf(id)).toMatchObject({ streak: { count: 0, unit: 'weeks' }, has_history: false });
  });

  it('forgives a definitive week one short of 3', async () => {
    const id = await habit({ times: 3 });
    await marks(id, '01-04', '01-05', '01-06', '01-11', '01-12', '01-18', '01-19', '01-20');
    await today('2027-01-20'); // The week counts as soon as it is complete.
    expect((await habitOf(id)).streak.count).toBe(2);
  });

  it('breaks a week of 2 one short, once it is definitive', async () => {
    const id = await habit({ times: 2 });
    await marks(id, '01-04', '01-05', '01-11');
    await today('2027-01-18'); // Sunday the 17th can still be marked.
    expect((await habitOf(id)).streak.count).toBe(1);
    expect(await habitOf(id)).toMatchObject({ done_to_date: 1 + 2, expected_to_date: 1 + 2 + 2 - 1 + 0 });
    await today('2027-01-19');
    expect((await habitOf(id)).streak.count).toBe(0);
  });
});

describe('the archive', () => {
  it('discounts the days from archiving to the day before restoring', async () => {
    const id = await habit({ days: [1, 2, 3, 4, 5] });
    await marks(id, '03-08');
    await today('2027-03-09');
    await perform('archive_action', [id]);
    await today('2027-03-11');
    await perform('restore_action', [id, data().area, 8]);
    await marks(id, '03-11', '03-12');
    await today('2027-03-12');
    // Asked: Monday, Thursday, Friday.
    expect((await habitOf(id)).days[0]?.week).toMatchObject({ done: 3, expected: 3 });
    expect(await balance()).toBe(50);
  });

  it('discounts nothing when restored the same day', async () => {
    const id = await habit({ days: [1, 2, 3, 4, 5] });
    await perform('archive_action', [id]);
    await perform('restore_action', [id, data().area, 8]);
    expect((await habitOf(id)).days[0]?.week).toEqual({ done: 0, expected: 5, days_left: 5 });
  });

  it('keeps the points and the history of an archived habit', async () => {
    const id = await habit({ times: 3 });
    await marks(id, '03-08', '03-09', '03-10');
    await perform('archive_action', [id]);
    expect(await balance()).toBe(50);
    expect(await habitOf(id)).toMatchObject({ archived: true, has_history: true });
  });
});

describe('frequency changes', () => {
  it('never mixes two in a week', async () => {
    const id = await habit({ times: 3 });
    await call('set_habit_frequency', [id, 'times', null, 5, '2027-03-15']);
    expect((await habitOf(id)).days[0]?.week.expected).toBe(3);
    await today('2027-03-15');
    const days = (await habitOf(id)).days;
    expect(days.map((d) => [d.date, d.week.expected])).toEqual([
      ['2027-03-15', 5],
      ['2027-03-14', 3],
    ]);
  });

  it('starts the streak again when the type changes, once in force', async () => {
    const id = await habit({ days: [1, 3, 5] });
    await marks(id, '01-04', '01-06');
    await schedule(id, { times: 2 }, '2027-01-11');
    await today('2027-01-07');
    expect((await habitOf(id)).streak).toEqual({ count: 2, unit: 'days' });
    await marks(id, '01-08', '01-11', '01-12');
    await today('2027-01-13');
    expect((await habitOf(id)).streak).toEqual({ count: 1, unit: 'weeks' });
  });

  it('keeps the streak when only the days change', async () => {
    const id = await habit({ days: [1, 3, 5] });
    await schedule(id, { days: [2, 4] }, '2027-01-11');
    await marks(id, '01-04', '01-06', '01-08', '01-12');
    await today('2027-01-13');
    expect((await habitOf(id)).streak).toEqual({ count: 4, unit: 'days' });
  });
});

describe('months and seals', () => {
  // Once a week: January has 5 weeks (the 3 days of the first one ask for 1), so 4 light it.
  it('keeps a lit month when the frequency goes up, but not when a mark is removed', async () => {
    const id = await habit({ times: 1 });
    await marks(id, '01-01', '01-04', '01-11', '01-18');
    await today('2027-01-19');
    expect((await habitOf(id)).months[0]).toBe('lit');
    await call('set_habit_frequency', [id, 'times', null, 6, '2027-01-25']);
    // Now January asks for 1 + 1 + 1 + 1 + 6 = 10, but was earned over 5.
    expect((await habitOf(id)).months.slice(0, 2)).toEqual(['lit', 'open']);
    expect(await query('select period, expected from public.habit_seals')).toEqual([{ period: 1, expected: 5 }]);
    await perform('unmark_habit', [id, '2027-01-18']);
    expect((await habitOf(id)).months[0]).toBe('open');
  });

  // 53 weeks of once a week: 80 % is 42.4, so the 43rd mark seals the year.
  const fortyThreeWeeks = async (id: string) => {
    await marks(id, '01-01');
    await query(
      `insert into public.habit_logs (user_id, plan_id, action_id, log_date, marked_at)
       select $1, $2, $3, date '2027-01-04' + 7 * i, date '2027-01-04' + 7 * i from generate_series(0, 41) i`,
      [USER_A, data().plan, id],
    );
  };

  it('keeps the final seal when the frequency goes up', async () => {
    const id = await habit({ times: 1 });
    await fortyThreeWeeks(id);
    await today('2027-10-19'); // The 43rd week starts Monday the 18th.
    expect(await habitOf(id)).toMatchObject({ sealed: true, progress: 1 });
    await call('set_habit_frequency', [id, 'times', null, 6, '2027-10-25']);
    // Now the year asks for 43 + 9 * 6 + 4 = 101, but the seal was earned over 53.
    expect(await habitOf(id)).toMatchObject({ sealed: true, progress: 1 });
    expect(await query('select expected from public.habit_seals where period = 0')).toEqual([{ expected: 53 }]);
    // A second change keeps the smallest value stored.
    await today('2027-10-26');
    await call('set_habit_frequency', [id, 'times', null, 2, '2027-11-01']);
    expect(await query('select expected from public.habit_seals where period = 0')).toEqual([{ expected: 53 }]);
  });

  it('is one mark short at 42', async () => {
    const id = await habit({ times: 1 });
    await fortyThreeWeeks(id);
    await query("delete from public.habit_logs where log_date = '2027-01-01'");
    await today('2027-10-19');
    // 42 * 5 / (53 * 4) = 0.99056...
    expect(await habitOf(id)).toMatchObject({ sealed: false, progress: 0.9906 });
  });

  it('does not give the seal away for pausing until December', async () => {
    const id = await habit({ times: 1 });
    await marks(id, '01-04', '01-11');
    await today('2027-01-12');
    await perform('pause_habit', [id, null]);
    // The 53 weeks are still asked: 2 * 5 / (53 * 4) = 0.04716...
    expect(await habitOf(id)).toMatchObject({ sealed: false, progress: 0.0472 });
    expect((await habitOf(id)).months.filter((m) => m === 'lit')).toEqual([]);
  });

  it('marks months with nothing asked, and puts a week in the month of its last day', async () => {
    const id = await habit({ times: 1 }, '2027-03-29');
    // Week of March 29 ends April 4: it is April's. March has nothing.
    expect((await habitOf(id)).months.slice(1, 4)).toEqual(['none', 'none', 'open']);
  });
});

describe('objectives', () => {
  it.each([
    ['small', 50],
    ['medium', 150],
    ['large', 400],
  ])('gives %s its points once, and takes them back on reopening', async (size, points) => {
    const id = await objective(size);
    await insert(db(), 'objective_steps', { ...own(), action_id: id, position: 1, title: 'Sin hacer' });
    expect(await call('complete_objective', [id, points])).toBe(points);
    await query("update public.year_plans set central_goal = 'x'");
    await today('2027-03-11');
    // Already completed: what it gave, whatever is expected now.
    expect(await call('complete_objective', [id, 1])).toBe(points);
    expect(await call('complete_objective', [id, null])).toBe(points);
    expect(await query('select completed_on::text from public.actions where id = $1', [id])).toEqual([
      { completed_on: '2027-03-10' },
    ]);
    expect(await progress()).toMatchObject({
      points: { balance: points, earned: points, spent: 0 },
      objectives: [{ action_id: id, progress: 1, points, has_history: true }],
    });
    await perform('reopen_objective', [id]);
    await perform('reopen_objective', [id]);
    expect(await balance()).toBe(0);
  });

  it('can be completed from January 1 to the January 1 after', async () => {
    const id = await objective();
    await today('2026-12-31');
    await rejects('complete_objective', [id, 50], 'year_not_started');
    await today('2028-01-02');
    await rejects('complete_objective', [id, 50], 'year_over');
    await today('2028-01-01');
    await perform('complete_objective', [id, 50]);
    expect(await query('select completed_on::text from public.actions where id = $1', [id])).toEqual([
      { completed_on: '2027-12-31' },
    ]);
    await today('2028-01-02');
    await rejects('reopen_objective', [id], 'year_over');
  });

  it('refuses points other than those of the current size', async () => {
    const id = await objective('small');
    await query("update public.actions set size = 'large' where id = $1", [id]);
    await rejects('complete_objective', [id, 50], 'points_changed');
    await rejects('complete_objective', [id, null], 'points_changed');
    expect(await balance()).toBe(0);
    expect(await call('complete_objective', [id, 400])).toBe(400);
  });

  it('needs an active plan', async () => {
    const id = await objective();
    await query("update public.year_plans set status = 'preparation'");
    await rejects('complete_objective', [id, 50], 'plan_not_active');
  });

  it('shows steps done, at most 95 % until completed', async () => {
    const id = await objective();
    const none = await objective();
    for (const position of [1, 2, 3, 4]) {
      await insert(db(), 'objective_steps', { ...own(), action_id: id, position, title: 'Paso', done: position <= 3 });
    }
    expect((await progress()).objectives.map((o) => [o.progress, o.has_history])).toEqual([
      [0.75, true],
      [0, false],
    ]);
    await query('update public.objective_steps set done = true where action_id = $1', [id]);
    expect((await progress()).objectives.map((o) => o.progress)).toEqual([0.95, 0]);
    expect(none).toBeTruthy();
  });
});

describe('areas and center', () => {
  it('averages active actions, then active areas that have any', async () => {
    const done = await objective();
    await perform('complete_objective', [done, 50]);
    const pending = await objective();
    const gone = await objective();
    await perform('archive_action', [gone]);
    const empty = await insert(db(), 'areas', { ...own(), position: 2, name: 'Vacía', icon: 'home' });
    await insert(db(), 'areas', { ...own(), position: 3, name: 'Vieja', icon: 'home', archived_at: '2027-01-01' });
    expect(await progress()).toMatchObject({
      areas: [
        { area_id: data().area, progress: 0.5, complete: false },
        { area_id: empty, progress: null, complete: false },
      ],
      center: 0.5,
    });
    await perform('complete_objective', [pending, 50]);
    expect(await progress()).toMatchObject({ areas: [{ progress: 1, complete: true }, {}], center: 1 });
  });

  it('has no center without actions', async () => {
    expect(await progress()).toMatchObject({ habits: [], objectives: [], center: null });
  });
});

describe('spent points', () => {
  it('cannot be taken back by unmarking or reopening', async () => {
    const id = await habit({ times: 3 });
    await marks(id, '03-10');
    const goal = await objective();
    await perform('complete_objective', [goal, 50]);
    await redeem(55);
    await rejects('unmark_habit', [id, '2027-03-10'], 'points_spent');
    await rejects('reopen_objective', [goal], 'points_spent');
    expect((await progress()).points).toEqual({ balance: 5, earned: 60, spent: 55 });
  });

  it('can be undone while the balance stays at zero or more', async () => {
    const id = await habit({ times: 3 });
    await marks(id, '03-10');
    await perform('complete_objective', [await objective(), 50]);
    await redeem(50);
    await perform('unmark_habit', [id, '2027-03-10']);
    expect(await balance()).toBe(0);
  });

  it('cannot be taken back by resuming', async () => {
    const id = await habit({ days: [1, 2, 3, 4, 5] });
    await marks(id, '03-08', '03-09', '03-10', '03-11');
    await today('2027-03-12');
    await perform('pause_habit', [id, null]);
    expect(await balance()).toBe(60); // 4 of 4 with Friday paused.
    await redeem(60);
    await rejects('resume_habit', [id], 'points_spent');
  });
});

describe('points_history', () => {
  it('lists weeks from new to old, and its totals add up to the balance', async () => {
    const id = await habit({ times: 3 });
    await marks(id, '03-01', '03-08', '03-09', '03-10');
    const goal = await objective('medium');
    await perform('complete_objective', [goal, 150]);
    await redeem(100, '2027-03-16T02:00:00Z'); // Monday the 15th at 22:00 local.
    expect(await history()).toEqual([
      {
        week_start: '2027-03-15',
        total: -100,
        items: [{ kind: 'redemption', title: 'Cine', points: -100, date: '2027-03-15' }],
      },
      {
        week_start: '2027-03-08',
        total: 200,
        items: [
          { kind: 'habit', action_id: id, title: 'Acción 1', icon: 'run', marks: 3, points: 50, bonus: 20 },
          { kind: 'objective', action_id: goal, title: 'Acción 2', icon: 'run', points: 150, date: '2027-03-10' },
        ],
      },
      {
        week_start: '2027-03-01',
        total: 10,
        items: [{ kind: 'habit', action_id: id, title: 'Acción 1', icon: 'run', marks: 1, points: 10, bonus: 0 }],
      },
    ]);
    expect(await balance()).toBe(-100 + 200 + 10);
  });

  it('adds up to the balance over a random year', async () => {
    let seed = 2027;
    const random = () => {
      seed = (seed * 48271) % 2147483647;
      return seed / 2147483647;
    };
    const frequencies: Frequency[] = [{ days: [1, 3, 5] }, { days: [2, 6] }, { times: 1 }, { times: 4 }, { times: 6 }];
    for (const [index, frequency] of frequencies.entries()) {
      const id = await habit(frequency);
      await query(
        `insert into public.habit_logs (user_id, plan_id, action_id, log_date, marked_at)
         select $1, $2, $3, day::date, day from unnest($4::date[]) day`,
        [
          USER_A,
          data().plan,
          id,
          `{${Array.from({ length: 365 }, (_, i) => new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10))
            .filter(() => random() < 0.6)
            .join(',')}}`,
        ],
      );
      const month = String(index + 2).padStart(2, '0');
      await insert(db(), 'habit_pauses', {
        ...own(),
        action_id: id,
        starts_on: `2027-${month}-03`,
        ends_on: `2027-${month}-19`,
      });
      await insert(db(), 'action_archives', {
        ...own(),
        action_id: id,
        archived_at: `2027-${month}-24T12:00:00Z`,
        restored_at: `2027-${month}-27T12:00:00Z`,
      });
    }
    await today('2027-12-31');
    await perform('complete_objective', [await objective('large'), 400]);
    await redeem(300, '2027-05-05T12:00:00Z');
    const { points } = await progress();
    const weeks = await history();
    const items = weeks.flatMap((w) => w.items as { points: number }[]);
    expect(points.earned).toBeGreaterThan(1000);
    expect(points.balance).toBe(points.earned - 300);
    expect(weeks.reduce((sum, w) => sum + w.total, 0)).toBe(points.balance);
    expect(items.reduce((sum, item) => sum + item.points, 0)).toBe(points.balance);
  });
});

it('deletes the seals with an unused action', async () => {
  const id = await habit({ times: 1 });
  await insert(db(), 'habit_seals', { ...own(), action_id: id, period: 1, expected: 5 });
  await perform('delete_unused_action', [id]);
  expect(await query('select 1 from public.habit_seals')).toEqual([]);
});

it('answers in under half a second with 64 habits and a full year', async () => {
  for (let position = 2; position <= 8; position += 1) {
    await insert(db(), 'areas', { ...own(), position, name: `Área ${position}`, icon: 'home' });
  }
  await query(
    `insert into public.actions (user_id, plan_id, area_id, position, kind, title, icon, starts_on)
     select $1, $2, r.id, n, 'habit', 'H', 'run', '2027-01-01' from public.areas r, generate_series(1, 8) n`,
    [USER_A, data().plan],
  );
  await query(
    `insert into public.habit_schedules (user_id, plan_id, action_id, mode, weekdays, times, effective_from)
     select user_id, plan_id, id, case when position % 2 = 0 then 'days' else 'times' end,
       case when position % 2 = 0 then '{1,2,3,4,5,6,7}'::smallint[] end,
       case when position % 2 = 1 then 6 end, starts_on
     from public.actions`,
  );
  await query(
    `insert into public.habit_logs (user_id, plan_id, action_id, log_date, marked_at)
     select a.user_id, a.plan_id, a.id, date '2027-01-01' + i, now() from public.actions a, generate_series(0, 364) i`,
  );
  await query('analyze');
  await today('2027-12-31');
  const times: number[] = [];
  for (let i = 0; i < 3; i += 1) {
    const start = performance.now();
    await progress();
    times.push(performance.now() - start);
  }
  console.log(`plan_progress, 64 habits and a full year: ${times.map((t) => t.toFixed(0)).join(', ')} ms`);
  expect((await progress()).habits).toHaveLength(64);
  // GitHub's shared machines are slower and vary; there it only catches a query gone wrong.
  expect(Math.min(...times)).toBeLessThan(process.env.CI ? 2_000 : 500);
}, 60_000);
