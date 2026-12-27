// Stage 7: the backup, and rebuilding an empty database from it.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { BACKUP_TABLES, restoreSql } from '../tools/restore.ts';
import { createDb, fails, publicTables, run, seedAccounts, seedYear, useDb, USER_A, USER_B } from './helpers';

const a = { user: USER_A };
const b = { user: USER_B };
const NASTY = `O'Brien \\' ; drop table public.year_plans; -- $$ \n ñ 🎯 "x"`;
const NOW = `create or replace function public.app_now() returns timestamptz
  language sql stable set search_path = '' as $$ select '2027-03-10T16:00:00Z'::timestamptz $$`;

/** What stays out: devices, what was sent to them, processed operations and the server key. */
const LEFT_OUT = ['processed_ops', 'push_config', 'push_devices', 'reminder_log'];

const context = useDb(async (db) => {
  await db.exec(NOW);
  const data = await seedAccounts(db);
  const closed = await seedYear(db, USER_A, 2026);
  await db.query("update public.year_plans set status = 'closed', closed_at = '2027-01-03T12:00:00Z' where id = $1", [
    closed.plan,
  ]);
  await db.query('update public.vision set body = $1 where user_id = $2', [NASTY, USER_A]);
  await db.query('update public.rewards set name = $1 where id = $2', [NASTY, data.a.reward]);
  return { ...data, closed };
});

interface Backup {
  format: string;
  version: number;
  exported_at: string;
  tables: Record<string, Record<string, unknown>[]>;
}

async function exportAs(db: PGlite, actor = a): Promise<Backup> {
  const { rows } = await run<{ v: Backup }>(db, actor, 'select public.export_backup() as v');
  return rows[0]!.v;
}

async function rowsOf(db: PGlite, user: string): Promise<string[]> {
  const rows: string[] = [];
  for (const table of BACKUP_TABLES) {
    const result = await db.query<{ r: string }>(
      `select to_jsonb(t)::text as r from public.${table} t where user_id = $1 order by 1`,
      [user],
    );
    rows.push(...result.rows.map((row) => `${table} ${row.r}`));
  }
  return rows;
}

/** What the screens show of every year. */
async function figures(db: PGlite, plans: string[]): Promise<unknown[]> {
  const out: unknown[] = [];
  for (const plan of plans) {
    for (const sql of [
      'select public.plan_progress($1) as v',
      'select public.year_summary($1) as v',
      'select public.week_review($1, null) as v',
    ]) {
      out.push((await run<{ v: unknown }>(db, a, sql, [plan])).rows[0]!.v);
    }
  }
  return out;
}

describe('export_backup', () => {
  it('decides about every table', async () => {
    const tables = await publicTables(context().db);
    expect([...BACKUP_TABLES].sort()).toEqual(tables.filter((table) => !LEFT_OUT.includes(table)));
    const backup = await exportAs(context().db);
    expect(Object.keys(backup.tables).sort()).toEqual([...BACKUP_TABLES].sort());
  });

  it('has all the rows of the caller and nothing else', async () => {
    const { db } = context();
    const backup = await exportAs(db);
    expect(backup).toMatchObject({ format: 'mi-plan', version: 1 });
    expect(Date.parse(backup.exported_at)).toBe(Date.parse('2027-03-10T16:00:00Z'));
    for (const table of BACKUP_TABLES) {
      const count = await db.query<{ n: number }>(
        `select count(*)::int as n from public.${table} where user_id = $1`,
        [USER_A],
      );
      expect(backup.tables[table]!.length, table).toBe(count.rows[0]!.n);
      expect(backup.tables[table]!.every((row) => row.user_id === USER_A), table).toBe(true);
    }
    expect(backup.tables.year_plans!.map((row) => row.year).sort()).toEqual([2026, 2027]);
    expect(JSON.stringify(backup)).not.toMatch(/privada|p256dh|fcm\.googleapis|@/);
  });

  it('is empty for a new account, and closed to the anonymous', async () => {
    const { db } = context();
    const id = '00000000-0000-4000-8000-00000000000c';
    await db.query('insert into auth.users (id) values ($1)', [id]);
    const backup = await exportAs(db, { user: id });
    expect(Object.values(backup.tables).flat()).toEqual([]);
    await fails(db, 'no_session', 'select public.export_backup()', [], 'P0001', 'not_found');
    await fails(db, 'anon', 'select public.export_backup()', [], '42501', 'permission denied');
  });
});

describe('the date of the last backup', () => {
  const last = async (actor = a) =>
    (await run<{ v: Date | null }>(context().db, actor, 'select public.last_backup() as v')).rows[0]!.v;

  it('is noted by account', async () => {
    const { db } = context();
    await db.query('delete from public.account_backups');
    expect(await last()).toBeNull();
    await run(db, a, 'select public.note_backup()');
    await run(db, a, 'select public.note_backup()');
    expect(await last()).toEqual(new Date('2027-03-10T16:00:00Z'));
    expect(await last(b)).toBeNull();
    await fails(db, 'no_session', 'select public.note_backup()', [], 'P0001', 'not_found');
    await fails(db, 'anon', 'select public.note_backup()', [], '42501', 'permission denied');
    await fails(db, 'anon', 'select public.last_backup()', [], '42501', 'permission denied');
  });
});

async function emptyDb(): Promise<PGlite> {
  const db = await createDb();
  await db.exec(NOW);
  await db.query('insert into auth.users (id) values ($1)', [USER_A]);
  return db;
}
/** As the owner of the tables, which is who runs it on the real project. */
async function restore(db: PGlite, sql: string): Promise<void> {
  await db.exec('set role migrator');
  try {
    await db.exec(sql);
  } finally {
    await db.exec('rollback; reset role');
  }
}

describe('restore', () => {
  it('rebuilds the same rows and the same figures, with the rules in force again', async () => {
    const { db, data } = context();
    const plans = [data.a.plan, data.closed.plan];
    const backup = JSON.parse(JSON.stringify(await exportAs(db))) as Backup;
    const target = await emptyDb();
    try {
      // What a new account may already have written.
      await target.query("insert into public.vision (user_id, body) values ($1, 'nueva')", [USER_A]);
      const sql = restoreSql(backup, USER_A);
      await restore(target, sql);
      expect(await rowsOf(target, USER_A)).toEqual(await rowsOf(db, USER_A));
      await target.exec('begin');
      expect(await figures(target, plans)).toEqual(await figures(db, plans));
      await target.exec('rollback');
      // The triggers are back.
      await expect(
        target.query("update public.year_plans set central_goal = 'x' where id = $1", [data.closed.plan]),
      ).rejects.toThrow('plan_closed');
      const disabled = await target.query("select 1 from pg_trigger where tgenabled = 'D'");
      expect(disabled.rows).toEqual([]);
      // Never on top of plans.
      await expect(restore(target, sql)).rejects.toThrow('user_has_plans');
      expect(await rowsOf(target, USER_A)).toEqual(await rowsOf(db, USER_A));
    } finally {
      await target.close();
    }
  }, 60_000);

  it('gives the rows to the account asked for', async () => {
    const { db } = context();
    const sql = restoreSql(await exportAs(db), USER_B);
    expect(sql).not.toContain(USER_A);
  });

  it.each([
    ['not a backup', (c: Backup) => ({ ...c, format: 'otro' })],
    ['another version', (c: Backup) => ({ ...c, version: 2 })],
    ['a missing table', ({ tables: { vision: _, ...tables }, ...c }: Backup) => ({ ...c, tables })],
    ['an unknown table', (c: Backup) => ({ ...c, tables: { ...c.tables, push_config: [] } })],
    ['a table that is not a list', (c: Backup) => ({ ...c, tables: { ...c.tables, vision: {} } })],
    ['a row that is not an object', (c: Backup) => ({ ...c, tables: { ...c.tables, vision: [1] } })],
    [
      'a column that is not a name',
      (c: Backup) => ({ ...c, tables: { ...c.tables, vision: [{ user_id: USER_A, 'body) select 1; --': '' }] } }),
    ],
    [
      'rows with different columns',
      (c: Backup) => ({ ...c, tables: { ...c.tables, rewards: [...c.tables.rewards!, { user_id: USER_A }] } }),
    ],
  ])('refuses %s', async (_, change) => {
    const backup = await exportAs(context().db);
    expect(() => restoreSql(change(backup), USER_A)).toThrow();
  });

  it('refuses a user that is not an identifier', async () => {
    const backup = await exportAs(context().db);
    expect(() => restoreSql(backup, "x'; drop schema public; --")).toThrow();
  });

  it('runs from the command line, reading a file and writing UTF-8', async () => {
    const backup = await exportAs(context().db);
    const dir = mkdtempSync(join(tmpdir(), 'restore-'));
    try {
      const input = join(dir, 'copia.json');
      const output = join(dir, 'restaurar.sql');
      // Some editors add a byte order mark.
      writeFileSync(input, `\uFEFF${JSON.stringify(backup)}`);
      const tool = fileURLToPath(new URL('../tools/restore.ts', import.meta.url));
      execFileSync(process.execPath, [tool, input, USER_A, output]);
      expect(readFileSync(output, 'utf8')).toBe(restoreSql(backup, USER_A));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
