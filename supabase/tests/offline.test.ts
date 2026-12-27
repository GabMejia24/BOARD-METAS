// Stage 7: marks sent late from an offline device.
// 2027: March 1, 8, 15 and 22 are Mondays.
import { beforeEach, describe, expect, it } from 'vitest';
import { fails, insert, run, useDb, USER_A, USER_B } from './helpers';

const a = { user: USER_A };
const b = { user: USER_B };
const ZONE = 'America/Santo_Domingo';
const DAY = 86_400;

const context = useDb(async (db) => {
  await db.query('insert into auth.users (id) values ($1), ($2)', [USER_A, USER_B]);
  // A clock the tests move without redefining the function each time.
  await db.exec(`create or replace function public.app_now() returns timestamptz
    language sql stable set search_path = '' as $$ select current_setting('test.now')::timestamptz $$`);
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
  const action = {
    user_id: USER_A,
    plan_id: plan,
    area_id: area,
    kind: 'habit',
    icon: 'run',
    starts_on: '2027-01-01',
  };
  const habits: string[] = [];
  for (const position of [1, 2]) {
    const id = await insert(db, 'actions', { ...action, position, title: `Hábito ${position}` });
    await insert(db, 'habit_schedules', {
      user_id: USER_A,
      plan_id: plan,
      action_id: id,
      mode: 'times',
      times: 3,
      effective_from: '2027-01-01',
    });
    habits.push(id);
  }
  return { plan, area, habit: habits[0]!, other: habits[1]! };
});

const db = () => context().db;
const data = () => context().data;

let now = '';
async function setNow(at: string): Promise<void> {
  now = at;
  await db().query("select set_config('test.now', $1, false)", [at]);
}
/** A time of the plan's zone, noon unless said otherwise. */
const at = (date: string, time = '12:00') => `${date}T${time}:00-04:00`;
const today = (date: string, time?: string) => setNow(at(date, time));
/** Seconds from that touch until now. */
const since = (touch: string) => (Date.parse(now) - Date.parse(touch)) / 1000;
const op = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`;

beforeEach(() => today('2027-03-10')); // A Wednesday.

const placeholders = (params: unknown[]) => params.map((_, i) => `$${i + 1}`).join(', ');
async function perform(fn: string, params: unknown[], actor = a): Promise<void> {
  await run(db(), actor, `select public.${fn}(${placeholders(params)})`, params);
}
async function rejects(fn: string, params: unknown[], error: string, actor = a): Promise<void> {
  await fails(db(), actor, `select public.${fn}(${placeholders(params)})`, params, 'P0001', error);
}
async function query<R = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<R[]> {
  return (await db().query<R>(sql, params)).rows;
}

interface Touch {
  id: number;
  date: string;
  marked?: boolean;
  /** Moment of the touch; by default, now. */
  touch?: string;
  after?: number;
  habit?: string;
}
const params = (t: Touch) => [
  op(t.id),
  t.habit ?? data().habit,
  t.date,
  t.marked ?? true,
  t.touch ? since(t.touch) : 0,
  t.after === undefined ? null : op(t.after),
];
async function sync(t: Touch): Promise<string> {
  const { rows } = await run<{ v: string }>(db(), a, 'select public.sync_mark($1, $2, $3, $4, $5, $6) as v', params(t));
  return rows[0]!.v;
}
const refused = (t: Touch, error: string) => rejects('sync_mark', params(t), error);

const marked = async (habit = data().habit) =>
  (
    await query<{ d: string }>('select log_date::text as d from public.habit_logs where action_id = $1 order by 1', [
      habit,
    ])
  ).map((row) => row.d);

/** Everything a rejected call could leave behind. */
const trace = () =>
  query(
    `select 'log' as t, to_jsonb(l)::text as r from public.habit_logs l
     union all select 'change', to_jsonb(c)::text from public.habit_mark_changes c
     union all select 'op', to_jsonb(o)::text from public.processed_ops o order by 1, 2`,
  );

describe('sync_mark', () => {
  it('marks at the moment of the touch, and unmarks', async () => {
    const touch = at('2027-03-09', '22:00');
    expect(await sync({ id: 1, date: '2027-03-09', touch })).toBe('applied');
    expect(await query('select log_date::text as d, marked_at = $1 as stamped from public.habit_logs', [touch])).toEqual(
      [{ d: '2027-03-09', stamped: true }],
    );
    expect(await sync({ id: 2, date: '2027-03-09', marked: false })).toBe('applied');
    expect(await marked()).toEqual([]);
  });

  it('is applied when it already was so', async () => {
    expect(await sync({ id: 1, date: '2027-03-09', marked: false })).toBe('applied');
    await perform('mark_habit', [data().habit, '2027-03-10']);
    expect(await sync({ id: 2, date: '2027-03-10' })).toBe('applied');
    expect(await marked()).toEqual(['2027-03-10']);
  });

  it.each([null, -1, 'NaN', 'Infinity', '-Infinity'])('refuses %s seconds ago', async (seconds) => {
    await rejects('sync_mark', [op(1), data().habit, '2027-03-10', true, seconds], 'invalid_moment');
    expect(await trace()).toEqual([]);
  });

  it('refuses a call without operation or value', async () => {
    await rejects('sync_mark', [null, data().habit, '2027-03-10', true, 0], 'invalid_request');
    await rejects('sync_mark', [op(1), data().habit, '2027-03-10', null, 0], 'invalid_request');
    await rejects('sync_mark', [op(1), data().habit, null, true, 0], 'day_not_open');
  });

  it('takes 14 days and not a second more', async () => {
    const touch = now;
    await today('2027-03-24');
    await refused({ id: 1, date: '2027-03-10', touch: at('2027-03-10', '11:59') }, 'mark_too_old');
    await rejects('sync_mark', [op(1), data().habit, '2027-03-10', true, 14 * DAY + 0.001], 'mark_too_old');
    expect(await sync({ id: 1, date: '2027-03-10', touch })).toBe('applied');
  });

  it('judges the date as of the touch', async () => {
    // Sunday night, sent on Tuesday of the following week: day, week and more have changed.
    const sunday = at('2027-03-07', '23:59');
    await refused({ id: 1, date: '2027-03-05', touch: sunday }, 'day_not_open');
    await refused({ id: 1, date: '2027-03-08', touch: sunday }, 'day_not_open');
    await refused({ id: 1, date: '2027-03-07', touch: at('2027-03-09') }, 'day_not_open');
    expect(await sync({ id: 1, date: '2027-03-07', touch: sunday })).toBe('applied');
    expect(await sync({ id: 2, date: '2027-03-06', touch: sunday })).toBe('applied');
    // Across the change of month.
    expect(await sync({ id: 3, date: '2027-02-28', touch: at('2027-03-01') })).toBe('applied');
    expect(await marked()).toEqual(['2027-02-28', '2027-03-06', '2027-03-07']);
  });

  it('takes December 31 sent in January, while the year is open', async () => {
    await today('2028-01-09');
    await refused({ id: 1, date: '2027-12-31', touch: at('2028-01-02') }, 'day_not_open');
    await refused({ id: 1, date: '2028-01-01', touch: at('2028-01-01') }, 'day_not_open');
    expect(await sync({ id: 1, date: '2027-12-31', touch: at('2028-01-01', '23:59') })).toBe('applied');
    expect(await sync({ id: 2, date: '2027-12-30', touch: at('2027-12-31') })).toBe('applied');
    // Two marks and the bonus of the last week, both arrived late.
    await perform('close_year', [data().plan, 40]);
    await refused({ id: 3, date: '2027-12-31', touch: at('2028-01-01') }, 'plan_closed');
    // A repeat of what was applied before closing still gets its answer.
    expect(await sync({ id: 1, date: '2027-12-31', touch: at('2028-01-01', '23:59') })).toBe('applied');
  });

  it('takes the initial load only from the days it was open', async () => {
    await query("update public.year_plans set activated_at = $1 where id = $2", [at('2027-01-10'), data().plan]);
    await today('2027-01-20');
    await refused({ id: 1, date: '2027-01-02', touch: at('2027-01-12') }, 'day_not_open');
    // Nothing could be touched before there was an active plan.
    await refused({ id: 1, date: '2027-01-08', touch: at('2027-01-09') }, 'day_not_open');
    expect(await sync({ id: 1, date: '2027-01-02', touch: at('2027-01-11') })).toBe('applied');
    expect(await marked()).toEqual(['2027-01-02']);
  });

  it('keeps the rules of the frequency', async () => {
    await query("update public.habit_schedules set mode = 'days', times = null, weekdays = '{1,3}' where action_id = $1", [
      data().habit,
    ]);
    await refused({ id: 1, date: '2027-03-09' }, 'day_not_scheduled');
    // A change made after the touch starts the next Monday: that week keeps the old one.
    await perform('set_habit_frequency', [data().habit, 'days', [2], null, '2027-03-15']);
    await today('2027-03-16');
    expect(await sync({ id: 1, date: '2027-03-10', touch: at('2027-03-10') })).toBe('applied');
    await refused({ id: 2, date: '2027-03-15' }, 'day_not_scheduled');
  });

  it('keeps the pauses, also those made after the touch', async () => {
    const touch = now;
    await today('2027-03-10', '18:00');
    await perform('pause_habit', [data().habit, null]);
    await refused({ id: 1, date: '2027-03-10', touch }, 'habit_paused');
    expect(await sync({ id: 2, date: '2027-03-09', touch })).toBe('applied');
    // Unmarking a paused day is allowed, as with unmark_habit.
    expect(await sync({ id: 3, date: '2027-03-09', marked: false, touch })).toBe('applied');
  });

  it('takes a day before the archive day from a touch made before archiving', async () => {
    await today('2027-03-10', '07:00');
    await perform('mark_habit', [data().other, '2027-03-09']);
    const touch = at('2027-03-10', '08:00');
    await today('2027-03-10', '12:00');
    await perform('archive_action', [data().habit]);
    await perform('archive_action', [data().other]);
    await today('2027-03-12');
    expect(await sync({ id: 1, date: '2027-03-09', touch })).toBe('applied');
    expect(await sync({ id: 2, date: '2027-03-09', marked: false, touch, habit: data().other })).toBe('applied');
    await refused({ id: 3, date: '2027-03-10', touch }, 'action_archived');
    await refused({ id: 3, date: '2027-03-09', marked: false, touch: at('2027-03-10', '13:00') }, 'action_archived');
    expect(await marked()).toEqual(['2027-03-09']);
    expect(await marked(data().other)).toEqual([]);
    // Restored: the days it was away stay closed.
    await perform('restore_action', [data().habit, data().area, 1]);
    await refused({ id: 3, date: '2027-03-11', touch: at('2027-03-11') }, 'day_not_open');
  });

  it('does not unmark points already spent, and leaves no trace', async () => {
    expect(await sync({ id: 1, date: '2027-03-09' })).toBe('applied');
    const reward = await insert(db(), 'rewards', {
      user_id: USER_A,
      plan_id: data().plan,
      name: 'Cine',
      icon: 'film',
      cost: 10,
    });
    await perform('redeem_reward', [reward, 10, op(900)]);
    const before = await trace();
    await refused({ id: 2, date: '2027-03-09', marked: false }, 'points_spent');
    expect(await trace()).toEqual(before);
    // The identifier of a redemption is not one of a mark.
    await refused({ id: 900, date: '2027-03-09' }, 'op_reused');
  });

  it('is only for the own habits of a signed-in user', async () => {
    const call = 'select public.sync_mark($1, $2, $3, $4, $5)';
    const values = [op(1), data().habit, '2027-03-10', true, 0];
    await rejects('sync_mark', values, 'not_found', b);
    await fails(db(), 'no_session', call, values, 'P0001', 'not_found');
    await fails(db(), 'anon', call, values, '42501', 'permission denied');
    await sync({ id: 1, date: '2027-03-10' });
    // The same identifier in another account says nothing about it.
    await rejects('sync_mark', values, 'not_found', b);
  });

  it('needs an active year', async () => {
    await query("update public.year_plans set status = 'preparation' where id = $1", [data().plan]);
    await refused({ id: 1, date: '2027-03-10' }, 'plan_not_active');
  });
});

describe('the same operation again', () => {
  it('answers the same and applies nothing, even after the mark changed', async () => {
    const first = { id: 1, date: '2027-03-09', touch: now };
    expect(await sync(first)).toBe('applied');
    await today('2027-03-10', '13:00');
    expect(await sync({ id: 2, date: '2027-03-09', marked: false })).toBe('applied');
    await today('2027-04-20');
    // Past the 14 days too.
    expect(await sync(first)).toBe('applied');
    expect(await marked()).toEqual([]);
  });

  it('cannot be reused for something else', async () => {
    await sync({ id: 1, date: '2027-03-09' });
    await refused({ id: 1, date: '2027-03-10' }, 'op_reused');
    await refused({ id: 1, date: '2027-03-09', marked: false }, 'op_reused');
    await refused({ id: 1, date: '2027-03-09', habit: data().other }, 'op_reused');
  });
});

describe('two devices', () => {
  const early = at('2027-03-10', '08:00');
  const late = at('2027-03-10', '09:00');
  const date = '2027-03-10';

  it.each([true, false])('keeps the latest touch when the earlier one marks=%s', async (value) => {
    // Sent in order.
    expect(await sync({ id: 1, date, marked: value, touch: early })).toBe('applied');
    expect(await sync({ id: 2, date, marked: !value, touch: late })).toBe('applied');
    expect(await marked()).toEqual(value ? [] : [date]);
    // Sent the other way round, on another habit.
    const habit = data().other;
    expect(await sync({ id: 3, date, marked: !value, touch: late, habit })).toBe('applied');
    expect(await sync({ id: 4, date, marked: value, touch: early, habit })).toBe('superseded');
    expect(await marked(habit)).toEqual(value ? [] : [date]);
    // And the answer is repeated.
    expect(await sync({ id: 4, date, marked: value, touch: early, habit })).toBe('superseded');
  });

  it('does not bring back what was unmarked on another', async () => {
    await sync({ id: 1, date, touch: early });
    await sync({ id: 2, date, marked: false, touch: late });
    expect(await sync({ id: 3, date, touch: early })).toBe('superseded');
    expect(await sync({ id: 1, date, touch: early })).toBe('applied');
    expect(await marked()).toEqual([]);
  });

  it('remembers a later touch that changed nothing', async () => {
    expect(await sync({ id: 1, date, marked: false, touch: late })).toBe('applied');
    expect(await sync({ id: 2, date, touch: early })).toBe('superseded');
  });

  it('counts mark_habit and unmark_habit as touches of now', async () => {
    await today('2027-03-10', '09:00');
    await perform('mark_habit', [data().habit, date]);
    await perform('unmark_habit', [data().habit, date]);
    expect(await sync({ id: 1, date, touch: early })).toBe('superseded');
    expect(await sync({ id: 2, date })).toBe('applied');
    // Also when they change nothing: the stale screen still said what was wanted.
    await today('2027-03-10', '11:00');
    await perform('mark_habit', [data().habit, date]);
    expect(await sync({ id: 3, date, marked: false, touch: at('2027-03-10', '10:00') })).toBe('superseded');
    await perform('unmark_habit', [data().other, date]);
    expect(await sync({ id: 4, date, touch: at('2027-03-10', '10:00'), habit: data().other })).toBe('superseded');
  });

  it('records nothing for a day that unmark_habit could not change', async () => {
    await perform('unmark_habit', [data().habit, '2027-01-01']);
    await perform('unmark_habit', [data().habit, '2031-01-01']);
    expect(await trace()).toEqual([]);
  });

  it('applies the next touch of the same device whatever the network did', async () => {
    // The first request was slower, so its moment looks later than it was.
    expect(await sync({ id: 1, date, touch: late })).toBe('applied');
    expect(await sync({ id: 2, date, marked: false, touch: early, after: 1 })).toBe('applied');
    expect(await marked()).toEqual([]);
    // The moment kept does not go back.
    expect(await sync({ id: 3, date, touch: at('2027-03-10', '08:30') })).toBe('superseded');
    // p_after of something that is no longer the last change does not force it.
    expect(await sync({ id: 4, date, touch: early, after: 1 })).toBe('superseded');
  });
});

it('keeps the newest touch whatever the order of arrival (fixed seed)', async () => {
  let seed = 20270310;
  const random = (n: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };
  const start = Date.parse(at('2027-03-10', '00:00'));
  const iso = (ms: number) => new Date(ms).toISOString();
  const dates = ['2027-03-09', '2027-03-10'];
  const habits = [data().habit, data().other];

  for (let round = 0; round < 12; round++) {
    await db().exec('delete from public.habit_logs; delete from public.habit_mark_changes; delete from public.processed_ops');
    const last: Record<string, number> = {};
    // Touches in one day, so that both dates are open at every one of them.
    const touches = Array.from({ length: 14 }, (_, i) => {
      const device = random(3);
      const key = `${random(2)}:${random(2)}`;
      const after = last[`${device}:${key}`];
      last[`${device}:${key}`] = round * 100 + i;
      const [h, d] = key.split(':').map(Number);
      const touched = start + i * 3600_000 + random(3000) * 1000;
      // The published app marks online: its touch arrives at once.
      const online = device === 2 && random(3) === 0;
      const delay = online ? 0 : [0, 0, 60, 7200, 40_000, 3 * DAY, 10 * DAY][random(7)]!;
      return {
        id: round * 100 + i,
        habit: habits[h!]!,
        date: dates[d!]!,
        key,
        marked: random(2) === 0,
        after: random(2) === 0 ? after : undefined,
        online,
        touched,
        sent: touched + delay * 1000,
      };
    });
    const model: Record<string, { touched: number; marked: boolean }> = {};
    const sent: typeof touches = [];
    for (const t of [...touches].sort((x, y) => x.sent - y.sent || x.touched - y.touched)) {
      await setNow(iso(t.sent));
      const newer = (model[t.key]?.touched ?? 0) > t.touched;
      if (!newer) model[t.key] = { touched: t.touched, marked: t.marked };
      // The published app only reaches the two open days.
      if (t.online && t.date >= '2027-03-09' && t.sent < start + DAY * 1000) {
        await perform(t.marked ? 'mark_habit' : 'unmark_habit', [t.habit, t.date]);
      } else {
        const answer = await sync({ ...t, touch: iso(t.touched) });
        expect(answer, `round ${round}, op ${t.id}`).toBe(newer ? 'superseded' : 'applied');
        sent.push(t);
      }
      // A retry of something already sent changes nothing.
      if (sent.length && random(4) === 0) {
        const again = sent[random(sent.length)]!;
        await sync({ ...again, touch: iso(again.touched) });
      }
    }
    for (const [h, habit] of habits.entries()) {
      expect(await marked(habit), `round ${round}, habit ${h}`).toEqual(
        dates.filter((_, d) => model[`${h}:${d}`]?.marked),
      );
    }
  }
}, 30_000);

it('deletes an action that only ever had marks undone', async () => {
  await sync({ id: 1, date: '2027-03-10' });
  await rejects('delete_unused_action', [data().habit], 'action_has_history');
  await sync({ id: 2, date: '2027-03-10', marked: false });
  await perform('delete_unused_action', [data().habit]);
  expect(await query('select 1 from public.habit_mark_changes')).toEqual([]);
  await refused({ id: 3, date: '2027-03-10' }, 'not_found');
});
