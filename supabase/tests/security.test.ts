import type { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { fails, publicTables, run, seedAccounts, useDb, USER_A, USER_B } from './helpers';

const context = useDb(seedAccounts);
const a = { user: USER_A };
const b = { user: USER_B };

/** The only direct writes a signed-in user may make. A table not listed here is read-only. */
const WRITES: Record<string, { insert: string[]; update: string[] }> = {
  vision: { insert: ['body'], update: ['body'] },
  year_plans: { insert: ['central_goal', 'timezone', 'year'], update: ['central_goal'] },
  areas: { insert: ['icon', 'name', 'plan_id', 'position'], update: ['icon', 'name', 'position'] },
  rewards: {
    insert: ['archived_at', 'cost', 'icon', 'name', 'plan_id'],
    update: ['archived_at', 'cost', 'icon', 'name'],
  },
  actions: {
    insert: ['area_id', 'due_on', 'icon', 'kind', 'plan_id', 'position', 'size', 'starts_on', 'title'],
    update: ['due_on', 'icon', 'size', 'title'],
  },
  objective_steps: {
    insert: ['action_id', 'done', 'plan_id', 'position', 'title'],
    update: ['done', 'position', 'title'],
  },
  weekly_reviews: {
    insert: ['adjust', 'hindered', 'plan_id', 'week_start', 'worked'],
    update: ['adjust', 'hindered', 'worked'],
  },
};

const PRIVILEGES = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];

async function tablePrivileges(db: PGlite, role: string, table: string): Promise<string[]> {
  const { rows } = await db.query<{ p: string }>(
    'select p from unnest($1::text[]) p where has_table_privilege($2, $3, p)',
    [`{${PRIVILEGES.join(',')}}`, role, `public.${table}`],
  );
  return rows.map((row) => row.p);
}

async function columnsWith(db: PGlite, role: string, table: string, privilege: string): Promise<string[]> {
  const { rows } = await db.query<{ c: string }>(
    `select attname as c from pg_attribute
      where attrelid = $1::regclass and attnum > 0 and not attisdropped
        and has_column_privilege($2, attrelid, attnum, $3)
      order by 1`,
    [`public.${table}`, role, privilege],
  );
  return rows.map((row) => row.c);
}

async function snapshot(db: PGlite, table: string): Promise<string[]> {
  const { rows } = await db.query<{ r: string }>(
    `select to_jsonb(t)::text as r from public.${table} t where user_id = $1 order by 1`,
    [USER_A],
  );
  return rows.map((row) => row.r);
}

describe('every public table', () => {
  it('includes all the tables of the design', async () => {
    expect(await publicTables(context().db)).toEqual([
      'actions',
      'areas',
      'habit_logs',
      'habit_pauses',
      'habit_schedules',
      'objective_steps',
      'processed_ops',
      'redemptions',
      'rewards',
      'vision',
      'weekly_reviews',
      'year_plans',
    ]);
  });

  it('has RLS enabled, and there are no views that could skip it', async () => {
    const { db } = context();
    const { rows } = await db.query(
      `select relname from pg_class
        where relnamespace = 'public'::regnamespace
          and ((relkind in ('r', 'p') and not relrowsecurity)
            or relkind in ('m', 'f')
            or (relkind = 'v' and not coalesce(reloptions @> array['security_invoker=true'], false)))`,
    );
    expect(rows).toEqual([]);
  });

  it('gives anon nothing', async () => {
    const { db } = context();
    for (const table of await publicTables(db)) {
      expect(await tablePrivileges(db, 'anon', table), table).toEqual([]);
      for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) {
        expect(await columnsWith(db, 'anon', table, privilege), table).toEqual([]);
      }
      await fails(db, 'anon', `select * from public.${table}`, [], '42501', `permission denied for table ${table}`);
      await fails(db, 'anon', `delete from public.${table}`, [], '42501', `permission denied for table ${table}`);
    }
  });

  it('gives authenticated select plus exactly the listed columns', async () => {
    const { db } = context();
    for (const table of await publicTables(db)) {
      const expected = WRITES[table] ?? { insert: [], update: [] };
      expect(await tablePrivileges(db, 'authenticated', table), table).toEqual(['SELECT']);
      expect(await columnsWith(db, 'authenticated', table, 'INSERT'), table).toEqual(expected.insert);
      expect(await columnsWith(db, 'authenticated', table, 'UPDATE'), table).toEqual(expected.update);
      expect(await columnsWith(db, 'authenticated', table, 'REFERENCES'), table).toEqual([]);
    }
  });

  it('shows each account its own rows only', async () => {
    const { db } = context();
    for (const table of await publicTables(db)) {
      for (const [actor, id] of [
        [a, USER_A],
        [b, USER_B],
      ] as const) {
        const { rows } = await run<{ user_id: string }>(db, actor, `select user_id from public.${table}`);
        // Not empty: otherwise the isolation checks would prove nothing.
        expect(rows.length, `${table} needs seed data`).toBeGreaterThan(0);
        expect(new Set(rows.map((row) => row.user_id)), table).toEqual(new Set([id]));
      }
    }
  });

  it('does not let account B change or delete rows of account A', async () => {
    const { db } = context();
    for (const table of await publicTables(db)) {
      const before = await snapshot(db, table);
      for (const column of await columnsWith(db, 'authenticated', table, 'UPDATE')) {
        const result = await run(
          db,
          b,
          `update public.${table} set "${column}" = "${column}" where user_id = $1`,
          [USER_A],
        );
        expect(result.affected, `${table}.${column}`).toBe(0);
      }
      await fails(db, b, `delete from public.${table}`, [], '42501', `permission denied for table ${table}`);
      await fails(
        db,
        b,
        `insert into public.${table} (user_id) values ($1)`,
        [USER_A],
        '42501',
        `permission denied for table ${table}`,
      );
      expect(await snapshot(db, table), table).toEqual(before);
    }
  });

  it('rejects rows written in another name even if a column grant slipped through', async () => {
    const { db } = context();
    for (const table of await publicTables(db)) {
      await db.exec(`grant insert on public.${table} to authenticated`);
      await fails(
        db,
        b,
        `insert into public.${table} (user_id) values ($1)`,
        [USER_A],
        '42501',
        'violates row-level security policy',
      );
    }
  });

  it('has a user_id that defaults to the caller and cascades with the account', async () => {
    const { db } = context();
    for (const table of await publicTables(db)) {
      const { rows } = await db.query(
        `select 1 from pg_attribute att
           join pg_attrdef def on def.adrelid = att.attrelid and def.adnum = att.attnum
           join pg_constraint fk on fk.conrelid = att.attrelid and fk.contype = 'f'
            and fk.confrelid = 'auth.users'::regclass and fk.conkey = array[att.attnum]
          where att.attrelid = $1::regclass and att.attname = 'user_id' and att.attnotnull
            and pg_get_expr(def.adbin, def.adrelid) = 'auth.uid()' and fk.confdeltype = 'c'`,
        [`public.${table}`],
      );
      expect(rows.length, table).toBe(1);
    }
  });
});

describe('every public function', () => {
  it('pins search_path, is not security definer and is closed to anon', async () => {
    const { rows } = await context().db.query(
      `select proname from pg_proc
        where pronamespace = 'public'::regnamespace
          and (prosecdef
            or not coalesce(proconfig @> array['search_path=""'], false)
            or has_function_privilege('anon', oid, 'execute'))`,
    );
    expect(rows).toEqual([]);
  });

  it('lets authenticated call only the date functions', async () => {
    const { rows } = await context().db.query<{ proname: string }>(
      `select proname from pg_proc
        where pronamespace = 'public'::regnamespace
          and has_function_privilege('authenticated', oid, 'execute')
        order by 1`,
    );
    expect(rows.map((row) => row.proname)).toEqual(['can_mark', 'local_date', 'week_quota', 'week_start']);
  });
});

describe('writes a signed-in user can make', () => {
  it('fills user_id by itself through the whole year', async () => {
    const { db, data } = context();
    const plan = await run<{ id: string; status: string; user_id: string }>(
      db,
      a,
      "insert into public.year_plans (year, central_goal, timezone) values (2028, 'Meta', 'UTC') returning *",
    );
    expect(plan.rows[0]).toMatchObject({ status: 'preparation', user_id: USER_A });
    const planId = plan.rows[0]?.id;
    const area = await run<{ id: string }>(
      db,
      a,
      "insert into public.areas (plan_id, position, name, icon) values ($1, 1, 'Salud', 'heart') returning id",
      [planId],
    );
    const action = await run<{ id: string }>(
      db,
      a,
      `insert into public.actions (plan_id, area_id, position, kind, title, icon, starts_on, due_on, size)
       values ($1, $2, 1, 'objective', 'Leer', 'book', '2028-01-01', '2028-12-31', 'large') returning id`,
      [planId, area.rows[0]?.id],
    );
    await run(
      db,
      a,
      "insert into public.objective_steps (plan_id, action_id, position, title) values ($1, $2, 1, 'Paso')",
      [planId, action.rows[0]?.id],
    );
    await run(db, a, "insert into public.rewards (plan_id, name, icon, cost) values ($1, 'Cena', 'food', 1500)", [
      planId,
    ]);
    await run(db, a, "insert into public.weekly_reviews (plan_id, week_start) values ($1, '2028-01-03')", [planId]);
    const updated = await run(db, a, "update public.year_plans set central_goal = 'Otra' where id = $1", [
      data.a.plan,
    ]);
    expect(updated.affected).toBe(1);
  });

  it('stamps the vision when it changes', async () => {
    const { db } = context();
    const { rows } = await run<{ fresh: boolean }>(
      db,
      a,
      "update public.vision set body = 'Nueva' returning updated_at = now() as fresh",
    );
    expect(rows).toEqual([{ fresh: true }]);
  });

  it.each([
    ["update public.year_plans set status = 'closed'", 'year_plans'],
    ["update public.year_plans set closed_at = now()", 'year_plans'],
    ["update public.year_plans set timezone = 'UTC'", 'year_plans'],
    ["insert into public.year_plans (year, status) values (2029, 'active')", 'year_plans'],
    ["update public.actions set completed_on = '2027-03-01'", 'actions'],
    ['update public.actions set points_awarded = 400', 'actions'],
    ['update public.actions set archived_at = now()', 'actions'],
    ['insert into public.habit_logs default values', 'habit_logs'],
    ['update public.habit_logs set marked_at = now()', 'habit_logs'],
    ['delete from public.habit_logs', 'habit_logs'],
    ['insert into public.redemptions default values', 'redemptions'],
    ['update public.redemptions set cost = 1', 'redemptions'],
    ['insert into public.habit_schedules default values', 'habit_schedules'],
    ['insert into public.habit_pauses default values', 'habit_pauses'],
    ['insert into public.processed_ops default values', 'processed_ops'],
    ['truncate public.areas', 'areas'],
  ])('cannot %s', async (sql, table) => {
    await fails(context().db, a, sql, [], '42501', `permission denied for table ${table}`);
  });
});

describe('writing into the plan of another account', () => {
  const attempts = [
    ['areas', "insert into public.areas (plan_id, position, name, icon) values ($1, 2, 'X', 'x')"],
    ['rewards', "insert into public.rewards (plan_id, name, icon, cost) values ($1, 'X', 'x', 1)"],
    ['weekly_reviews', "insert into public.weekly_reviews (plan_id, week_start) values ($1, '2027-02-01')"],
  ] as const;

  it.each(attempts)('B cannot insert into %s of A with its own user_id', async (table, sql) => {
    const { db, data } = context();
    await fails(db, b, sql, [data.a.plan], '23503', `${table}_plan_id_user_id_fkey`);
  });

  it('B cannot hang actions or steps from rows of A, in either plan', async () => {
    const { db, data } = context();
    const action = `insert into public.actions (plan_id, area_id, position, kind, title, icon, starts_on)
      values ($1, $2, 5, 'habit', 'X', 'x', '2027-01-01')`;
    await fails(db, b, action, [data.a.plan, data.a.area], '23503', 'violates foreign key constraint');
    await fails(db, b, action, [data.b.plan, data.a.area], '23503', 'actions_area_id_plan_id_fkey');
    const step = `insert into public.objective_steps (plan_id, action_id, position, title) values ($1, $2, 9, 'X')`;
    await fails(db, b, step, [data.b.plan, data.a.objective], '23503', 'objective_steps_action_id_plan_id_fkey');
  });
});
