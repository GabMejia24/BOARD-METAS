// Stage 4: several mandalas in a year, habit minutes and links between actions.
import { beforeEach, describe, expect, it } from 'vitest';
import { fails, insert, run, seedAccounts, useDb, USER_A, USER_B } from './helpers';

const a = { user: USER_A };
const b = { user: USER_B };

const context = useDb(seedAccounts);
const year = () => context().data.a;

async function setNow(date: string): Promise<void> {
  await context().db.exec(
    `create or replace function public.app_now() returns timestamptz
     language sql stable set search_path = '' as $$ select '${date}T12:00:00-04:00'::timestamptz $$`,
  );
}
beforeEach(() => setNow('2027-03-10'));

const list = (params: unknown[]) => params.map((_, i) => `$${i + 1}`).join(', ');
async function call<T = string>(fn: string, params: unknown[], actor = a): Promise<T> {
  const { rows } = await run<{ v: T }>(context().db, actor, `select to_jsonb(public.${fn}(${list(params)})) as v`, params);
  return rows[0]!.v;
}
/** For void functions. */
async function perform(fn: string, params: unknown[]): Promise<void> {
  await run(context().db, a, `select public.${fn}(${list(params)})`, params);
}
async function rejects(fn: string, params: unknown[], error: string, actor = a, code = 'P0001'): Promise<void> {
  await fails(context().db, actor, `select public.${fn}(${list(params)})`, params, code, error);
}
async function query<R = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<R[]> {
  return (await context().db.query<R>(sql, params)).rows;
}
const direct = (sql: string, params: unknown[] = [], actor = a) => run<Record<string, unknown>>(context().db, actor, sql, params);

const mandalas = (plan = year().plan) =>
  query<{ id: string; position: number; name: string; goal: string; archived: boolean }>(
    `select id, position, name, goal, archived_at is not null as archived from public.mandalas
      where plan_id = $1 order by position, archived_at nulls first`,
    [plan],
  );
const first = async () => (await mandalas()).find((m) => !m.archived)!.id;
const centralGoal = async () =>
  (await query<{ g: string }>('select central_goal as g from public.year_plans where id = $1', [year().plan]))[0]!.g;
const areaRow = async (id: string) =>
  (
    await query<{ mandala_id: string; position: number; archived: boolean }>(
      'select mandala_id, position, archived_at is not null as archived from public.areas where id = $1',
      [id],
    )
  )[0];
const archivedActions = async () =>
  (
    await query<{ title: string }>(
      'select title from public.actions where plan_id = $1 and archived_at is not null order by title',
      [year().plan],
    )
  ).map((row) => row.title);

const create = (name = 'Finanzas', goal = 'Ahorrar') => call('create_mandala', [year().plan, name, 'cartera', goal]);
async function addArea(mandala: string | null, position: number, name = 'Ahorro'): Promise<string> {
  const { rows } = await direct(
    `insert into public.areas (plan_id, mandala_id, position, name, icon)
     values ($1, coalesce($2::uuid, (select id from public.mandalas where plan_id = $1 and archived_at is null order by position limit 1)), $3, $4, 'x')
     returning id`,
    [year().plan, mandala, position, name],
  );
  return rows[0]!.id as string;
}
const addHabit = (area: string, position: number, title = 'Ahorrar', minutes?: number) =>
  call('create_habit', [area, position, title, 'x', 'times', null, 2, ...(minutes === undefined ? [] : [minutes])]);

describe('a year and its mandalas', () => {
  it('is born with one, which start_plan leaves in place', async () => {
    const { db } = context();
    const user = '00000000-0000-4000-8000-00000000000c';
    await db.query('insert into auth.users (id) values ($1)', [user]);
    const plan = await call('start_plan', [2027, 'America/Santo_Domingo'], { user });
    expect(await mandalas(plan)).toMatchObject([{ position: 1, name: 'Mi meta', goal: '', archived: false }]);
    await call('start_plan', [2027, 'America/Santo_Domingo'], { user });
    expect(await mandalas(plan)).toHaveLength(1);
  });

  it('takes up to four, in the first free place', async () => {
    const second = await create();
    await create('Tres');
    await create('Cuatro', '');
    expect((await mandalas()).map((m) => [m.position, m.name])).toEqual([
      [1, 'Meta 2027'],
      [2, 'Finanzas'],
      [3, 'Tres'],
      [4, 'Cuatro'],
    ]);
    await rejects('create_mandala', [year().plan, 'Cinco', 'x', ''], 'mandala_limit');
    await addArea(second, 1);
    expect(await call('remove_mandala', [second])).toBe('archived');
    await create('Cinco');
    expect((await mandalas()).find((m) => m.name === 'Cinco')).toMatchObject({ position: 2 });
    await rejects('restore_mandala', [second], 'mandala_limit');
  });

  it('refuses a blank name and a long goal', async () => {
    await rejects('create_mandala', [year().plan, '  ', 'x', ''], 'mandalas_name_not_blank', a, '23514');
    await rejects('create_mandala', [year().plan, 'X', 'x', 'm'.repeat(201)], 'mandalas_goal_check', a, '23514');
  });

  it('keeps the goal of the first active mandala and central_goal the same', async () => {
    const one = await first();
    const two = await create();
    expect(await centralGoal()).toBe('Meta 2027');

    await direct('update public.mandalas set goal = $1 where id = $2', ['Otra', one]);
    expect(await centralGoal()).toBe('Otra');
    await direct('update public.mandalas set goal = $1, name = $2 where id = $3', ['Segunda', 'Dinero', two]);
    expect(await centralGoal()).toBe('Otra');
    await direct('update public.year_plans set central_goal = $1 where id = $2', ['Vieja app', year().plan]);
    expect((await mandalas()).map((m) => m.goal)).toEqual(['Vieja app', 'Segunda']);

    await call('remove_mandala', [one]);
    expect(await centralGoal()).toBe('Segunda');
    // The old place 1 is free: the new mandala is now the first.
    const three = await create('Nueva', 'Tercera');
    expect(await centralGoal()).toBe('Tercera');
    expect(await call('remove_mandala', [three])).toBe('deleted');
    expect(await centralGoal()).toBe('Segunda');
    await perform('restore_mandala', [one]);
    expect((await mandalas()).find((m) => m.id === one)).toMatchObject({ position: 1 });
    expect(await centralGoal()).toBe('Vieja app');
  });

  it('cannot lose its last active mandala, and an archived one is not edited', async () => {
    const one = await first();
    await rejects('remove_mandala', [one], 'last_mandala');
    const two = await create();
    await addArea(two, 1);
    await call('remove_mandala', [two]);
    await rejects('remove_mandala', [two], 'mandala_archived');
    await rejects('remove_mandala', [one], 'last_mandala');
    await rejects('restore_mandala', [one], 'mandala_not_archived');
    await fails(context().db, a, "update public.mandalas set name = 'X' where id = $1", [two], 'P0001', 'mandala_archived');
    await fails(
      context().db,
      a,
      "insert into public.areas (plan_id, mandala_id, position, name, icon) values ($1, $2, 5, 'X', 'x')",
      [year().plan, two],
      'P0001',
      'mandala_archived',
    );
  });

  it('deletes a mandala without areas, but archives one with only archived areas', async () => {
    const empty = await create();
    expect(await call('remove_mandala', [empty])).toBe('deleted');
    expect(await mandalas()).toHaveLength(1);

    const two = await create();
    const area = await addArea(two, 1);
    await addHabit(area, 1);
    await call('remove_area', [area]);
    // Later: what shares the moment of the mandala comes back with it.
    await setNow('2027-03-11');
    expect(await call('remove_mandala', [two])).toBe('archived');
    await setNow('2027-03-12');
    await perform('restore_mandala', [two]);
    expect(await areaRow(area)).toMatchObject({ archived: true });
  });

  it('archives and brings back exactly what was active', async () => {
    const two = await create();
    const gone = await addArea(two, 1, 'Fuera');
    await addHabit(gone, 1, 'Area vieja');
    const kept = await addArea(two, 2);
    await addHabit(kept, 1, 'Activa');
    const old = await addHabit(kept, 2, 'Accion vieja');
    await setNow('2027-03-11');
    await perform('archive_action', [old]);
    await call('remove_area', [gone]);

    await setNow('2027-03-12');
    expect(await call('remove_mandala', [two])).toBe('archived');
    expect(await archivedActions()).toEqual(['Accion vieja', 'Activa', 'Area vieja']);
    expect(await areaRow(kept)).toMatchObject({ archived: true, mandala_id: two });

    await setNow('2027-03-15');
    await perform('restore_mandala', [two]);
    expect(await archivedActions()).toEqual(['Accion vieja', 'Area vieja']);
    expect(await areaRow(kept)).toMatchObject({ archived: false, position: 2 });
    expect(await areaRow(gone)).toMatchObject({ archived: true });
    // The days away stay recorded, and closed.
    expect(
      await query(
        `select x.restored_at is not null as back from public.action_archives x
           join public.actions a on a.id = x.action_id where a.title = 'Activa'`,
      ),
    ).toEqual([{ back: true }]);
  });

  it('does not change points or streaks when archived and restored the same day', async () => {
    await create('Otra');
    const one = await first();
    const before = await call<Record<string, unknown>>('plan_progress', [year().plan]);
    await call('remove_mandala', [one]);
    await perform('restore_mandala', [one]);
    expect(await call('plan_progress', [year().plan])).toEqual(before);
  });
});

describe('moving areas and actions between mandalas', () => {
  it('moves an area to a free place and swaps with an occupied one', async () => {
    const one = await first();
    const two = await create();
    const { area } = year();
    await perform('move_area_to', [area, two, 3, null]);
    expect(await areaRow(area)).toMatchObject({ mandala_id: two, position: 3 });

    const other = await addArea(one, 5);
    await rejects('move_area_to', [area, one, 5, null], 'place_changed');
    await perform('move_area_to', [area, one, 5, other]);
    expect(await areaRow(area)).toMatchObject({ mandala_id: one, position: 5 });
    expect(await areaRow(other)).toMatchObject({ mandala_id: two, position: 3 });

    // The same place in two mandalas is fine; twice in one is not.
    await addArea(two, 5);
    await fails(
      context().db,
      a,
      "insert into public.areas (plan_id, mandala_id, position, name, icon) values ($1, $2, 5, 'X', 'x')",
      [year().plan, two],
      '23P01',
      'areas_active_position',
    );
    await rejects('move_area_to', [area, context().data.b.plan, 1, null], 'not_found');
  });

  it('move_area stays inside the mandala of the area', async () => {
    const two = await create();
    const mine = await addArea(two, 2);
    // Place 1 is taken in the first mandala, not here.
    await perform('move_area', [mine, 1, null]);
    expect(await areaRow(mine)).toMatchObject({ mandala_id: two, position: 1 });
  });

  it('restores an area into the chosen mandala, or its own', async () => {
    const two = await create();
    const { area } = year();
    await call('remove_area', [area]);
    await setNow('2027-03-12');
    await perform('restore_area_to', [area, two, 4]);
    expect(await areaRow(area)).toEqual({ mandala_id: two, position: 4, archived: false });
    expect(await archivedActions()).toEqual([]);
    await rejects('restore_area_to', [area, two, 5], 'area_not_archived');

    await call('remove_area', [area]);
    const taken = await addArea(two, 4);
    await rejects('restore_area_to', [area, two, 4], 'square_taken');
    await rejects('restore_area', [area, 4], 'square_taken');
    await perform('restore_area', [area, 1]);
    expect(await areaRow(area)).toEqual({ mandala_id: two, position: 1, archived: false });
    expect(taken).toBeTruthy();
  });

  it('restores an area of an archived mandala into the first active one, and only there', async () => {
    const one = await first();
    const two = await create();
    const mine = await addArea(two, 7);
    await addHabit(mine, 1);
    await call('remove_mandala', [two]);
    await rejects('restore_area_to', [mine, two, 7], 'mandala_archived');
    await rejects('move_area_to', [year().area, two, 1, null], 'mandala_archived');
    await perform('restore_area', [mine, 7]);
    expect(await areaRow(mine)).toEqual({ mandala_id: one, position: 7, archived: false });
    // It left: the mandala no longer brings it.
    await setNow('2027-03-12');
    await perform('restore_mandala', [two]);
    expect(await areaRow(mine)).toMatchObject({ mandala_id: one });
    expect(await archivedActions()).toEqual([]);
  });

  it('moves and swaps actions between mandalas with move_action', async () => {
    const two = await create();
    const area = await addArea(two, 1);
    const { habit } = year();
    await perform('move_action', [habit, area, 2, null]);
    const other = await addHabit(year().area, 1);
    await perform('move_action', [habit, year().area, 1, other]);
    const at = 'select area_id, position from public.actions where id = $1';
    expect(await query(at, [habit])).toEqual([{ area_id: year().area, position: 1 }]);
    expect(await query(at, [other])).toEqual([{ area_id: area, position: 2 }]);
  });
});

describe('progress', () => {
  it('reports each active mandala, and the center over all their areas', async () => {
    const one = await first();
    const two = await create();
    const empty = await create('Vacia');
    const area = await addArea(two, 1);
    await addHabit(area, 1);
    await direct('update public.objective_steps set done = true where action_id = $1', [year().objective]);
    const progress = await call<{
      areas: { area_id: string; progress: number | null }[];
      mandalas: { mandala_id: string; progress: number | null; complete: boolean }[];
      center: number;
    }>('plan_progress', [year().plan]);
    const of = (id: string) => progress.areas.find((r) => r.area_id === id)!.progress!;
    expect(progress.mandalas).toEqual([
      { mandala_id: one, progress: of(year().area), complete: false },
      { mandala_id: two, progress: of(area), complete: false },
      { mandala_id: empty, progress: null, complete: false },
    ]);
    expect(of(year().area)).toBeGreaterThan(of(area));
    expect(progress.center).toBeCloseTo((of(year().area) + of(area)) / 2, 3);
  });

  it('is complete when all the areas of the mandala are', async () => {
    const objective = year().objective;
    await perform('archive_action', [year().habit]);
    await direct('update public.objective_steps set done = true where action_id = $1', [objective]);
    await call('complete_objective', [objective, 50]);
    const progress = await call<{ mandalas: unknown[] }>('plan_progress', [year().plan]);
    expect(progress.mandalas).toMatchObject([{ progress: 1, complete: true }]);
  });

  it('is only for the owner, and its base cannot be called', async () => {
    await rejects('plan_progress', [year().plan], 'not_found', b);
    await rejects('plan_progress_base', [year().plan], 'permission denied', a, '42501');
  });
});

describe('minutes', () => {
  it('go with a habit, optionally', async () => {
    const id = await addHabit(year().area, 5, 'Leer', 30);
    const without = await addHabit(year().area, 6, 'Estirar');
    const minutes = 'select minutes from public.actions where id = $1';
    expect(await query(minutes, [id])).toEqual([{ minutes: 30 }]);
    expect(await query(minutes, [without])).toEqual([{ minutes: null }]);
    await direct('update public.actions set minutes = 600 where id = $1', [without]);
    expect(await query(minutes, [without])).toEqual([{ minutes: 600 }]);
  });

  it('are 1 to 600, and not for objectives', async () => {
    for (const minutes of [0, 601]) {
      await rejects('create_habit', [year().area, 7, 'X', 'x', 'times', null, 1, minutes], 'actions_minutes_range', a, '23514');
    }
    await fails(
      context().db,
      a,
      'update public.actions set minutes = 10 where id = $1',
      [year().objective],
      '23514',
      'actions_minutes_habit',
    );
  });

  it('leave a single create_habit', async () => {
    expect(await query("select 1 from pg_proc where proname = 'create_habit'")).toHaveLength(1);
  });
});

describe('links between actions', () => {
  const links = () =>
    query<{ action_a: string; action_b: string; kind: string }>(
      'select action_a, action_b, kind from public.action_links where plan_id = $1',
      [year().plan],
    );

  it('are one for each pair, in either order, and can be removed', async () => {
    const { habit, objective } = year();
    const [action_a, action_b] = [habit, objective].sort();
    await perform('set_action_link', [habit, objective, 'clash']);
    await perform('set_action_link', [objective, habit, 'clash']);
    expect(await links()).toEqual([{ action_a, action_b, kind: 'clash' }]);
    await perform('set_action_link', [action_b, action_a, 'ok']);
    expect(await links()).toEqual([{ action_a, action_b, kind: 'ok' }]);
    await perform('set_action_link', [action_b, action_a, null]);
    expect(await links()).toEqual([]);
  });

  it('only join two actions of the same plan of the caller', async () => {
    const { habit, objective } = year();
    const other = context().data.b.habit;
    await rejects('set_action_link', [habit, habit, 'ok'], 'not_found');
    await rejects('set_action_link', [habit, other, 'ok'], 'not_found');
    await rejects('set_action_link', [other, habit, 'ok'], 'not_found');
    await rejects('set_action_link', [habit, objective, 'ok'], 'not_found', b);
    await rejects('set_action_link', [habit, objective, 'quizas'], 'action_links_kind_check', a, '23514');
  });

  it('go away with a deleted action', async () => {
    const spare = await addHabit(year().area, 5);
    await perform('set_action_link', [spare, year().habit, 'clash']);
    await perform('delete_unused_action', [spare]);
    expect(await links()).toHaveLength(1);
  });
});

describe('activate_year', () => {
  async function prepare() {
    await query("update public.year_plans set status = 'preparation' where id = $1", [year().plan]);
  }
  const activate = () => call('activate_year', [year().plan, 'America/Santo_Domingo', false]);

  it('needs an active mandala with a goal, any of them', async () => {
    await prepare();
    await direct("update public.year_plans set central_goal = ' ' where id = $1", [year().plan]);
    const two = await create('Dos', '');
    await rejects('activate_year', [year().plan, 'America/Santo_Domingo', false], 'plan_incomplete');
    await direct("update public.mandalas set goal = 'Si' where id = $1", [two]);
    expect(await activate()).toBeTruthy();
  });
});

describe('another account and other ways in', () => {
  const calls: [string, (m: string) => unknown[]][] = [
    ['create_mandala', () => [year().plan, 'X', 'x', '']],
    ['remove_mandala', (m) => [m]],
    ['restore_mandala', (m) => [m]],
    ['move_area_to', (m) => [year().area, m, 2, null]],
    ['restore_area_to', (m) => [year().area, m, 2]],
    ['set_action_link', () => [year().habit, year().objective, 'ok']],
  ];

  it.each(calls)('%s: only for the owner, signed in, in an open year', async (fn, args) => {
    const m = await create();
    await rejects(fn, args(m), 'not_found', b);
    const sql = `select public.${fn}(${list(args(m))})`;
    await fails(context().db, 'no_session', sql, args(m), 'P0001', 'not_found');
    await fails(context().db, 'anon', sql, args(m), '42501', 'permission denied');
    await query("update public.year_plans set status = 'closed', closed_at = now() where id = $1", [year().plan]);
    await rejects(fn, args(m), 'plan_closed');
  });

  it("cannot put B's area in A's mandala, nor read or change A's mandalas", async () => {
    const m = await first();
    const { plan, area } = context().data.b;
    await rejects('move_area_to', [area, m, 3, null], 'not_found', b);
    await fails(
      context().db,
      b,
      "insert into public.areas (plan_id, mandala_id, position, name, icon) values ($1, $2, 3, 'X', 'x')",
      [plan, m],
      '23503',
      'areas_mandala_id_plan_id_fkey',
    );
    expect((await direct('select id from public.mandalas where id = $1', [m], b)).rows).toEqual([]);
    expect((await direct("update public.mandalas set goal = 'x' where id = $1", [m], b)).affected).toBe(0);
  });

  it('gives no direct way to create, delete, archive or reorder', async () => {
    for (const sql of [
      'insert into public.mandalas default values',
      'delete from public.mandalas',
      'update public.mandalas set position = 2',
      'update public.mandalas set archived_at = now()',
      'update public.areas set mandala_id = mandala_id',
      'insert into public.action_links default values',
      'delete from public.action_links',
    ]) {
      await fails(context().db, a, sql, [], '42501', 'permission denied');
    }
  });

  it('keeps a closed year closed to the direct writes of this stage', async () => {
    await query("update public.year_plans set status = 'closed', closed_at = now() where id = $1", [year().plan]);
    for (const sql of [
      "update public.mandalas set goal = 'x' where plan_id = $1",
      'update public.actions set minutes = 5 where plan_id = $1',
    ]) {
      await fails(context().db, a, sql, [year().plan], 'P0001', 'plan_closed');
    }
  });
});

// The calls of the published stage 3 client, which keeps running until a phone updates.
describe('the stage 3 client', () => {
  it('writes and reads as before, in the first active mandala', async () => {
    const one = await first();
    await create();
    const { plan } = year();
    const added = await direct(
      "insert into public.areas (plan_id, position, name, icon) values ($1, 2, 'Vieja', 'x') returning id",
      [plan],
    );
    const area = added.rows[0]!.id as string;
    expect(await areaRow(area)).toMatchObject({ mandala_id: one, position: 2 });
    await direct('update public.areas set name = $1, icon = $2 where id = $3', ['Otra', 'x', area]);
    await direct('update public.year_plans set central_goal = $1 where id = $2', ['Nueva', plan]);
    expect((await mandalas())[0]).toMatchObject({ goal: 'Nueva' });
    await direct('select id, position, name, icon, archived_at from public.areas where plan_id = $1', [plan]);
    await direct('update public.actions set title = $1, icon = $2 where id = $3', ['T', 'x', year().habit]);

    await perform('move_area', [area, 3, null]);
    const habit = await call('create_habit', [area, 1, 'Leer', 'x', 'days', '{1}', null]);
    expect(habit).toBeTruthy();
    expect(await call('remove_area', [area])).toBe('archived');
    await perform('restore_area', [area, 2]);
    expect(await areaRow(area)).toEqual({ mandala_id: one, position: 2, archived: false });
  });

  it('adds areas to the first active mandala after the first one is archived', async () => {
    const one = await first();
    const two = await create();
    await call('remove_mandala', [one]);
    const id = await insert(context().db, 'areas', {
      user_id: USER_A,
      plan_id: year().plan,
      position: 1,
      name: 'X',
      icon: 'x',
    });
    expect(await areaRow(id)).toMatchObject({ mandala_id: two });
  });
});
