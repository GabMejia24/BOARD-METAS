import { readdirSync, readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, afterEach, beforeAll, beforeEach, expect } from 'vitest';

export const USER_A = '00000000-0000-4000-8000-00000000000a';
export const USER_B = '00000000-0000-4000-8000-00000000000b';

/**
 * The parts of Supabase the migration relies on. `migrator` stands in for
 * Supabase's `postgres` role: not a superuser, owns the public tables. New objects
 * it creates get the broad default privileges Supabase hands out, so the
 * migration's `revoke` is really exercised. `auth_admin` stands in for the role
 * that deletes accounts and has no rights at all on `public`.
 */
const SUPABASE_STUB = `
  create role anon nologin;
  create role authenticated nologin;
  create role migrator nologin;
  create role auth_admin nologin;

  create schema auth;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as $$
    select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
  $$;
  grant usage on schema auth to anon, authenticated, migrator, auth_admin;
  grant select, references on auth.users to migrator;
  grant select, delete on auth.users to auth_admin;

  grant usage, create on schema public to migrator;
  grant usage on schema public to anon, authenticated;
  alter default privileges for role migrator in schema public
    grant all on tables to anon, authenticated;
  alter default privileges for role migrator in schema public
    grant all on sequences to anon, authenticated;
  alter default privileges for role migrator in schema public
    grant all on functions to anon, authenticated;
`;

export async function createDb(): Promise<PGlite> {
  const db = await PGlite.create();
  await db.exec(SUPABASE_STUB);
  const dir = new URL('../migrations/', import.meta.url);
  await db.exec('set role migrator');
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(new URL(file, dir), 'utf8'));
  }
  await db.exec('reset role');
  return db;
}

/** One database per test file; every test runs in a transaction that is rolled back. */
export function useDb<T>(seed: (db: PGlite) => Promise<T>): () => { db: PGlite; data: T } {
  let context: { db: PGlite; data: T } | undefined;
  beforeAll(async () => {
    const db = await createDb();
    context = { db, data: await seed(db) };
  }, 60_000);
  beforeEach(async () => {
    await context?.db.exec('begin');
  });
  afterEach(async () => {
    await context?.db.exec('rollback');
  });
  afterAll(async () => {
    await context?.db.close();
  });
  return () => {
    if (!context) throw new Error('database not ready');
    return context;
  };
}

/** A signed-in user id, the anonymous role, or the unrestricted superuser. */
export type Actor = { user: string } | 'anon' | 'auth_admin' | 'superuser';

async function become(db: PGlite, actor: Actor): Promise<void> {
  if (actor === 'superuser') return;
  const role = typeof actor === 'string' ? actor : 'authenticated';
  const claims = typeof actor === 'string' ? '' : JSON.stringify({ sub: actor.user, role });
  await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
  await db.exec(`set local role ${role}`);
}

/** Runs a statement as `actor` inside the current test transaction. */
export async function run<R = Record<string, unknown>>(
  db: PGlite,
  actor: Actor,
  sql: string,
  params: unknown[] = [],
): Promise<{ rows: R[]; affected: number }> {
  await become(db, actor);
  const result = await db.query<R>(sql, params);
  await db.exec('reset role');
  return { rows: result.rows, affected: result.affectedRows ?? 0 };
}

/** Asserts that the statement fails with this SQLSTATE and message, leaving the transaction usable. */
export async function fails(
  db: PGlite,
  actor: Actor,
  sql: string,
  params: unknown[],
  code: string,
  message: string,
): Promise<void> {
  await db.exec('savepoint expected_failure');
  let error: unknown;
  try {
    await become(db, actor);
    await db.query(sql, params);
  } catch (caught) {
    error = caught;
  }
  // Also restores the role and the claims set since the savepoint.
  await db.exec('rollback to savepoint expected_failure; release savepoint expected_failure');
  expect(error, `expected "${message}" from: ${sql}`).toMatchObject({
    code,
    message: expect.stringContaining(message),
  });
}

export async function insert(db: PGlite, table: string, row: Record<string, unknown>): Promise<string> {
  const columns = Object.keys(row);
  const placeholders = columns.map((_, i) => `$${i + 1}`);
  const result = await db.query<{ id?: string }>(
    `insert into public.${table} (${columns.join(', ')}) values (${placeholders.join(', ')}) returning *`,
    Object.values(row),
  );
  return result.rows[0]?.id ?? '';
}

export async function publicTables(db: PGlite): Promise<string[]> {
  const result = await db.query<{ name: string }>(
    `select c.relname as name from pg_class c
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
      order by 1`,
  );
  return result.rows.map((row) => row.name);
}

export interface Year {
  plan: string;
  area: string;
  habit: string;
  objective: string;
  reward: string;
}

/** Puts at least one row in every year table. */
export async function seedYear(db: PGlite, user: string, year: number): Promise<Year> {
  const plan = await insert(db, 'year_plans', {
    user_id: user,
    year,
    status: 'active',
    central_goal: `Meta ${year}`,
    timezone: 'America/Santo_Domingo',
    starts_on: `${year}-01-01`,
  });
  const own = { user_id: user, plan_id: plan };
  const area = await insert(db, 'areas', { ...own, position: 1, name: 'Salud', icon: 'heart' });
  const action = { ...own, area_id: area, icon: 'run', starts_on: `${year}-01-01` };
  const habit = await insert(db, 'actions', { ...action, position: 1, kind: 'habit', title: 'Correr' });
  const objective = await insert(db, 'actions', {
    ...action,
    position: 2,
    kind: 'objective',
    title: 'Chequeo',
    due_on: `${year}-06-30`,
    size: 'small',
  });
  await insert(db, 'habit_schedules', {
    ...own,
    action_id: habit,
    mode: 'times',
    times: 3,
    effective_from: `${year}-01-01`,
  });
  await insert(db, 'habit_pauses', {
    ...own,
    action_id: habit,
    starts_on: `${year}-02-01`,
    ends_on: `${year}-02-07`,
  });
  await insert(db, 'habit_logs', {
    ...own,
    action_id: habit,
    log_date: `${year}-01-02`,
    marked_at: `${year}-01-02T12:00:00Z`,
  });
  await insert(db, 'objective_steps', { ...own, action_id: objective, position: 1, title: 'Pedir cita' });
  const reward = await insert(db, 'rewards', { ...own, name: 'Cine', icon: 'film', cost: 300 });
  await insert(db, 'redemptions', { ...own, reward_id: reward, reward_name: 'Cine', cost: 300 });
  // The first Monday of the year.
  const monday = await db.query<{ d: string }>(
    "select (date_trunc('week', make_date($1, 1, 7))::date)::text as d",
    [year],
  );
  await insert(db, 'weekly_reviews', { ...own, week_start: monday.rows[0]?.d });
  return { plan, area, habit, objective, reward };
}

/** Two accounts, each with a row in every table. */
export async function seedAccounts(db: PGlite): Promise<{ a: Year; b: Year }> {
  const years: Year[] = [];
  for (const user of [USER_A, USER_B]) {
    await db.query('insert into auth.users (id) values ($1)', [user]);
    await insert(db, 'vision', { user_id: user, body: 'Vision' });
    await insert(db, 'processed_ops', { user_id: user, op_id: user, kind: 'mark', result: '{}' });
    years.push(await seedYear(db, user, 2027));
  }
  const [a, b] = years;
  if (!a || !b) throw new Error('seed failed');
  return { a, b };
}
