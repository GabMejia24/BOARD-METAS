// 0004 goes on top of a database like the real one: an active plan with marks and
// archived things, and a closed year. Nothing already there may change.
import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createDb, migrate } from './db.ts';
import { fails, insert, publicTables, run, seedYear, USER_A, USER_B } from './helpers';

let db: PGlite;
beforeAll(async () => {
  db = await createDb('0004');
}, 60_000);
afterAll(async () => {
  await db.close();
});

/** Every row, without the columns 0004 adds. */
async function snapshot(tables: string[]): Promise<string[]> {
  const rows: string[] = [];
  for (const table of tables) {
    const result = await db.query<{ r: string }>(
      `select (to_jsonb(t) - 'mandala_id' - 'minutes')::text as r from public.${table} t order by 1`,
    );
    rows.push(...result.rows.map((row) => `${table} ${row.r}`));
  }
  return rows;
}

async function progress(user: string, plan: string): Promise<Record<string, unknown>> {
  await db.exec('begin');
  const { rows } = await run<{ v: Record<string, unknown> }>(db, { user }, 'select public.plan_progress($1) as v', [plan]);
  await db.exec('rollback');
  return rows[0]!.v;
}

it('gives every plan a mandala without changing points or progress', async () => {
  await db.exec(`create or replace function public.app_now() returns timestamptz
    language sql stable set search_path = '' as $$ select '2027-03-10T12:00:00-04:00'::timestamptz $$`);
  await db.query('insert into auth.users (id) values ($1), ($2)', [USER_A, USER_B]);
  const long = 'Meta muy larga '.repeat(10).trim();

  // A closed year, with an archived area, before the active one.
  const closed = await seedYear(db, USER_A, 2026);
  await insert(db, 'areas', {
    user_id: USER_A,
    plan_id: closed.plan,
    position: 2,
    name: 'Vieja',
    icon: 'casa',
    archived_at: '2026-06-01T12:00:00Z',
  });
  await db.query("update public.year_plans set status = 'closed', closed_at = now(), central_goal = $2 where id = $1", [
    closed.plan,
    long,
  ]);

  const active = await seedYear(db, USER_A, 2027);
  const own = { user_id: USER_A, plan_id: active.plan };
  await insert(db, 'areas', { ...own, position: 2, name: 'Vieja', icon: 'casa', archived_at: '2027-01-05T12:00:00Z' });
  for (const date of ['2027-03-08', '2027-03-09']) {
    await insert(db, 'habit_logs', { ...own, action_id: active.habit, log_date: date, marked_at: `${date}T12:00:00Z` });
  }
  const blank = await insert(db, 'year_plans', { user_id: USER_B, year: 2027, central_goal: '  ', timezone: 'UTC' });

  const tables = await publicTables(db);
  const before = await snapshot(tables);
  const earlier = await progress(USER_A, active.plan);
  const earlierClosed = await progress(USER_A, closed.plan);

  await migrate(db, '0004_mandalas.sql');

  expect(await snapshot(tables)).toEqual(before);
  const { mandalas, ...now } = await progress(USER_A, active.plan);
  expect(now).toEqual(earlier);
  expect(mandalas).toMatchObject([{ progress: now.center }]);
  expect(await progress(USER_A, closed.plan)).toMatchObject(earlierClosed);
  expect((earlier.points as { balance: number }).balance).not.toBe(0);

  const { rows } = await db.query<{ plan_id: string; position: number; name: string; icon: string; goal: string }>(
    'select plan_id, position, name, icon, goal from public.mandalas order by goal',
  );
  expect(rows).toHaveLength(3);
  expect(rows).toEqual(
    expect.arrayContaining([
      { plan_id: active.plan, position: 1, name: 'Meta 2027', icon: 'estrella', goal: 'Meta 2027' },
      { plan_id: closed.plan, position: 1, name: long.slice(0, 40), icon: 'estrella', goal: long },
      { plan_id: blank, position: 1, name: 'Mi meta', icon: 'estrella', goal: '  ' },
    ]),
  );
  const orphans = await db.query(
    `select 1 from public.areas r join public.mandalas m on m.id = r.mandala_id and m.plan_id = r.plan_id`,
  );
  expect(orphans.rows).toHaveLength(4);

  // The guards are back on.
  await db.exec('begin');
  await fails(db, 'superuser', 'update public.areas set name = name where plan_id = $1', [closed.plan], 'P0001', 'plan_closed');
  await fails(
    db,
    'superuser',
    'update public.areas set name = name where plan_id = $1 and archived_at is not null',
    [active.plan],
    'P0001',
    'area_archived',
  );
  await db.exec('rollback');
}, 60_000);
