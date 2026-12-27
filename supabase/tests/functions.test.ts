import { beforeEach, describe, expect, it } from 'vitest';
import { fails, insert, run, useDb, USER_A, USER_B } from './helpers';

const a = { user: USER_A };
const b = { user: USER_B };
const ZONE = 'America/Santo_Domingo';

const context = useDb(async (db) => {
  await db.query('insert into auth.users (id) values ($1), ($2)', [USER_A, USER_B]);
  const plan = await insert(db, 'year_plans', { user_id: USER_A, year: 2027, central_goal: 'Meta', timezone: ZONE });
  const own = { user_id: USER_A, plan_id: plan };
  const area = await insert(db, 'areas', { ...own, position: 1, name: 'Salud', icon: 'heart' });
  const area2 = await insert(db, 'areas', { ...own, position: 2, name: 'Hogar', icon: 'home' });
  const action = { ...own, area_id: area, icon: 'run', starts_on: '2027-01-01' };
  const habit = await insert(db, 'actions', { ...action, position: 1, kind: 'habit', title: 'Correr' });
  await insert(db, 'habit_schedules', { ...own, action_id: habit, mode: 'times', times: 3, effective_from: '2027-01-01' });
  const objective = await insert(db, 'actions', {
    ...action,
    position: 2,
    kind: 'objective',
    title: 'Chequeo',
    due_on: '2027-06-30',
    size: 'small',
  });
  const step = await insert(db, 'objective_steps', { ...own, action_id: objective, position: 1, title: 'Uno' });
  const step2 = await insert(db, 'objective_steps', { ...own, action_id: objective, position: 2, title: 'Dos' });
  const reward = await insert(db, 'rewards', { ...own, name: 'Cine', icon: 'film', cost: 300 });

  const otherPlan = await insert(db, 'year_plans', { user_id: USER_B, year: 2027, timezone: ZONE });
  const otherArea = await insert(db, 'areas', {
    user_id: USER_B,
    plan_id: otherPlan,
    position: 1,
    name: 'B',
    icon: 'x',
  });
  return { plan, area, area2, habit, objective, step, step2, reward, otherPlan, otherArea };
});

const data = () => context().data;

async function setNow(at: string): Promise<void> {
  await context().db.exec(
    `create or replace function public.app_now() returns timestamptz
     language sql stable set search_path = '' as $$ select '${at}'::timestamptz $$`,
  );
}
/** Noon in the plan's zone. */
const today = (date: string) => setNow(`${date}T12:00:00-04:00`);

beforeEach(() => today('2027-03-10')); // A Wednesday.

async function call<T = unknown>(fn: string, params: unknown[], actor = a): Promise<T> {
  const args = params.map((_, i) => `$${i + 1}`).join(', ');
  const { rows } = await run<{ v: T }>(context().db, actor, `select to_jsonb(public.${fn}(${args})) as v`, params);
  return rows[0]!.v;
}
/** For void functions. */
async function perform(fn: string, params: unknown[]): Promise<void> {
  const args = params.map((_, i) => `$${i + 1}`).join(', ');
  await run(context().db, a, `select public.${fn}(${args})`, params);
}
async function rejects(fn: string, params: unknown[], error: string, actor = a): Promise<void> {
  const args = params.map((_, i) => `$${i + 1}`).join(', ');
  await fails(context().db, actor, `select public.${fn}(${args})`, params, 'P0001', error);
}
async function query<R = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<R[]> {
  return (await context().db.query<R>(sql, params)).rows;
}

const actionRow = async (id: string) =>
  (
    await query<{ area_id: string; position: number; archived: boolean; starts_on: string }>(
      'select area_id, position, archived_at is not null as archived, starts_on::text from public.actions where id = $1',
      [id],
    )
  )[0];
const schedules = (id: string) =>
  query<{ mode: string; times: number | null; weekdays: number[] | null; from: string }>(
    `select mode, times, weekdays, effective_from::text as "from" from public.habit_schedules
      where action_id = $1 order by effective_from`,
    [id],
  );
const activate = () =>
  query("update public.year_plans set status = 'active', starts_on = '2027-01-01' where id = $1", [data().plan]);
const close = () =>
  query(
    `update public.year_plans set status = 'closed', closed_at = now(), starts_on = '2027-01-01' where id = $1`,
    [data().plan],
  );
const habitArgs = (area: string, position: number) => [area, position, 'Leer', 'book', 'days', '{1,3}', null];
const objectiveArgs = (area: string, position: number) => [
  area,
  position,
  'Curso',
  'book',
  '2027-09-30',
  'medium',
  '{Primero,Segundo}',
];

/** Every function that takes the id of a row, with arguments that would otherwise work. */
const BY_ROW: [string, () => unknown[]][] = [
  ['activate_year', () => [data().plan, ZONE, false]],
  ['create_habit', () => habitArgs(data().area, 5)],
  ['create_objective', () => objectiveArgs(data().area, 5)],
  ['frequency_change_date', () => [data().habit]],
  ['set_habit_frequency', () => [data().habit, 'times', null, 2, '2027-03-15']],
  ['move_action', () => [data().habit, data().area, 5, null]],
  ['move_area', () => [data().area, 5, null]],
  ['reorder_steps', () => [data().objective, `{${data().step2},${data().step}}`]],
  ['archive_action', () => [data().habit]],
  ['restore_action', () => [data().habit, data().area, 5]],
  ['delete_unused_action', () => [data().habit]],
  ['remove_area', () => [data().area]],
  ['restore_area', () => [data().area, 5]],
];

describe.each(BY_ROW)('%s', (fn, args) => {
  it('does not work on the rows of another account', async () => {
    await rejects(fn, args(), 'not_found', b);
  });

  it('does not work without a session', async () => {
    const list = args().map((_, i) => `$${i + 1}`);
    await fails(context().db, 'no_session', `select public.${fn}(${list.join(', ')})`, args(), 'P0001', 'not_found');
    await fails(context().db, 'anon', `select public.${fn}(${list.join(', ')})`, args(), '42501', 'permission denied');
  });

  it('does not work on a closed year', async () => {
    await close();
    await rejects(fn, args(), 'plan_closed');
  });
});

describe('start_plan', () => {
  it('creates a plan in preparation, and returns the same one afterwards', async () => {
    await close();
    await today('2027-12-20');
    const id = await call<string>('start_plan', [2028, ZONE]);
    expect(await call('start_plan', [2028, 'Europe/Madrid'])).toBe(id);
    expect(await query('select status, timezone, user_id from public.year_plans where id = $1', [id])).toEqual([
      { status: 'preparation', timezone: ZONE, user_id: USER_A },
    ]);
    // An existing year is only looked up, even a closed one.
    expect(await call('start_plan', [2027, ZONE])).toBe(data().plan);
  });

  it('allows one open year, this one or the next', async () => {
    await rejects('start_plan', [2028, ZONE], 'other_year_open');
    await close();
    await rejects('start_plan', [2029, ZONE], 'year_not_available');
    await rejects('start_plan', [2026, ZONE], 'year_not_available');
    await rejects('start_plan', [null, ZONE], 'year_not_available');
    await rejects('start_plan', [2028, 'Mars/Base'], 'invalid_timezone');
    await rejects('start_plan', [2028, null], 'invalid_timezone');
  });

  it('takes the year from the local date', async () => {
    await close();
    await setNow('2028-01-01T02:00:00Z'); // Still 2027 in Santo Domingo.
    expect(await call('start_plan', [2028, ZONE])).toBeTruthy();
  });

  it('needs a session', async () => {
    const sql = "select public.start_plan(2027, 'UTC')";
    await fails(context().db, 'no_session', sql, [], 'P0001', 'not_found');
    await fails(context().db, 'anon', sql, [], '42501', 'permission denied');
  });
});

describe('activate_year', () => {
  it.each([
    ['2026-12-26', false, '2027-01-01'],
    ['2026-12-26', true, '2027-01-01'],
    ['2027-01-01', false, '2027-01-01'],
    ['2027-01-10', false, '2027-01-10'],
    ['2027-01-10', true, '2027-01-01'],
    ['2027-01-31', true, '2027-01-01'],
    ['2027-03-10', false, '2027-03-10'],
    ['2027-12-31', false, '2027-12-31'],
  ])('on %s (from day one: %s) starts on %s', async (date, dayOne, starts) => {
    await today(date);
    expect(await call('activate_year', [data().plan, 'Europe/Madrid', dayOne])).toBe(starts);
    expect(
      await query(
        `select status, timezone, starts_on::text, activated_at = public.app_now() as stamped
           from public.year_plans where id = $1`,
        [data().plan],
      ),
    ).toEqual([{ status: 'active', timezone: 'Europe/Madrid', starts_on: starts, stamped: true }]);
  });

  it('counts from day one only in January, and not after the year', async () => {
    await today('2027-02-01');
    await rejects('activate_year', [data().plan, ZONE, true], 'day_one_not_available');
    await today('2027-03-10');
    await rejects('activate_year', [data().plan, ZONE, true], 'day_one_not_available');
    await today('2028-01-01');
    await rejects('activate_year', [data().plan, ZONE, false], 'year_over');
  });

  it('cannot be done twice, nor with an unknown zone', async () => {
    await rejects('activate_year', [data().plan, 'Nowhere', false], 'invalid_timezone');
    await call('activate_year', [data().plan, ZONE, false]);
    await rejects('activate_year', [data().plan, ZONE, false], 'plan_already_active');
  });

  it.each([
    ['a central goal', "update public.year_plans set central_goal = '  '"],
    ['an active action', 'update public.actions set archived_at = now()'],
    ['an active reward', 'update public.rewards set archived_at = now()'],
  ])('needs %s', async (_, sql) => {
    await query(sql);
    await rejects('activate_year', [data().plan, ZONE, false], 'plan_incomplete');
  });
});

describe('create_habit', () => {
  it.each([
    ['preparation', '2027-03-10', '2027-01-01'],
    ['active', '2027-03-10', '2027-03-10'],
    ['active', '2026-12-26', '2027-01-01'],
  ])('in %s on %s starts on %s, with its first frequency', async (status, date, starts) => {
    if (status === 'active') await activate();
    await today(date);
    const id = await call<string>('create_habit', habitArgs(data().area, 8));
    expect((await actionRow(id))?.starts_on).toBe(starts);
    expect(await schedules(id)).toEqual([{ mode: 'days', times: null, weekdays: [1, 3], from: starts }]);
  });

  it('rejects a taken square, an archived area, a finished year and a bad frequency', async () => {
    await rejects('create_habit', habitArgs(data().area, 1), 'square_taken');
    await fails(
      context().db,
      a,
      "select public.create_habit($1, 5, 'X', 'x', 'times', null, 9)",
      [data().area],
      '23514',
      'habit_schedules_mode_fields',
    );
    expect(await query('select 1 from public.actions where area_id = $1 and position = 5', [data().area])).toEqual([]);
    await query('update public.areas set archived_at = now() where id = $1', [data().area2]);
    await rejects('create_habit', habitArgs(data().area2, 1), 'area_archived');
    await today('2028-01-01');
    await rejects('create_habit', habitArgs(data().area, 5), 'year_over');
  });
});

describe('create_objective', () => {
  it('creates it from today, with its steps in order', async () => {
    const id = await call<string>('create_objective', objectiveArgs(data().area, 8));
    expect((await actionRow(id))?.starts_on).toBe('2027-03-10');
    expect(
      await query('select position, title, done from public.objective_steps where action_id = $1 order by 1', [id]),
    ).toEqual([
      { position: 1, title: 'Primero', done: false },
      { position: 2, title: 'Segundo', done: false },
    ]);
  });

  it('may be planned the year before, without steps', async () => {
    await today('2026-12-26');
    const id = await call<string>('create_objective', [data().area, 8, 'X', 'x', '2027-02-01', 'large', null]);
    expect((await actionRow(id))?.starts_on).toBe('2026-12-26');
  });

  it('rejects a taken square, an archived area and bad dates', async () => {
    await rejects('create_objective', objectiveArgs(data().area, 2), 'square_taken');
    const due = (date: string) => [data().area, 5, 'X', 'x', date, 'small', null];
    await rejects('create_objective', due('2028-01-01'), 'due_on_outside_plan_year');
    await rejects('create_objective', due('2027-03-09'), 'due_on_before_starts_on');
    await query('update public.areas set archived_at = now() where id = $1', [data().area2]);
    await rejects('create_objective', objectiveArgs(data().area2, 1), 'area_archived');
    await today('2028-01-01');
    await rejects('create_objective', objectiveArgs(data().area, 5), 'year_over');
  });
});

describe('habit frequency', () => {
  const when = () => call<string | null>('frequency_change_date', [data().habit]);
  const set = async (mode: string, weekdays: string | null, times: number | null) =>
    call('set_habit_frequency', [data().habit, mode, weekdays, times, await when()]);
  const change = (times: number) => set('times', null, times);
  const initial = { mode: 'times', times: 3, weekdays: null, from: '2027-01-01' };

  it('replaces the first one before the habit starts', async () => {
    await today('2026-12-26');
    expect(await when()).toBe('2027-01-01');
    expect(await change(5)).toBe('2027-01-01');
    expect(await schedules(data().habit)).toEqual([{ ...initial, times: 5 }]);
  });

  it('also before the day an active plan begins', async () => {
    await activate();
    await today('2026-12-31');
    expect(await change(5)).toBe('2027-01-01');
    expect(await schedules(data().habit)).toEqual([{ ...initial, times: 5 }]);
  });

  it.each([
    ['2027-03-08', '2027-03-15'],
    ['2027-03-10', '2027-03-15'],
    ['2027-03-14', '2027-03-15'],
    ['2027-01-01', '2027-01-04'],
    ['2027-12-26', '2027-12-27'],
  ])('on %s applies from %s', async (date, monday) => {
    await activate();
    await today(date);
    expect(await when()).toBe(monday);
    expect(await change(5)).toBe(monday);
    expect(await schedules(data().habit)).toEqual([initial, { ...initial, times: 5, from: monday }]);
  });

  it('keeps only the last change made before the Monday', async () => {
    await activate();
    await change(5);
    await today('2027-03-12');
    await change(6);
    expect(await schedules(data().habit)).toEqual([initial, { ...initial, times: 6, from: '2027-03-15' }]);
  });

  it('forgets the pending one when going back to the current frequency', async () => {
    await activate();
    await set('days', '{1,5}', null);
    expect(await change(3)).toBe('2027-03-15');
    expect(await schedules(data().habit)).toEqual([initial]);
    await set('days', '{1,5}', null);
    await today('2027-03-16');
    await change(2);
    await set('days', '{5,1}', null);
    expect((await schedules(data().habit)).map((s) => s.from)).toEqual(['2027-01-01', '2027-03-15']);
  });

  it('never touches one already in force', async () => {
    await activate();
    await change(5);
    await today('2027-03-15');
    expect(await change(1)).toBe('2027-03-22');
    expect((await schedules(data().habit)).map((s) => s.times)).toEqual([3, 5, 1]);
  });

  it('is too late on the last Monday of 2027', async () => {
    await activate();
    await today('2027-12-27');
    expect(await when()).toBeNull();
    await rejects('set_habit_frequency', [data().habit, 'times', null, 2, '2028-01-03'], 'frequency_change_too_late');
    expect(await schedules(data().habit)).toEqual([initial]);
  });

  it.each([null, '2027-03-22'])('changes nothing if the confirmed date was %s', async (from) => {
    await activate();
    await change(5);
    const before = await schedules(data().habit);
    await rejects('set_habit_frequency', [data().habit, 'times', null, 1, from], 'date_changed');
    expect(await schedules(data().habit)).toEqual(before);
  });

  it('asks again when the week turned after confirming', async () => {
    await activate();
    const confirmed = await when();
    await today('2027-03-15');
    await rejects('set_habit_frequency', [data().habit, 'times', null, 1, confirmed], 'date_changed');
    expect(await schedules(data().habit)).toEqual([initial]);
  });

  it('only for active habits, and keeps what there was if the new one is invalid', async () => {
    await rejects('frequency_change_date', [data().objective], 'wrong_action_kind');
    await rejects('set_habit_frequency', [data().objective, 'times', null, 2, null], 'wrong_action_kind');
    await activate();
    await change(5);
    await fails(
      context().db,
      a,
      "select public.set_habit_frequency($1, 'days', '{1,1}', null, '2027-03-15')",
      [data().habit],
      '23514',
      'habit_schedules_mode_fields',
    );
    expect((await schedules(data().habit)).map((s) => s.times)).toEqual([3, 5]);
    await perform('archive_action', [data().habit]);
    await rejects('frequency_change_date', [data().habit], 'action_archived');
    await rejects('set_habit_frequency', [data().habit, 'times', null, 2, null], 'action_archived');
  });
});

/** Fills the eight squares of the first area and the eight places for areas. */
async function fill(): Promise<{ actions: string[]; areas: string[] }> {
  const { plan, area, area2, habit, objective } = data();
  const own = { user_id: USER_A, plan_id: plan };
  const actions = [habit, objective];
  const areas = [area, area2];
  for (let position = 3; position <= 8; position++) {
    actions.push(
      await insert(context().db, 'actions', {
        ...own,
        area_id: area,
        position,
        kind: 'habit',
        title: 'X',
        icon: 'x',
        starts_on: '2027-01-01',
      }),
    );
    areas.push(await insert(context().db, 'areas', { ...own, position, name: 'X', icon: 'x' }));
  }
  return { actions, areas };
}

describe('move_action', () => {
  it('swaps when every square is taken', async () => {
    const { actions } = await fill();
    await perform('move_action', [actions[0], data().area, 8, actions[7]]);
    expect((await actionRow(actions[0]!))?.position).toBe(8);
    expect((await actionRow(actions[7]!))?.position).toBe(1);
  });

  it('goes to a free square, or swaps with another area, keeping the history', async () => {
    const { habit, objective, area, area2 } = data();
    await perform('move_action', [habit, area2, 4, null]);
    expect(await actionRow(habit)).toMatchObject({ area_id: area2, position: 4 });
    await perform('move_action', [objective, area2, 4, habit]);
    expect(await actionRow(objective)).toMatchObject({ area_id: area2, position: 4 });
    expect(await actionRow(habit)).toMatchObject({ area_id: area, position: 2 });
    // Its own square: nothing to do, whatever was expected there.
    await perform('move_action', [habit, area, 2, objective]);
    expect(await actionRow(habit)).toMatchObject({ area_id: area, position: 2 });
    expect(await schedules(habit)).toHaveLength(1);
  });

  it('needs an active action and an active area of the same plan', async () => {
    const { habit, area2, otherArea } = data();
    await rejects('move_action', [habit, otherArea, 3, null], 'not_found');
    await query('update public.areas set archived_at = now() where id = $1', [area2]);
    await rejects('move_action', [habit, area2, 3, null], 'area_archived');
    await perform('archive_action', [habit]);
    await rejects('move_action', [habit, data().area, 3, null], 'action_archived');
  });
});

describe('a destination that changed since the user saw it', () => {
  it('is not swapped into', async () => {
    const { habit, objective, area, area2 } = data();
    // Free was seen but it is taken; taken was seen but it is free, or holds another.
    await rejects('move_action', [habit, area, 2, null], 'place_changed');
    await rejects('move_action', [habit, area, 5, objective], 'place_changed');
    await rejects('move_action', [habit, area, 2, habit], 'place_changed');
    await rejects('move_area', [area, 2, null], 'place_changed');
    await rejects('move_area', [area, 5, area2], 'place_changed');
    expect(await actionRow(habit)).toMatchObject({ area_id: area, position: 1 });
    // Its own place stays a no-op.
    await perform('move_area', [area, 1, area2]);
  });
});

describe('move_area', () => {
  const positions = () =>
    query<{ id: string; position: number }>(
      'select id, position from public.areas where plan_id = $1 and archived_at is null order by position',
      [data().plan],
    );

  it('swaps when the eight places are taken', async () => {
    const { areas } = await fill();
    await perform('move_area', [areas[0], 8, areas[7]]);
    const after = await positions();
    expect([after[0]?.id, after[7]?.id]).toEqual([areas[7], areas[0]]);
  });

  it('goes to a free place, and not when archived', async () => {
    await perform('move_area', [data().area, 6, null]);
    expect((await positions()).map((r) => r.position)).toEqual([2, 6]);
    await perform('remove_area', [data().area2]);
    await query('update public.areas set archived_at = now() where id = $1', [data().area]);
    await rejects('move_area', [data().area, 1, null], 'area_archived');
  });
});

describe('reorder_steps', () => {
  const order = async () =>
    (
      await query<{ id: string }>('select id from public.objective_steps where action_id = $1 order by position', [
        data().objective,
      ])
    ).map((r) => r.id);

  it('applies the new order', async () => {
    const { step, step2, objective } = data();
    await perform('reorder_steps', [objective, `{${step2},${step}}`]);
    expect(await order()).toEqual([step2, step]);
  });

  it('needs exactly the current steps of an open objective', async () => {
    const { step, step2, objective, habit } = data();
    for (const list of [`{${step}}`, `{${step},${step}}`, `{${step},${step2},${habit}}`, `{${step},${habit}}`, null]) {
      await rejects('reorder_steps', [objective, list], 'steps_changed');
    }
    await rejects('reorder_steps', [habit, '{}'], 'wrong_action_kind');
    await query("update public.actions set completed_on = '2027-03-01', points_awarded = 50 where id = $1", [objective]);
    await rejects('reorder_steps', [objective, `{${step2},${step}}`], 'objective_completed');
    await query('update public.actions set completed_on = null, points_awarded = null, archived_at = now() where id = $1', [
      objective,
    ]);
    await rejects('reorder_steps', [objective, `{${step2},${step}}`], 'action_archived');
  });
});

describe('archive_action and restore_action', () => {
  const intervals = (id: string) =>
    query(
      'select restored_at is not null as restored from public.action_archives where action_id = $1 order by archived_at',
      [id],
    );

  it('leave one interval for each time', async () => {
    const { habit, area, area2 } = data();
    await perform('archive_action', [habit]);
    await rejects('archive_action', [habit], 'action_archived');
    await today('2027-04-01');
    await perform('restore_action', [habit, area2, 7]);
    expect(await actionRow(habit)).toMatchObject({ area_id: area2, position: 7, archived: false });
    await rejects('restore_action', [habit, area, 1], 'action_not_archived');
    await today('2027-05-01');
    await perform('archive_action', [habit]);
    expect(await intervals(habit)).toEqual([{ restored: true }, { restored: false }]);
  });

  it('needs a free square in an active area of the same plan', async () => {
    const { habit, area, area2, otherArea } = data();
    await perform('archive_action', [habit]);
    await rejects('restore_action', [habit, area, 2], 'square_taken');
    await rejects('restore_action', [habit, otherArea, 3], 'not_found');
    await query('update public.areas set archived_at = now() where id = $1', [area2]);
    await rejects('restore_action', [habit, area2, 3], 'area_archived');
    // Its old square was freed.
    await perform('restore_action', [habit, area, 1]);
  });
});

describe('delete_unused_action', () => {
  const left = async (id: string) =>
    (
      await query<{ n: number }>(
        `select ((select count(*) from public.actions where id = $1)
           + (select count(*) from public.habit_schedules where action_id = $1)
           + (select count(*) from public.habit_pauses where action_id = $1)
           + (select count(*) from public.objective_steps where action_id = $1)
           + (select count(*) from public.action_archives where action_id = $1))::int as n`,
        [id],
      )
    )[0]?.n;

  it.each(['habit', 'objective'] as const)('removes a %s with its configuration, also archived', async (kind) => {
    const id = data()[kind];
    if (kind === 'habit') {
      await insert(context().db, 'habit_pauses', {
        user_id: USER_A,
        plan_id: data().plan,
        action_id: id,
        starts_on: '2027-04-01',
        ends_on: '2027-04-02',
      });
    }
    await perform('archive_action', [id]);
    await perform('delete_unused_action', [id]);
    expect(await left(id)).toBe(0);
  });

  it('removes an active objective with pending steps', async () => {
    await perform('delete_unused_action', [data().objective]);
    expect(await left(data().objective)).toBe(0);
  });

  it('keeps anything with history', async () => {
    const { habit, objective, step, plan } = data();
    await insert(context().db, 'habit_logs', {
      user_id: USER_A,
      plan_id: plan,
      action_id: habit,
      log_date: '2027-03-01',
      marked_at: '2027-03-01T12:00:00Z',
    });
    await rejects('delete_unused_action', [habit], 'action_has_history');
    await activate();
    await query('update public.objective_steps set done = true where id = $1', [step]);
    await rejects('delete_unused_action', [objective], 'action_has_history');
    await query('update public.objective_steps set done = false where id = $1', [step]);
    await query("update public.actions set completed_on = '2027-03-01', points_awarded = 50 where id = $1", [objective]);
    await rejects('delete_unused_action', [objective], 'action_has_history');
  });
});

describe('remove_area', () => {
  it('deletes an area that never had actions', async () => {
    expect(await call('remove_area', [data().area2])).toBe('deleted');
    expect(await query('select 1 from public.areas where id = $1', [data().area2])).toEqual([]);
  });

  it('archives the area and its active actions at the same moment, freeing its place', async () => {
    const { area, habit, plan } = data();
    await perform('archive_action', [habit]);
    await today('2027-04-01');
    expect(await call('remove_area', [area])).toBe('archived');
    expect(
      await query(
        `select count(*)::int as n from public.action_archives x
           join public.areas r on r.archived_at = x.archived_at where r.id = $1`,
        [area],
      ),
    ).toEqual([{ n: 1 }]);
    expect(await query('select 1 from public.actions where archived_at is null and area_id = $1', [area])).toEqual([]);
    await rejects('remove_area', [area], 'area_archived');
    await run(context().db, a, "insert into public.areas (plan_id, position, name, icon) values ($1, 1, 'N', 'x')", [
      plan,
    ]);
  });
});

describe('restore_area', () => {
  const archivedState = () =>
    query<{ id: string; archived: boolean }>(
      'select id, archived_at is not null as archived from public.actions where area_id = $1 order by position',
      [data().area],
    );
  const openIntervals = () =>
    query<{ action_id: string }>('select action_id from public.action_archives where restored_at is null');

  it('brings back what was archived with it, and not what was archived before', async () => {
    const { area, habit, objective } = data();
    await perform('archive_action', [habit]);
    await today('2027-04-01');
    await perform('remove_area', [area]);
    await today('2027-05-01');
    await perform('restore_area', [area, 7]);

    expect(await query('select position, archived_at from public.areas where id = $1', [area])).toEqual([
      { position: 7, archived_at: null },
    ]);
    expect(await archivedState()).toEqual([
      { id: habit, archived: true },
      { id: objective, archived: false },
    ]);
    expect(await openIntervals()).toEqual([{ action_id: habit }]);
    expect(
      await query(
        'select restored_at = public.app_now() as now from public.action_archives where action_id = $1',
        [objective],
      ),
    ).toEqual([{ now: true }]);
    await rejects('restore_area', [area, 7], 'area_not_archived');
  });

  it('needs one of the eight places to be free', async () => {
    const { area, plan } = data();
    const { areas } = await fill();
    await perform('remove_area', [area]);
    const extra = await insert(context().db, 'areas', {
      user_id: USER_A,
      plan_id: plan,
      position: 1,
      name: 'X',
      icon: 'x',
    });
    for (const position of [1, 2, 8]) await rejects('restore_area', [area, position], 'square_taken');
    await perform('remove_area', [extra]);
    await perform('restore_area', [area, 1]);
    expect((await archivedState()).filter((action) => action.archived)).toEqual([]);
    expect(areas).toHaveLength(8);
  });
});

describe('locking', () => {
  /** Changes whenever a transaction locks the row. */
  const lockMark = async (id: string) =>
    (await query<{ x: string }>('select xmax::text as x from public.year_plans where id = $1', [id]))[0]?.x;

  it('takes the other plans of the user only for direct writes', async () => {
    // Without its first mandala: inserting one would already lock the new year, and hide a lock.
    await context().db.exec('alter table public.year_plans disable trigger e_mandala');
    const old = await insert(context().db, 'year_plans', { user_id: USER_A, year: 2026 });
    const before = await lockMark(old);
    await perform('move_action', [data().habit, data().area, 5, null]);
    await perform('archive_action', [data().habit]);
    await perform('remove_area', [data().area]);
    await perform('restore_area', [data().area, 1]);
    expect(await lockMark(old)).toBe(before);
    await run(context().db, a, "update public.areas set name = 'Y' where id = $1", [data().area]);
    expect(await lockMark(old)).not.toBe(before);
  });
});
