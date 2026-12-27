// 0006 goes on top of a database like the real one: nothing already there may change.
import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createDb, migrate } from './db.ts';
import { publicTables, run, seedYear, USER_A } from './helpers';

let db: PGlite;
beforeAll(async () => {
  db = await createDb('0006');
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

const serverMayClaim = async () =>
  (
    await db.query<{ server: boolean; user: boolean }>(
      `select has_function_privilege('service_role', f, 'execute') as server,
          has_function_privilege('authenticated', f, 'execute') as "user"
         from (select 'public.claim_reminders(timestamptz)'::regprocedure as f) x`,
    )
  ).rows[0];

it('adds rewards to open and closed years without touching them', async () => {
  await db.query('insert into auth.users (id) values ($1)', [USER_A]);
  const closed = await seedYear(db, USER_A, 2026);
  await db.query("update public.year_plans set status = 'closed', closed_at = now() where id = $1", [closed.plan]);
  const open = await seedYear(db, USER_A, 2027);
  const tables = await publicTables(db);
  const before = await snapshot(tables);

  await migrate(db, '0006_rewards.sql');

  expect(await publicTables(db)).toEqual(tables);
  expect(await snapshot(tables)).toEqual(before);
  expect(await serverMayClaim()).toEqual({ server: true, user: false });

  // A reward redeemed before the migration counts as history.
  await db.exec('begin');
  await expect(
    run(db, { user: USER_A }, 'select public.delete_unused_reward($1)', [open.reward]),
  ).rejects.toThrow('reward_has_history');
  await db.exec('rollback');
});
