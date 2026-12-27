// 0005 goes on top of a database like the real one: nothing already there may change.
import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createDb, migrate } from './db.ts';
import { publicTables, seedYear, USER_A } from './helpers';

let db: PGlite;
beforeAll(async () => {
  db = await createDb('0005');
}, 60_000);
afterAll(async () => {
  await db.close();
});

/** Every row, without the columns 0005 adds. */
async function snapshot(tables: string[]): Promise<string[]> {
  const rows: string[] = [];
  for (const table of tables) {
    const result = await db.query<{ r: string }>(
      `select (to_jsonb(t) - 'reminders_on' - 'reminder_time')::text as r from public.${table} t order by 1`,
    );
    rows.push(...result.rows.map((row) => `${table} ${row.r}`));
  }
  return rows;
}

it('adds reminders to open and closed years without touching them', async () => {
  await db.query('insert into auth.users (id) values ($1)', [USER_A]);
  const closed = await seedYear(db, USER_A, 2026);
  await db.query("update public.year_plans set status = 'closed', closed_at = now() where id = $1", [closed.plan]);
  await seedYear(db, USER_A, 2027);
  const tables = await publicTables(db);
  const before = await snapshot(tables);

  await migrate(db, '0005_reminders.sql');

  expect(await snapshot(tables)).toEqual(before);
  const { rows } = await db.query(
    "select distinct reminders_on, reminder_time from public.mandalas",
  );
  expect(rows).toEqual([{ reminders_on: true, reminder_time: '21:00:00' }]);
});
