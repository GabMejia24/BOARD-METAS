import type { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { fails, publicTables, run, seedAccounts, useDb, USER_A, USER_B } from './helpers';

const context = useDb(seedAccounts);
const a = { user: USER_A };

async function close(db: PGlite, plan: string) {
  await db.query("update public.year_plans set status = 'closed', closed_at = now() where id = $1", [plan]);
}

async function yearTables(db: PGlite): Promise<string[]> {
  const { rows } = await db.query<{ t: string }>(
    `select table_name as t from information_schema.columns
      where table_schema = 'public' and column_name = 'plan_id' order by 1`,
  );
  return rows.map((row) => row.t);
}

async function rowsOf(db: PGlite, table: string, user: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int as n from public.${table} where user_id = $1`,
    [user],
  );
  return rows[0]?.n ?? -1;
}

describe('a closed year', () => {
  it('rejects insert, update and delete in every year table, even for privileged roles', async () => {
    const { db, data } = context();
    await close(db, data.a.plan);
    const tables = await yearTables(db);
    expect(tables).toHaveLength(9);
    for (const table of tables) {
      const where = `where plan_id = '${data.a.plan}'`;
      for (const sql of [
        `insert into public.${table} select * from public.${table} ${where} limit 1`,
        `update public.${table} set user_id = user_id ${where}`,
        `delete from public.${table} ${where}`,
      ]) {
        await fails(db, 'superuser', sql, [], 'P0001', 'plan_closed');
      }
    }
    for (const sql of [
      'update public.year_plans set central_goal = central_goal where id = $1',
      "update public.year_plans set status = 'active', closed_at = null where id = $1",
      'delete from public.year_plans where id = $1',
    ]) {
      await fails(db, 'superuser', sql, [data.a.plan], 'P0001', 'plan_closed');
    }
  });

  it('cannot be inserted already closed, even by a privileged role', async () => {
    await fails(
      context().db,
      'superuser',
      'insert into public.year_plans (user_id, year, status, starts_on, timezone, closed_at) values ($1, 2030, $2, $3, $4, now())',
      [USER_A, 'closed', '2030-01-01', 'UTC'],
      'P0001',
      'plan_closed',
    );
  });

  it('rejects every direct write its owner is otherwise allowed', async () => {
    const { db, data } = context();
    await close(db, data.a.plan);
    const { plan, area, objective } = data.a;
    const writes: [string, unknown[]][] = [
      ["update public.year_plans set central_goal = 'x' where id = $1", [plan]],
      ["insert into public.areas (plan_id, position, name, icon) values ($1, 2, 'X', 'x')", [plan]],
      ["update public.areas set name = 'X' where plan_id = $1", [plan]],
      [
        `insert into public.actions (plan_id, area_id, position, kind, title, icon, starts_on)
         values ($1, $2, 3, 'habit', 'X', 'x', '2027-01-01')`,
        [plan, area],
      ],
      ["update public.actions set title = 'X' where plan_id = $1", [plan]],
      [
        "insert into public.objective_steps (plan_id, action_id, position, title) values ($1, $2, 2, 'X')",
        [plan, objective],
      ],
      ['update public.objective_steps set done = true where plan_id = $1', [plan]],
      ["insert into public.rewards (plan_id, name, icon, cost) values ($1, 'X', 'x', 1)", [plan]],
      ['update public.rewards set cost = 1 where plan_id = $1', [plan]],
      ["insert into public.weekly_reviews (plan_id, week_start) values ($1, '2027-02-01')", [plan]],
      ["update public.weekly_reviews set worked = 'X' where plan_id = $1", [plan]],
    ];
    for (const [sql, params] of writes) {
      await fails(db, a, sql, params, 'P0001', 'plan_closed');
    }
  });

  it('can still be read, and does not block another account', async () => {
    const { db, data } = context();
    await close(db, data.a.plan);
    const read = await run(db, a, 'select * from public.areas');
    expect(read.rows).toHaveLength(1);
    const other = await run(db, { user: USER_B }, "update public.areas set name = 'Y'");
    expect(other.affected).toBe(1);
  });
});

describe('deleting the account', () => {
  it.each(['active', 'closed'])('removes everything with an %s plan', async (status) => {
    const { db, data } = context();
    if (status === 'closed') await close(db, data.a.plan);
    const tables = await publicTables(db);
    for (const table of tables) expect(await rowsOf(db, table, USER_A), table).toBeGreaterThan(0);

    await run(db, 'auth_admin', 'delete from auth.users where id = $1', [USER_A]);
    // Runs the deferred foreign key checks the rollback would otherwise skip.
    await db.exec('set constraints all immediate');

    for (const table of tables) {
      expect(await rowsOf(db, table, USER_A), table).toBe(0);
      expect(await rowsOf(db, table, USER_B), table).toBeGreaterThan(0);
    }
  });

  it('is not something a signed-in user can do from SQL', async () => {
    const { db } = context();
    await fails(db, a, 'delete from auth.users where id = $1', [USER_A], '42501', 'permission denied for table users');
  });
});
