// 0008 goes on top of a database like the real one: nothing already there may change.
import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createDb, migrate } from './db.ts';
import { publicTables, run, seedYear, USER_A } from './helpers';

let db: PGlite;
beforeAll(async () => {
  db = await createDb('0008');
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

async function read(plan: string): Promise<unknown[]> {
  const out: unknown[] = [];
  await db.exec('begin');
  for (const sql of [
    'select public.plan_progress($1) as v',
    'select public.year_summary($1) as v',
    'select public.week_review($1, null) as v',
    'select public.points_history($1) as v',
  ]) {
    out.push((await run<{ v: unknown }>(db, { user: USER_A }, sql, [plan])).rows[0]!.v);
  }
  await db.exec('rollback');
  return out;
}

it('adds offline marking without touching rows or what the app reads', async () => {
  await db.query('insert into auth.users (id) values ($1)', [USER_A]);
  const closed = await seedYear(db, USER_A, 2026);
  await db.query("update public.year_plans set status = 'closed', closed_at = now() where id = $1", [closed.plan]);
  const open = await seedYear(db, USER_A, 2027);
  await db.exec(`create or replace function public.app_now() returns timestamptz
    language sql stable set search_path = '' as $$ select '2027-03-10T12:00:00Z'::timestamptz $$`);
  const tables = await publicTables(db);
  const rows = await snapshot(tables);
  const before = await read(open.plan);

  await migrate(db, '0008_offline.sql');

  expect(await snapshot(tables)).toEqual(rows);
  expect(await read(open.plan)).toEqual(before);

  // A mark older than the migration counts from when it was made.
  await db.exec('begin');
  // The seed has spent more than it earned, which would refuse any unmarking.
  await db.query('delete from public.redemptions where plan_id = $1', [open.plan]);
  const sync = (op: string, date: string, seconds: number) =>
    run<{ v: string }>(db, { user: USER_A }, 'select public.sync_mark($1, $2, $3, false, $4) as v', [
      op,
      open.habit,
      date,
      seconds,
    ]);
  await db.query(
    `insert into public.habit_logs (user_id, plan_id, action_id, log_date, marked_at)
     values ($1, $2, $3, '2027-03-09', '2027-03-10T11:00:00Z')`,
    [USER_A, open.plan, open.habit],
  );
  expect((await sync('00000000-0000-4000-9000-000000000001', '2027-03-09', 7200)).rows).toEqual([{ v: 'superseded' }]);
  expect((await sync('00000000-0000-4000-9000-000000000002', '2027-03-09', 0)).rows).toEqual([{ v: 'applied' }]);
  await db.exec('rollback');
});
