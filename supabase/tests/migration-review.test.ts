// 0007 goes on top of a database like the real one: nothing already there may change.
import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createDb, migrate } from './db.ts';
import { publicTables, run, seedYear, USER_A } from './helpers';

let db: PGlite;
beforeAll(async () => {
  db = await createDb('0007');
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

async function progress(plan: string): Promise<unknown> {
  await db.exec('begin');
  const { rows } = await run<{ v: unknown }>(db, { user: USER_A }, 'select public.plan_progress($1) as v', [plan]);
  await db.exec('rollback');
  return rows[0]!.v;
}

it('adds the review and the closing without touching rows or what the app reads', async () => {
  await db.query('insert into auth.users (id) values ($1)', [USER_A]);
  const closed = await seedYear(db, USER_A, 2026);
  await db.query("update public.year_plans set status = 'closed', closed_at = now() where id = $1", [closed.plan]);
  const open = await seedYear(db, USER_A, 2027);
  await db.exec(`create or replace function public.app_now() returns timestamptz
    language sql stable set search_path = '' as $$ select '2027-03-10T12:00:00Z'::timestamptz $$`);
  const tables = await publicTables(db);
  const rows = await snapshot(tables);
  const before = await progress(open.plan);

  await migrate(db, '0007_review.sql');

  expect(await publicTables(db)).toEqual(tables);
  expect(await snapshot(tables)).toEqual(rows);
  // plan_progress only gains complete_weeks, which the published app ignores.
  expect(await progress(open.plan)).toEqual({ ...(before as object), complete_weeks: expect.any(Number) });
});
