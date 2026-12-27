import type { PGlite } from '@electric-sql/pglite';
import { afterAll, afterEach, beforeAll, beforeEach, expect } from 'vitest';
import { createDb } from './db.ts';

export { createDb };

export const USER_A = '00000000-0000-4000-8000-00000000000a';
export const USER_B = '00000000-0000-4000-8000-00000000000b';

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

/**
 * A signed-in user id, the authenticated role without a session, the anonymous
 * role, the server with the secret key, or the unrestricted superuser.
 */
export type Actor = { user: string } | 'no_session' | 'anon' | 'auth_admin' | 'service_role' | 'superuser';

async function become(db: PGlite, actor: Actor): Promise<void> {
  if (actor === 'superuser') return;
  const role = typeof actor !== 'string' || actor === 'no_session' ? 'authenticated' : actor;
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

/** The tables with rows of an account: all but the sending key of the server. */
export const accountTables = async (db: PGlite) =>
  (await publicTables(db)).filter((table) => table !== 'push_config');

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
  await insert(db, 'action_archives', {
    ...own,
    action_id: habit,
    archived_at: `${year}-01-03T12:00:00Z`,
    restored_at: `${year}-01-04T12:00:00Z`,
  });
  await insert(db, 'habit_logs', {
    ...own,
    action_id: habit,
    log_date: `${year}-01-02`,
    marked_at: `${year}-01-02T12:00:00Z`,
  });
  await insert(db, 'habit_seals', { ...own, action_id: habit, period: 1, expected: 3 });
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

/** A registration that passes the checks; any suffix gives another device. */
export const device = (name: string) => ({
  endpoint: `https://fcm.googleapis.com/fcm/send/${name}`,
  p256dh: `B${'a'.repeat(86)}`,
  auth: 'b'.repeat(22),
});

/** Two accounts, each with a row in every table. */
export async function seedAccounts(db: PGlite): Promise<{ a: Year; b: Year }> {
  const years: Year[] = [];
  for (const user of [USER_A, USER_B]) {
    await db.query('insert into auth.users (id) values ($1)', [user]);
    await insert(db, 'vision', { user_id: user, body: 'Vision' });
    await insert(db, 'processed_ops', { user_id: user, op_id: user, kind: 'mark', result: '{}' });
    const year = await seedYear(db, user, 2027);
    // Here and not in seedYear, which also seeds databases older than this table.
    const [action_a, action_b] = [year.habit, year.objective].sort();
    await insert(db, 'action_links', { user_id: user, plan_id: year.plan, action_a, action_b, kind: 'ok' });
    const id = await insert(db, 'push_devices', { user_id: user, ...device(user) });
    await insert(db, 'reminder_settings', { user_id: user });
    await insert(db, 'reminder_log', {
      user_id: user,
      device_id: id,
      local_date: '2027-01-02',
      kind: 'habit',
      ref: year.habit,
    });
    // These two are newer too.
    await insert(db, 'habit_mark_changes', {
      user_id: user,
      plan_id: year.plan,
      action_id: year.habit,
      log_date: '2027-01-02',
      changed_at: '2027-01-02T12:00:00Z',
    });
    await insert(db, 'account_backups', { user_id: user, backed_up_at: '2027-01-02T12:00:00Z' });
    years.push(year);
  }
  await db.query("insert into public.push_config (public_key, private_key) values ('publica', 'privada')");
  const [a, b] = years;
  if (!a || !b) throw new Error('seed failed');
  return { a, b };
}
