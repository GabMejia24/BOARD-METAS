// Stage 6. Every expected number is worked out by hand from "Definiciones".
//
// 2027: January 1 is a Friday, so the first week (Mon December 28, 2026) only has
// Fri 1 - Sun 3. The last one is Mon December 27 - Fri 31. March 1 is a Monday.
import { beforeEach, describe, expect, it } from 'vitest';
import { device, fails, insert, run, useDb, USER_A, USER_B, type Actor } from './helpers';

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

let square = 0;
beforeEach(async () => {
  square = 0;
  await today('2027-03-10'); // A Wednesday.
});

const placeholders = (params: unknown[]) => params.map((_, i) => `$${i + 1}`).join(', ');

async function call<T = unknown>(fn: string, params: unknown[], actor: Actor = a): Promise<T> {
  const { rows } = await run<{ v: T }>(db(), actor, `select to_jsonb(public.${fn}(${placeholders(params)})) as v`, params);
  return rows[0]!.v;
}
async function perform(fn: string, params: unknown[], actor: Actor = a): Promise<void> {
  await run(db(), actor, `select public.${fn}(${placeholders(params)})`, params);
}
async function rejects(fn: string, params: unknown[], error: string, actor: Actor = a): Promise<void> {
  await fails(db(), actor, `select public.${fn}(${placeholders(params)})`, params, 'P0001', error);
}
async function query<R = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<R[]> {
  return (await db().query<R>(sql, params)).rows;
}

interface ReviewHabit {
  action_id: string;
  title: string;
  icon: string;
  mandala_id: string;
  archived: boolean;
  mode: 'days' | 'times';
  expected: number;
  done: number;
  complete: boolean;
  days: ('done' | 'missed' | 'open' | 'none')[];
}
interface Review {
  week_start: string;
  first_week: string;
  last_week: string;
  default_week: string;
  ended: boolean;
  final: boolean;
  points: number;
  habits: ReviewHabit[];
  hardest: string | null;
  review: { worked: string; hindered: string; adjust: string } | null;
}
interface Summary {
  marks: number;
  complete_weeks: number;
  earned: number;
  spent: number;
  balance: number;
  objectives_done: number;
  objectives_total: number;
  seals: number;
  months_lit: number;
  redemptions: number;
  can_close: boolean;
  closes_on: string;
  closed_at: string | null;
}
interface HistoryWeek {
  week_start: string;
  total: number;
  items: { kind: string; points: number; marks?: number }[];
}

const review = (week: string | null = null) => call<Review>('week_review', [data().plan, week]);
const summary = () => call<Summary>('year_summary', [data().plan]);
const save = (week: string, worked: string | null, hindered: string | null, adjust: string | null) =>
  perform('save_review', [data().plan, week, worked, hindered, adjust]);
const close = (expected: number) => perform('close_year', [data().plan, expected]);

async function habitIn(week: string, id: string): Promise<ReviewHabit> {
  const found = (await review(week)).habits.find((h) => h.action_id === id);
  if (!found) throw new Error('habit missing');
  return found;
}
/** The days as one letter each: D done, M missed, O open, - none. */
const letters = (h: ReviewHabit) =>
  h.days.map((d) => ({ done: 'D', missed: 'M', open: 'O', none: '-' })[d]).join('');

type Frequency = { days: number[] } | { times: number };
const EVERY_DAY = { days: [1, 2, 3, 4, 5, 6, 7] };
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

/** Past marks, written by the owner of the table. */
async function marks(id: string, ...dates: string[]): Promise<void> {
  await query(
    `insert into public.habit_logs (user_id, plan_id, action_id, log_date, marked_at)
     select $1, $2, $3, day::date, day::date + time '12:00' from unnest($4::date[]) day`,
    [USER_A, data().plan, id, `{${dates.join(',')}}`],
  );
}
/** Every date from one to another, both included. */
function dates(from: string, to: string): string[] {
  const all: string[] = [];
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86_400_000) all.push(new Date(t).toISOString().slice(0, 10));
  return all;
}
const march = (...days: number[]) => days.map((d) => `2027-03-${String(d).padStart(2, '0')}`);
const pause = (id: string, starts_on: string, ends_on: string) =>
  insert(db(), 'habit_pauses', { ...own(), action_id: id, starts_on, ends_on });
async function archive(id: string, from: string, to: string | null = null): Promise<void> {
  await insert(db(), 'action_archives', {
    ...own(),
    action_id: id,
    archived_at: `${from}T12:00:00-04:00`,
    restored_at: to && `${to}T12:00:00-04:00`,
  });
  if (!to) await query('update public.actions set archived_at = $2 where id = $1', [id, `${from}T12:00:00-04:00`]);
}
async function redeem(cost: number): Promise<void> {
  const reward = await insert(db(), 'rewards', { ...own(), name: 'Cine', icon: 'film', cost });
  await insert(db(), 'redemptions', {
    ...own(),
    reward_id: reward,
    reward_name: 'Cine',
    cost,
    redeemed_at: '2027-03-09T12:00:00-04:00',
  });
}

describe.each([
  ['week_review', (): unknown[] => [data().plan, null]],
  ['save_review', (): unknown[] => [data().plan, '2027-03-01', 'a', null, null]],
  ['year_summary', (): unknown[] => [data().plan]],
  ['close_year', (): unknown[] => [data().plan, 0]],
])('%s', (fn, args) => {
  it('is for the owner of the plan only', async () => {
    const params = args();
    await rejects(fn, params, 'not_found', b);
    const sql = `select public.${fn}(${placeholders(params)})`;
    await fails(db(), 'no_session', sql, params, 'P0001', 'not_found');
    await fails(db(), 'anon', sql, params, '42501', 'permission denied');
    await rejects(fn, [USER_A, ...params.slice(1)], 'not_found');
  });
});

describe('week_review', () => {
  it('sums up a week, and points at what cost most', async () => {
    const work = await habit({ days: [1, 2, 3, 4, 5] });
    const run_ = await habit({ times: 3 });
    const sleep = await habit({ times: 5 });
    await marks(work, ...march(1, 3, 4, 5));
    await marks(run_, ...march(1, 2, 3, 4));
    await marks(sleep, ...march(5));
    const mandala = (await query<{ id: string }>('select id from public.mandalas where plan_id = $1', [data().plan]))[0]!.id;
    const common = { icon: 'run', mandala_id: mandala, archived: false };
    expect(await review('2027-03-01')).toEqual({
      week_start: '2027-03-01',
      first_week: '2026-12-28',
      last_week: '2027-03-08',
      default_week: '2027-03-01',
      ended: true,
      final: true,
      // 4 marks; 3 that count and the bonus; 1 mark.
      points: 40 + 50 + 10,
      habits: [
        {
          ...common, action_id: work, title: 'Acción 1', mode: 'days', expected: 5, done: 4, complete: false,
          days: ['done', 'missed', 'done', 'done', 'done', 'none', 'none'],
        },
        {
          ...common, action_id: run_, title: 'Acción 2', mode: 'times', expected: 3, done: 3, complete: true,
          days: ['done', 'done', 'done', 'done', 'none', 'none', 'none'],
        },
        {
          ...common, action_id: sleep, title: 'Acción 3', mode: 'times', expected: 5, done: 1, complete: false,
          days: ['none', 'none', 'none', 'none', 'done', 'none', 'none'],
        },
      ],
      hardest: sleep,
      review: null,
    });
  });

  it('counts the points of the objectives of the week, not the redemptions', async () => {
    const goal = await objective('medium');
    await perform('complete_objective', [goal, 150]);
    await redeem(100);
    expect((await review('2027-03-08')).points).toBe(150);
    expect((await review('2027-03-01')).points).toBe(0);
  });

  it.each([
    // Nothing has finished yet: the current one.
    ['2027-01-02', '2026-12-28', '2026-12-28', false, false],
    ['2027-01-03', '2026-12-28', '2026-12-28', false, false],
    ['2027-01-04', '2026-12-28', '2027-01-04', true, false],
    ['2027-01-05', '2026-12-28', '2027-01-04', true, true],
    ['2027-03-10', '2027-03-01', '2027-03-08', true, true],
    // On Sunday, the current one.
    ['2027-03-14', '2027-03-08', '2027-03-08', false, false],
    ['2027-03-15', '2027-03-08', '2027-03-15', true, false],
    ['2027-03-16', '2027-03-08', '2027-03-15', true, true],
    ['2028-01-01', '2027-12-20', '2027-12-27', true, true],
    ['2028-01-02', '2027-12-27', '2027-12-27', false, false],
    ['2028-01-03', '2027-12-27', '2027-12-27', true, true],
    ['2029-05-01', '2027-12-27', '2027-12-27', true, true],
  ])('opens on the right week on %s', async (date, start, last, ended, final) => {
    await today(date);
    expect(await review()).toMatchObject({
      week_start: start,
      default_week: start,
      last_week: last,
      ended,
      final,
    });
  });

  it('takes only Mondays of weeks that can be seen', async () => {
    for (const week of ['2027-03-02', '2026-12-21', '2027-03-15', '2027-03-07']) {
      await rejects('week_review', [data().plan, week], 'invalid_week');
    }
    expect((await review('2026-12-28')).habits).toEqual([]);
    await today('2028-02-01');
    await rejects('week_review', [data().plan, '2028-01-03'], 'invalid_week');
  });

  it('needs a year that is active and has started', async () => {
    await today('2026-12-31');
    await rejects('week_review', [data().plan, null], 'year_not_started');
    await query("update public.year_plans set status = 'preparation', starts_on = null");
    await rejects('week_review', [data().plan, null], 'plan_not_active');
  });

  it('judges the partial first week by the days inside the year', async () => {
    const id = await habit(EVERY_DAY);
    await marks(id, '2027-01-01');
    await today('2027-01-10');
    const h = await habitIn('2026-12-28', id);
    expect(h).toMatchObject({ expected: 3, done: 1, complete: false });
    expect(letters(h)).toBe('----DMM');
    // New that week, so it is not singled out.
    expect((await review('2026-12-28')).hardest).toBeNull();
  });

  it('tells what can still be marked from what cannot', async () => {
    const daily = await habit(EVERY_DAY);
    const weekly = await habit({ times: 3 });
    await marks(daily, ...march(8));
    await marks(weekly, ...march(8));
    // Wednesday: yesterday, today and what is left of the week.
    expect(letters(await habitIn('2027-03-08', daily))).toBe('DOOOOOO');
    expect(letters(await habitIn('2027-03-08', weekly))).toBe('D------');
    await today('2027-03-11');
    expect(letters(await habitIn('2027-03-08', daily))).toBe('DMOOOOO');
  });

  it('keeps the days of the initial load open', async () => {
    const id = await habit(EVERY_DAY);
    await query("update public.year_plans set activated_at = '2027-03-10T08:00:00-04:00'");
    expect(letters(await habitIn('2027-03-01', id))).toBe('OOOOOOO');
    await today('2027-03-12');
    expect(letters(await habitIn('2027-03-01', id))).toBe('MMMMMMM');
  });

  it('leaves paused days out', async () => {
    const id = await habit(EVERY_DAY);
    await pause(id, '2027-03-02', '2027-03-04');
    await marks(id, ...march(1, 5));
    const h = await habitIn('2027-03-01', id);
    expect(h).toMatchObject({ expected: 4, done: 2 });
    expect(letters(h)).toBe('D---DMM');
  });

  it('leaves out the days of an archive, also once restored', async () => {
    const id = await habit(EVERY_DAY);
    await archive(id, '2027-03-02', '2027-03-04');
    await marks(id, ...march(1));
    const h = await habitIn('2027-03-01', id);
    expect(h).toMatchObject({ archived: false, expected: 5, done: 1 });
    expect(letters(h)).toBe('D--MMMM');
  });

  it('shows an archived habit for the weeks it has something to say about', async () => {
    const id = await habit(EVERY_DAY);
    await marks(id, ...march(1, 2));
    await archive(id, '2027-03-03');
    const h = await habitIn('2027-03-01', id);
    expect(h).toMatchObject({ archived: true, expected: 2, done: 2, complete: true });
    expect(letters(h)).toBe('DD-----');
    expect((await review('2027-03-08')).habits).toEqual([]);
  });

  it('takes the frequency that was in force that week', async () => {
    const id = await habit({ times: 2 });
    await schedule(id, { days: [1] }, '2027-03-08');
    await marks(id, ...march(2, 8));
    expect(await habitIn('2027-03-01', id)).toMatchObject({ mode: 'times', expected: 2, done: 1 });
    expect(await habitIn('2027-03-08', id)).toMatchObject({ mode: 'days', expected: 1, done: 1, complete: true });
  });

  it('shows the marks over the weekly number without counting them', async () => {
    const id = await habit({ times: 2 });
    await marks(id, ...march(1, 2, 3, 4, 5));
    const h = await habitIn('2027-03-01', id);
    expect(h).toMatchObject({ expected: 2, done: 2, complete: true });
    expect(letters(h)).toBe('DDDDD--');
    expect((await review('2027-03-01')).points).toBe(40);
  });

  it('closes the last week of the year', async () => {
    const id = await habit(EVERY_DAY);
    await marks(id, ...dates('2027-12-27', '2027-12-30'));
    await today('2028-01-01');
    // December 31 can still be marked.
    expect(letters(await habitIn('2027-12-27', id))).toBe('DDDDO--');
    await today('2028-01-02');
    const h = await habitIn('2027-12-27', id);
    expect(h).toMatchObject({ expected: 5, done: 4 });
    expect(letters(h)).toBe('DDDDM--');
  });

  it('orders by mandala, area and square', async () => {
    const goals = await query<{ id: string }>(
      "insert into public.mandalas (user_id, plan_id, position, name, icon) values ($1, $2, 2, 'Otro', 'x') returning id",
      [USER_A, data().plan],
    );
    const second = await insert(db(), 'areas', { ...own(), position: 1, name: 'Otra', icon: 'x', mandala_id: goals[0]!.id });
    const last = await action({ kind: 'habit', area_id: second });
    await schedule(last, { times: 1 });
    const later = await insert(db(), 'areas', { ...own(), position: 2, name: 'Dos', icon: 'x' });
    const middle = await action({ kind: 'habit', area_id: later, position: 1 });
    await schedule(middle, { times: 1 });
    const first = await habit({ times: 1 });
    expect((await review('2027-03-01')).habits.map((h) => h.action_id)).toEqual([first, middle, last]);
  });

  describe('what cost most', () => {
    const hardest = async () => (await review('2027-03-01')).hardest;
    /** A habit of the week of March 1 with that many of the expected times done. */
    async function week(times: number, done: number): Promise<string> {
      const id = await habit({ times });
      await marks(id, ...march(1, 2, 3, 4, 5, 6).slice(0, done));
      return id;
    }

    it('is below two thirds, of at least two expected', async () => {
      await week(3, 2);
      await week(6, 4);
      await week(1, 0);
      expect(await hardest()).toBeNull();
      expect(await hardest()).toBeNull();
      const two = await week(2, 1);
      expect(await hardest()).toBe(two);
    });

    it('is the lowest, then the one that missed more, then the first square', async () => {
      await week(5, 2); // 40 %
      const third = await week(3, 1); // 33 %, 2 missed
      expect(await hardest()).toBe(third);
      await week(3, 1);
      expect(await hardest()).toBe(third);
      const more = await week(6, 2); // 33 %, 4 missed
      expect(await hardest()).toBe(more);
    });

    it('leaves out a habit that is new, archived or with fewer than 4 days', async () => {
      await habit({ times: 3 }, '2027-03-01');
      const paused = await habit({ times: 6 });
      await pause(paused, '2027-03-04', '2027-03-07');
      const gone = await habit({ times: 3 });
      await archive(gone, '2027-03-09');
      expect((await review('2027-03-01')).habits).toHaveLength(3);
      expect(await hardest()).toBeNull();
    });

    it('waits for the week to end', async () => {
      const id = await week(3, 0);
      expect((await review('2027-03-08')).hardest).toBeNull();
      expect(await hardest()).toBe(id);
    });
  });
});

describe('save_review', () => {
  const rows = () => query('select week_start::text, worked, hindered, adjust from public.weekly_reviews');

  it('creates the answers and only changes those sent', async () => {
    await save('2027-03-01', 'Madrugar', null, null);
    expect((await review('2027-03-01')).review).toEqual({ worked: 'Madrugar', hindered: '', adjust: '' });
    await save('2027-03-01', null, 'El trabajo', 'Ir antes');
    expect((await review('2027-03-01')).review).toEqual({ worked: 'Madrugar', hindered: 'El trabajo', adjust: 'Ir antes' });
    await save('2027-03-01', '', null, null);
    expect(await rows()).toEqual([
      { week_start: '2027-03-01', worked: '', hindered: 'El trabajo', adjust: 'Ir antes' },
    ]);
    expect((await review('2027-03-08')).review).toBeNull();
  });

  it('makes no row out of nothing', async () => {
    await save('2027-03-01', null, null, null);
    expect(await rows()).toEqual([]);
  });

  it('refuses more than 2000 characters', async () => {
    await save('2027-03-01', 'ñ'.repeat(2000), null, null);
    await fails(
      db(),
      a,
      'select public.save_review($1, $2, null, $3, null)',
      [data().plan, '2027-03-01', 'x'.repeat(2001)],
      '23514',
      'weekly_reviews',
    );
  });

  it('takes the same weeks as the review', async () => {
    for (const week of [null, '2027-03-02', '2026-12-21', '2027-03-15']) {
      await rejects('save_review', [data().plan, week, 'a', null, null], 'invalid_week');
    }
    await save('2026-12-28', 'a', null, null);
    await save('2027-03-08', 'a', null, null);
  });

  it('needs a year that is active, started and not closed', async () => {
    const args = [data().plan, '2027-03-01', 'a', null, null];
    await today('2026-12-31');
    await rejects('save_review', args, 'year_not_started');
    await query("update public.year_plans set status = 'preparation', starts_on = null");
    await rejects('save_review', args, 'plan_not_active');
    await query("update public.year_plans set status = 'closed', starts_on = '2027-01-01', closed_at = now()");
    await rejects('save_review', args, 'plan_closed');
  });
});

describe('year_summary', () => {
  it('adds up the year so far', async () => {
    const run_ = await habit({ times: 3 });
    await marks(run_, ...march(1, 2, 3, 4, 8));
    await perform('complete_objective', [await objective('small'), 50]);
    // Met and then archived still counts; archived without meeting it does not.
    const met = await objective('small');
    await perform('complete_objective', [met, 50]);
    await perform('archive_action', [met]);
    await perform('archive_action', [await objective()]);
    await objective();
    await redeem(40);
    expect(await summary()).toEqual({
      marks: 4,
      complete_weeks: 1,
      earned: 30 + 20 + 10 + 100,
      spent: 40,
      balance: 120,
      objectives_done: 2,
      objectives_total: 3,
      seals: 0,
      months_lit: 0,
      redemptions: 1,
      can_close: false,
      closes_on: '2028-01-02',
      closed_at: null,
    });
  });

  it('counts the seals and lit months of the active habits', async () => {
    const daily = await habit(EVERY_DAY);
    const old = await habit(EVERY_DAY);
    for (const id of [daily, old]) await marks(id, ...dates('2027-01-01', '2027-12-31'));
    await today('2028-01-05');
    // 53 weeks; all but the first, of 3 days, give the bonus.
    expect(await summary()).toMatchObject({
      marks: 730,
      complete_weeks: 106,
      earned: 2 * (3650 + 52 * 20),
      seals: 2,
      months_lit: 24,
      can_close: true,
    });
    await archive(old, '2028-01-04');
    expect(await summary()).toMatchObject({ marks: 730, seals: 1, months_lit: 12 });
  });

  it('is empty before the start, also while preparing', async () => {
    await habit(EVERY_DAY);
    await today('2026-12-31');
    const empty = { marks: 0, complete_weeks: 0, earned: 0, balance: 0, seals: 0, months_lit: 0, can_close: false };
    expect(await summary()).toMatchObject(empty);
    await query("update public.year_plans set status = 'preparation', starts_on = null");
    expect(await summary()).toMatchObject(empty);
    await today('2028-01-05');
    expect((await summary()).can_close).toBe(false);
  });
});

describe('close_year', () => {
  it.each([
    ['America/Santo_Domingo', '2028-01-02T03:59:00Z', '2028-01-02T04:00:00Z'],
    ['Pacific/Kiritimati', '2028-01-01T09:59:00Z', '2028-01-01T10:00:00Z'],
    ['Pacific/Pago_Pago', '2028-01-02T10:59:00Z', '2028-01-02T11:00:00Z'],
  ])('waits for January 2 in %s', async (zone, early, onTime) => {
    await query('update public.year_plans set timezone = $1', [zone]);
    await setNow(early);
    expect((await summary()).can_close).toBe(false);
    await rejects('close_year', [data().plan, 0], 'close_too_early');
    await setNow(onTime);
    expect((await summary()).can_close).toBe(true);
    await close(0);
    const rows = await query('select status, closed_at = public.app_now() as stamped from public.year_plans');
    expect(rows).toEqual([{ status: 'closed', stamped: true }]);
    expect(await summary()).toMatchObject({ can_close: false, closed_at: expect.any(String) });
  });

  it('refuses when the balance is not the one that was seen', async () => {
    await marks(await habit({ times: 3 }), ...march(1));
    await today('2028-01-02');
    for (const seen of [0, 20, null]) await rejects('close_year', [data().plan, seen], 'balance_changed');
    await close(10);
    await rejects('close_year', [data().plan, 10], 'plan_closed');
  });

  it('refuses a year that is still being prepared', async () => {
    await query("update public.year_plans set status = 'preparation', starts_on = null");
    await today('2028-01-02');
    await rejects('close_year', [data().plan, 0], 'plan_not_active');
  });
});

describe('a closed year', () => {
  /** A year that ends with weeks of so many times that fell short. */
  async function ending() {
    const often = await habit({ times: 1 });
    await marks(often, ...dates('2027-10-04', '2027-12-26').filter((_, i) => i % 7 === 0));
    const short = await habit({ times: 4 });
    await marks(short, ...dates('2027-12-20', '2027-12-23'), '2027-12-28');
    const daily = await habit(EVERY_DAY);
    await marks(daily, ...dates('2027-12-01', '2027-12-31'));
    const goal = await objective('large');
    await today('2027-12-30');
    await perform('complete_objective', [goal, 400]);
    await redeem(100);
    await save('2027-12-20', 'Bien', null, null);
    return { often, short, daily, goal };
  }

  async function read() {
    const { today: _, ...progress } = await call<Record<string, unknown>>('plan_progress', [data().plan]);
    return {
      progress,
      history: await call('points_history', [data().plan]),
      summary: await summary(),
      weeks: [await review(), await review('2027-12-20'), await review('2027-12-27')],
    };
  }

  it('reads the same on the day of closing, a month and a year later', async () => {
    const { often, short } = await ending();
    await today('2028-01-02');
    await close((await summary()).balance);
    const closing = await read();

    // The last week is over for good: it breaks the streak and counts as expected.
    const habits = closing.progress.habits as { action_id: string; streak: { count: number }; expected_to_date: number; done_to_date: number }[];
    expect(habits.find((h) => h.action_id === often)).toMatchObject({ streak: { count: 0 } });
    const h = habits.find((x) => x.action_id === short)!;
    expect(h.expected_to_date - h.done_to_date).toBeGreaterThan(0);
    expect(closing.weeks[0]).toMatchObject({ week_start: '2027-12-27', ended: true, final: true });
    expect(letters(closing.weeks[2]!.habits[0]!)).not.toContain('O');

    for (const later of ['2028-01-03', '2028-01-04', '2028-02-02', '2029-01-02']) {
      await today(later);
      expect(await read(), later).toEqual(closing);
    }
  });

  it('accepts no more changes, except to the vision', async () => {
    const { often, daily, goal } = await ending();
    const reward = (await query<{ id: string }>('select id from public.rewards'))[0]!.id;
    const redemption = (await query<{ id: string }>('select id from public.redemptions'))[0]!.id;
    await insert(db(), 'push_devices', { user_id: USER_A, ...device('a') });
    await today('2028-01-05');
    await close((await summary()).balance);

    const plan = data().plan;
    for (const [fn, params] of [
      ['mark_habit', [often, '2027-12-31']],
      ['unmark_habit', [daily, '2027-12-31']],
      ['pause_habit', [daily, null]],
      ['resume_habit', [daily]],
      ['reopen_objective', [goal]],
      ['redeem_reward', [reward, 100, USER_A]],
      ['undo_redemption', [redemption]],
      ['archive_reward', [reward]],
      ['archive_action', [daily]],
      ['remove_area', [data().area]],
      ['create_objective', [data().area, 8, 'X', 'x', '2027-12-01', 'small', '{}']],
      ['save_review', [plan, '2027-12-20', 'Otra', null, null]],
      ['close_year', [plan, 0]],
    ] as [string, unknown[]][]) {
      await rejects(fn, params, 'plan_closed');
    }
    for (const sql of [
      "update public.actions set title = 'Otra'",
      "update public.year_plans set central_goal = 'Otra'",
      "update public.mandalas set reminders_on = false",
    ]) {
      await fails(db(), a, sql, [], 'P0001', 'plan_closed');
    }
    await run(db(), a, "insert into public.vision (body) values ('2031')");
    await run(db(), a, "update public.vision set body = 'A finales de 2031'");

    for (const at of ['2027-12-31T21:00:00-04:00', '2028-01-05T21:00:00-04:00']) {
      expect(await call('claim_reminders', [at], 'service_role')).toEqual([]);
    }
  });

  it('leaves the next year empty and apart', async () => {
    await ending();
    await today('2028-01-05');
    await rejects('start_plan', [2028, ZONE], 'other_year_open');
    await close((await summary()).balance);
    const before = await read();

    const next = await call<string>('start_plan', [2028, ZONE]);
    expect(next).not.toBe(data().plan);
    expect(await call('plan_progress', [next])).toMatchObject({
      points: { balance: 0, earned: 0, spent: 0 },
      habits: [],
      objectives: [],
    });
    expect(await call('points_history', [next])).toEqual([]);
    expect(await call('year_summary', [next])).toMatchObject({
      marks: 0,
      earned: 0,
      balance: 0,
      objectives_total: 0,
      redemptions: 0,
      closes_on: '2029-01-02',
      closed_at: null,
    });
    await rejects('week_review', [next, null], 'plan_not_active');
    expect(await read()).toEqual(before);
  });
});

it('agrees with points_history, week by week, over a random year', async () => {
  let seed = 2027;
  const random = () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
  const year = dates('2027-01-01', '2027-12-31');
  const frequencies: Frequency[] = [{ days: [1, 3, 5] }, { days: [2, 6] }, { times: 1 }, { times: 4 }, { times: 6 }];
  for (const [index, frequency] of frequencies.entries()) {
    const id = await habit(frequency);
    await marks(id, ...year.filter(() => random() < 0.6));
    const month = String(index + 2).padStart(2, '0');
    await pause(id, `2027-${month}-03`, `2027-${month}-19`);
    await archive(id, `2027-${month}-24`, `2027-${month}-27`);
    await schedule(id, index % 2 ? { days: [1, 4, 7] } : { times: 2 }, '2027-09-06');
    if (index === 4) await archive(id, '2027-11-10');
  }
  for (const date of ['2027-02-10', '2027-07-04', '2027-12-31']) {
    await today(date);
    await perform('complete_objective', [await objective('large'), 400]);
  }
  await redeem(300);
  await today('2028-01-05');
  const history = await call<HistoryWeek[]>('points_history', [data().plan]);
  const { first_week, last_week } = await review();
  let points = 0;
  let done = 0;
  for (const week of dates(first_week, last_week).filter((_, i) => i % 7 === 0)) {
    const seen = await review(week);
    const items = history.find((w) => w.week_start === week)?.items.filter((i) => i.kind !== 'redemption') ?? [];
    const counted = seen.habits.reduce((sum, h) => sum + h.done, 0);
    expect(seen.points, week).toBe(items.reduce((sum, i) => sum + i.points, 0));
    expect(counted, week).toBe(items.reduce((sum, i) => sum + (i.marks ?? 0), 0));
    points += seen.points;
    done += counted;
  }
  const totals = await summary();
  expect(points).toBeGreaterThan(2000);
  expect(points).toBe(totals.earned);
  expect(done).toBe(totals.marks);
}, 60_000);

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
  await today('2028-01-05');
  const limit = process.env.CI ? 2_000 : 500;
  for (const [name, read] of [
    ['week_review', () => review('2027-12-20')],
    ['year_summary', summary],
  ] as const) {
    const times: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      const start = performance.now();
      await read();
      times.push(performance.now() - start);
    }
    console.log(`${name}, 64 habits and a full year: ${times.map((t) => t.toFixed(0)).join(', ')} ms`);
    expect(Math.min(...times), name).toBeLessThan(limit);
  }
  expect((await review('2027-12-20')).habits).toHaveLength(64);
}, 60_000);
