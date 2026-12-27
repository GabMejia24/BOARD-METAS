// 0003 goes on top of a database like the real one: an active plan, archived
// areas and actions, and no marks. Nothing already there may change.
import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createDb, migrate } from './db.ts';
import { insert, publicTables, run, USER_A } from './helpers';

let db: PGlite;
beforeAll(async () => {
  db = await createDb('0003');
}, 60_000);
afterAll(async () => {
  await db.close();
});

async function snapshot(tables: string[]): Promise<string[]> {
  const rows: string[] = [];
  for (const table of tables) {
    const result = await db.query<{ r: string }>(`select to_jsonb(t)::text as r from public.${table} t order by 1`);
    rows.push(...result.rows.map((row) => `${table} ${row.r}`));
  }
  return rows;
}

it('leaves the existing data as it was, and reads it', async () => {
  await db.query('insert into auth.users (id) values ($1)', [USER_A]);
  const plan = await insert(db, 'year_plans', {
    user_id: USER_A,
    year: 2027,
    status: 'active',
    central_goal: 'Meta',
    timezone: 'America/Santo_Domingo',
    starts_on: '2027-01-01',
    activated_at: '2026-12-26T12:00:00Z',
  });
  const own = { user_id: USER_A, plan_id: plan };
  const area = await insert(db, 'areas', { ...own, position: 1, name: 'Salud', icon: 'corazon' });
  await insert(db, 'areas', {
    ...own,
    position: 2,
    name: 'Vieja',
    icon: 'casa',
    archived_at: '2026-12-26T12:00:00Z',
  });
  const action = { ...own, area_id: area, icon: 'zapatilla', starts_on: '2027-01-01' };
  const habit = await insert(db, 'actions', { ...action, position: 1, kind: 'habit', title: 'Correr' });
  const archived = await insert(db, 'actions', {
    ...action,
    position: 2,
    kind: 'habit',
    title: 'Vieja',
    archived_at: '2026-12-26T12:00:00Z',
  });
  for (const id of [habit, archived]) {
    await insert(db, 'habit_schedules', { ...own, action_id: id, mode: 'times', times: 3, effective_from: '2027-01-01' });
  }
  await insert(db, 'action_archives', { ...own, action_id: archived, archived_at: '2026-12-26T12:00:00Z' });
  const goal = await insert(db, 'actions', {
    ...action,
    position: 3,
    kind: 'objective',
    title: 'Chequeo',
    due_on: '2027-06-30',
    size: 'small',
  });
  await insert(db, 'objective_steps', { ...own, action_id: goal, position: 1, title: 'Cita' });
  await insert(db, 'rewards', { ...own, name: 'Cine', icon: 'cine', cost: 300 });

  const tables = await publicTables(db);
  const before = await snapshot(tables);
  await migrate(db, '0003_marking.sql');
  expect(await snapshot(tables)).toEqual(before);
  expect(await snapshot(['habit_seals'])).toEqual([]);

  await db.exec('begin');
  const { rows } = await run<{ v: { points: unknown; habits: unknown[]; open_dates: string[] } }>(
    db,
    { user: USER_A },
    'select public.plan_progress($1) as v',
    [plan],
  );
  await db.exec('rollback');
  expect(rows[0]?.v.points).toEqual({ balance: 0, earned: 0, spent: 0 });
  expect(rows[0]?.v.habits).toHaveLength(2);
}, 60_000);
