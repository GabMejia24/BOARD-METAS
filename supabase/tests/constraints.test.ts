import { describe, expect, it } from 'vitest';
import { fails, insert, run, seedAccounts, seedYear, useDb, USER_A } from './helpers';

const context = useDb(async (db) => {
  const { a } = await seedAccounts(db);
  return { y2027: a, y2028: await seedYear(db, USER_A, 2028) };
});
const a = { user: USER_A };

const ACTION = `insert into public.actions
  (user_id, plan_id, area_id, position, kind, title, icon, starts_on, due_on, size, completed_on, points_awarded)
  values ((select user_id from public.year_plans where id = $1), $1, $2, $3, $4, 'X', 'x', '2027-01-01', $5, $6, $7, $8)`;

const action = (
  { kind = 'habit', position = 5, due = null, size = null, done = null, points = null } = {} as {
    kind?: string;
    position?: number;
    due?: string | null;
    size?: string | null;
    done?: string | null;
    points?: number | null;
  },
) => {
  const { y2027 } = context().data;
  return [y2027.plan, y2027.area, position, kind, due, size, done, points];
};

const objective = { kind: 'objective', due: '2027-12-31', size: 'medium' };

async function violates(sql: string, params: unknown[], constraint: string, code = '23514') {
  await fails(context().db, 'superuser', sql, params, code, constraint);
}

describe('action kinds', () => {
  it.each([
    ['due date', { due: '2027-05-01' }],
    ['size', { size: 'small' }],
    ['completion', { done: '2027-05-01', points: 50 }],
  ])('a habit has no %s', async (_, values) => {
    await violates(ACTION, action(values), 'actions_kind_fields');
  });

  it.each([
    ['due date', { ...objective, due: null }],
    ['size', { ...objective, size: null }],
  ])('an objective needs a %s', async (_, values) => {
    await violates(ACTION, action(values), 'actions_kind_fields');
  });

  it('completion date and points go together', async () => {
    await violates(ACTION, action({ ...objective, done: '2027-05-01' }), 'actions_completion');
    await violates(ACTION, action({ ...objective, points: 50 }), 'actions_completion');
  });

  it.each(['2026-12-31', '2028-01-01'])('rejects the due date %s, outside the plan year', async (due) => {
    await violates(ACTION, action({ ...objective, due }), 'due_on_outside_plan_year', 'P0001');
    await fails(
      context().db,
      a,
      'update public.actions set due_on = $1 where id = $2',
      [due, context().data.y2027.objective],
      'P0001',
      'due_on_outside_plan_year',
    );
  });

  it('accepts the last day of the year', async () => {
    await context().db.query(ACTION, action(objective));
  });

  it('habit tables only take habits and steps only objectives', async () => {
    const { plan, habit, objective: goal } = context().data.y2027;
    await violates(
      `insert into public.habit_schedules (user_id, plan_id, action_id, mode, times, effective_from)
       values ($1, $2, $3, 'times', 1, '2027-03-01')`,
      [USER_A, plan, goal],
      'wrong_action_kind',
      'P0001',
    );
    await violates(
      `insert into public.habit_pauses (user_id, plan_id, action_id, starts_on, ends_on)
       values ($1, $2, $3, '2027-03-01', '2027-03-02')`,
      [USER_A, plan, goal],
      'wrong_action_kind',
      'P0001',
    );
    await violates(
      `insert into public.habit_logs (user_id, plan_id, action_id, log_date, marked_at)
       values ($1, $2, $3, '2027-03-01', now())`,
      [USER_A, plan, goal],
      'wrong_action_kind',
      'P0001',
    );
    await violates('update public.habit_logs set action_id = $1 where plan_id = $2', [goal, plan], 'wrong_action_kind', 'P0001');
    await violates(
      `insert into public.objective_steps (user_id, plan_id, action_id, position, title)
       values ($1, $2, $3, 2, 'X')`,
      [USER_A, plan, habit],
      'wrong_action_kind',
      'P0001',
    );
  });
});

describe('immutable columns', () => {
  it.each([
    ["update public.actions set kind = 'objective', due_on = '2027-02-01', size = 'small' where id = $1", 'habit'],
    ['update public.actions set user_id = gen_random_uuid() where id = $1', 'habit'],
  ] as const)('%s', async (sql, key) => {
    await violates(sql, [context().data.y2027[key]], 'immutable_column', 'P0001');
  });

  it('plan_id does not change, nor the year of a plan', async () => {
    const { y2027, y2028 } = context().data;
    await violates('update public.rewards set plan_id = $1 where id = $2', [y2028.plan, y2027.reward], 'immutable_column', 'P0001');
    await violates('update public.year_plans set year = 2030 where id = $1', [y2027.plan], 'immutable_column', 'P0001');
  });
});

describe('years do not mix', () => {
  it('a 2028 redemption cannot point at a 2027 reward', async () => {
    const { y2027, y2028 } = context().data;
    await violates(
      `insert into public.redemptions (user_id, plan_id, reward_id, reward_name, cost)
       values ($1, $2, $3, 'X', 1)`,
      [USER_A, y2028.plan, y2027.reward],
      'redemptions_reward_id_plan_id_fkey',
      '23503',
    );
  });

  it('an action cannot point at an area of another year', async () => {
    const { y2027, y2028 } = context().data;
    await violates(
      ACTION,
      [y2027.plan, y2028.area, 5, 'habit', null, null, null, null],
      'actions_area_id_plan_id_fkey',
      '23503',
    );
  });

  it('nothing in a year is deleted along with its parent', async () => {
    const { db } = context();
    const { rows } = await db.query(
      `select conname from pg_constraint
        where connamespace = 'public'::regnamespace and contype = 'f'
          and confrelid <> 'auth.users'::regclass and (confdeltype <> 'a' or confupdtype <> 'a')
          -- What was claimed for a device goes with it: not a table of the year.
          and conname <> 'reminder_log_device_id_fkey'`,
    );
    expect(rows).toEqual([]);
  });
});

describe('mandala squares', () => {
  it('a square holds one active action; archiving it frees the square', async () => {
    await violates(ACTION, action({ position: 1 }), 'actions_active_square', '23P01');
    const { db, data } = context();
    await db.query('update public.actions set archived_at = now() where id = $1', [data.y2027.habit]);
    await db.query(ACTION, action({ position: 1 }));
  });

  it.each([0, 9])('has no position %i', async (position) => {
    await violates(ACTION, action({ position }), 'actions_position_check');
    await violates(
      "insert into public.areas (user_id, plan_id, position, name, icon) values ($1, $2, $3, 'X', 'x')",
      [USER_A, context().data.y2027.plan, position],
      'areas_position_check',
    );
  });
});

describe('habit schedules', () => {
  const schedule = (mode: string, weekdays: string | null, times: number | null) =>
    [
      `insert into public.habit_schedules (user_id, plan_id, action_id, mode, weekdays, times, effective_from)
       values ($1, $2, $3, $4, $5, $6, '2027-03-01')`,
      [USER_A, context().data.y2027.plan, context().data.y2027.habit, mode, weekdays, times],
    ] as const;

  it.each(['{1,1}', '{}', '{0}', '{8}', '{1,NULL}', '{{1,2},{3,4}}'])('rejects the weekdays %s', async (days) => {
    const [sql, params] = schedule('days', days, null);
    await violates(sql, [...params], 'habit_schedules_mode_fields');
  });

  it.each([
    ['days', null, null],
    ['days', '{1}', 2],
    ['times', null, null],
    ['times', null, 0],
    ['times', null, 7],
    ['times', '{1}', 2],
  ])('rejects mode %s with weekdays %s and times %s', async (mode, weekdays, times) => {
    const [sql, params] = schedule(mode, weekdays, times);
    await violates(sql, [...params], 'habit_schedules_mode_fields');
  });

  it('accepts every day of the week', async () => {
    const [sql, params] = schedule('days', '{7,1,2,3,4,5,6}', null);
    await context().db.query(sql, [...params]);
  });
});

describe('other limits', () => {
  it('a review starts on a Monday and is unique per week', async () => {
    const sql = 'insert into public.weekly_reviews (user_id, plan_id, week_start) values ($1, $2, $3)';
    const { plan } = context().data.y2027;
    await violates(sql, [USER_A, plan, '2027-02-02'], 'weekly_reviews_week_start_check');
    await violates(sql, [USER_A, plan, '2027-01-04'], 'weekly_reviews_plan_id_week_start_key', '23505');
  });

  it('a pause does not end before it starts', async () => {
    await violates(
      "update public.habit_pauses set ends_on = starts_on - 1 where plan_id = $1",
      [context().data.y2027.plan],
      'habit_pauses_check',
    );
  });

  it.each([
    ["update public.vision set body = repeat('x', 4001)", 'vision_body_check'],
    ["update public.year_plans set central_goal = repeat('x', 201)", 'year_plans_central_goal_check'],
    ['insert into public.year_plans (user_id, year) select user_id, 1999 from public.vision', 'year_plans_year_check'],
    ["update public.areas set name = ''", 'areas_name_check'],
    ["update public.actions set title = repeat('x', 81)", 'actions_title_check'],
    ["update public.objective_steps set title = repeat('x', 121)", 'objective_steps_title_check'],
    ['update public.objective_steps set position = 0', 'objective_steps_position_check'],
    ["update public.rewards set name = repeat('x', 81)", 'rewards_name_check'],
    ['update public.rewards set cost = 0', 'rewards_cost_check'],
    ['update public.redemptions set cost = 0', 'redemptions_cost_check'],
    ["update public.weekly_reviews set worked = repeat('x', 2001)", 'weekly_reviews_worked_check'],
    ['update public.year_plans set starts_on = null', 'year_plans_started'],
    ['update public.year_plans set timezone = null', 'year_plans_started'],
    ['update public.year_plans set closed_at = now()', 'year_plans_closed_at'],
    ["update public.year_plans set status = 'closed'", 'year_plans_closed_at'],
  ])('%s', async (sql, constraint) => {
    await violates(sql, [], constraint);
  });

  it('one plan per year and account', async () => {
    await violates(
      'insert into public.year_plans (user_id, year) values ($1, 2027)',
      [USER_A],
      'year_plans_user_id_year_key',
      '23505',
    );
  });
});

describe('time zone', () => {
  it.each(['Bogus/Zone', 'UTC+4', ''])('rejects "%s" on insert and on change', async (zone) => {
    const { data } = context();
    await violates('insert into public.year_plans (user_id, year, timezone) values ($1, 2030, $2)', [USER_A, zone], 'invalid_timezone', 'P0001');
    await violates('update public.year_plans set timezone = $1 where id = $2', [zone, data.y2027.plan], 'invalid_timezone', 'P0001');
  });

  it('may be missing while the plan is in preparation', async () => {
    const { db } = context();
    const id = await insert(db, 'year_plans', { user_id: USER_A, year: 2030 });
    const { rows } = await run(db, a, 'select timezone, central_goal from public.year_plans where id = $1', [id]);
    expect(rows).toEqual([{ timezone: null, central_goal: '' }]);
  });
});

describe('dates are finite', () => {
  it('in every date and timestamp column of public', async () => {
    const { db } = context();
    const { rows: columns } = await db.query<{ t: string; c: string }>(
      `select table_name as t, column_name as c from information_schema.columns
        where table_schema = 'public' and (data_type = 'date' or data_type like 'timestamp%')
        order by 1, 2`,
    );
    expect(columns.length).toBeGreaterThanOrEqual(17);
    // Leave only the finiteness checks, so no other rule can reject the value first.
    const { rows: others } = await db.query<{ t: string; n: string }>(
      `select conrelid::regclass::text as t, conname as n from pg_constraint
        where connamespace = 'public'::regnamespace and contype = 'c' and conname not like '%\\_finite'`,
    );
    for (const { t, n } of others) await db.exec(`alter table public.${t} drop constraint ${n}`);
    for (const t of new Set(columns.map((column) => column.t))) {
      await db.exec(`alter table public.${t} disable trigger user`);
    }
    for (const { t, c } of columns) {
      for (const value of ['infinity', '-infinity']) {
        await violates(`update public.${t} set "${c}" = '${value}'`, [], `${t}_${c}_finite`);
      }
    }
  });

  it.each(['infinity', '-infinity'])('a client cannot send %s', async (value) => {
    const { db, data } = context();
    await fails(
      db,
      a,
      'update public.actions set due_on = $1 where id = $2',
      [value, data.y2027.objective],
      'P0001',
      'due_on_outside_plan_year',
    );
    await fails(
      db,
      a,
      'insert into public.weekly_reviews (plan_id, week_start) values ($1, $2)',
      [data.y2027.plan, value],
      'P0001',
      'week_outside_plan_year',
    );
  });
});

describe('dates belong to the plan year', () => {
  const REVIEW = 'insert into public.weekly_reviews (plan_id, week_start) values ($1, $2)';

  it.each(['2026-12-28', '2027-12-27'])('accepts the review week %s', async (week) => {
    const { db, data } = context();
    await db.query('delete from public.weekly_reviews where plan_id = $1', [data.y2027.plan]);
    await run(db, a, REVIEW, [data.y2027.plan, week]);
  });

  it.each(['2026-12-21', '2028-01-03'])('rejects the review week %s', async (week) => {
    const { db, data } = context();
    await fails(db, a, REVIEW, [data.y2027.plan, week], 'P0001', 'week_outside_plan_year');
  });

  const insertAction = (kind: 'habit' | 'objective', startsOn: string, due: string | null) => {
    const { plan, area } = context().data.y2027;
    return [
      `insert into public.actions (user_id, plan_id, area_id, position, kind, title, icon, starts_on, due_on, size)
       values ($7, $1, $2, 6, $3, 'X', 'x', $4, $5, $6)`,
      [plan, area, kind, startsOn, due, due && 'small', USER_A],
    ] as const;
  };

  it.each([
    ['habit', '2027-01-01', null],
    ['habit', '2027-12-31', null],
    ['objective', '2026-01-01', '2027-06-30'],
    ['objective', '2027-06-30', '2027-06-30'],
  ] as const)('accepts a %s starting %s', async (kind, startsOn, due) => {
    const [sql, params] = insertAction(kind, startsOn, due);
    await run(context().db, 'superuser', sql, [...params]);
  });

  it.each([
    ['habit', '2026-12-31', null, 'starts_on_outside_plan_year'],
    ['habit', '2028-01-01', null, 'starts_on_outside_plan_year'],
    ['objective', '2025-12-31', '2027-06-30', 'starts_on_too_early'],
    ['objective', '2027-07-01', '2027-06-30', 'due_on_before_starts_on'],
  ] as const)('rejects a %s starting %s', async (kind, startsOn, due, error) => {
    const [sql, params] = insertAction(kind, startsOn, due);
    await fails(context().db, 'superuser', sql, [...params], 'P0001', error);
  });

  it('cannot move a due date before the start', async () => {
    const { db } = context();
    const [sql, params] = insertAction('objective', '2027-03-01', '2027-06-30');
    await run(db, 'superuser', sql, [...params]);
    await fails(
      db,
      a,
      "update public.actions set due_on = '2027-02-28' where position = 6",
      [],
      'P0001',
      'due_on_before_starts_on',
    );
  });

  it.each([
    ['habit_logs', 'log_date'],
    ['habit_schedules', 'effective_from'],
    ['habit_pauses', 'starts_on'],
    ['habit_pauses', 'ends_on'],
  ])('%s.%s stays inside the year', async (table, column) => {
    const { plan } = context().data.y2027;
    // The other end of a pause moves along, so that only the year rule is at stake.
    const set = (value: string) =>
      table === 'habit_pauses'
        ? `starts_on = '${column === 'starts_on' ? value : '2027-02-01'}', ends_on = '${column === 'ends_on' ? value : '2027-12-31'}'`
        : `${column} = '${value}'`;
    const update = (value: string) => `update public.${table} set ${set(value)} where plan_id = $1`;
    for (const outside of ['2026-12-31', '2028-01-01']) {
      await violates(update(outside), [plan], `${column}_outside_plan_year`, 'P0001');
    }
    for (const inside of column === 'ends_on' ? ['2027-02-01', '2027-12-31'] : ['2027-01-01', '2027-12-31']) {
      await context().db.query(update(inside), [plan]);
    }
  });
});

describe('start of the plan', () => {
  const update = 'update public.year_plans set starts_on = $1 where id = $2';

  it.each(['2026-12-31', '2028-01-01'])('cannot be %s, outside the plan year', async (date) => {
    const { plan } = context().data.y2027;
    await violates(update, [date, plan], 'starts_on_outside_plan_year', 'P0001');
    await violates(
      "insert into public.year_plans (user_id, year, starts_on) values ($1, 2030, $2)",
      [USER_A, date],
      'starts_on_outside_plan_year',
      'P0001',
    );
  });

  it.each(['2027-01-01', '2027-12-31'])('can be %s', async (date) => {
    await context().db.query(update, [date, context().data.y2027.plan]);
  });
});
