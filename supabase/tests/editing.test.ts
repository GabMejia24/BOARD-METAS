import { describe, expect, it } from 'vitest';
import { accountTables, createDb, fails, insert, run, seedAccounts, useDb, USER_A, USER_B } from './helpers';
import { migrate } from './db.ts';

const context = useDb(seedAccounts);
const a = { user: USER_A };

const sql = async (text: string, params: unknown[] = []) => (await context().db.query(text, params)).rows;
const direct = (text: string, params: unknown[], message: string, code = 'P0001') =>
  fails(context().db, a, text, params, code, message);

const STEP_WRITES = (): [string, unknown[]][] => {
  const { plan, objective } = context().data.a;
  return [
    ["insert into public.objective_steps (plan_id, action_id, position, title) values ($1, $2, 9, 'X')", [plan, objective]],
    ["update public.objective_steps set title = 'X' where action_id = $1", [objective]],
    ['delete from public.objective_steps where action_id = $1', [objective]],
  ];
};

describe('rules that also hold for direct writes', () => {
  it('an archived action and its steps are not edited', async () => {
    const { habit, objective } = context().data.a;
    await sql('update public.actions set archived_at = now() where id in ($1, $2)', [habit, objective]);
    await direct("update public.actions set title = 'X' where id = $1", [habit], 'action_archived');
    for (const [text, params] of STEP_WRITES()) await direct(text, params, 'action_archived');
  });

  it('a client cannot pretend to be deleting the action', async () => {
    const { objective } = context().data.a;
    await sql('update public.actions set archived_at = now() where id = $1', [objective]);
    await sql("select set_config('app.deleting_action', $1, true)", [objective]);
    await direct('delete from public.objective_steps where action_id = $1', [objective], 'action_archived');
  });

  it('the steps of a completed objective do not change', async () => {
    const { objective } = context().data.a;
    await sql("update public.actions set completed_on = '2027-03-01', points_awarded = 50 where id = $1", [objective]);
    for (const [text, params] of STEP_WRITES()) await direct(text, params, 'objective_completed');
  });

  it('an archived area is not edited and takes no actions', async () => {
    const { area, plan } = context().data.a;
    await sql('update public.areas set archived_at = now() where id = $1', [area]);
    await direct("update public.areas set name = 'X' where id = $1", [area], 'area_archived');
    await fails(
      context().db,
      'superuser',
      `insert into public.actions (user_id, plan_id, area_id, position, kind, title, icon, starts_on)
       values ($1, $2, $3, 5, 'habit', 'X', 'x', '2027-01-01')`,
      [USER_A, plan, area],
      'P0001',
      'area_archived',
    );
  });

  it('a step is done only while the year is active', async () => {
    const { plan, objective } = context().data.a;
    const done = 'update public.objective_steps set done = true where action_id = $1';
    expect((await run(context().db, a, done, [objective])).affected).toBe(1);
    await sql('update public.objective_steps set done = false where action_id = $1', [objective]);
    await sql("update public.year_plans set status = 'preparation' where id = $1", [plan]);
    await direct(done, [objective], 'plan_not_active');
  });

  it('a client deletes its own pending steps', async () => {
    const { objective } = context().data.a;
    const result = await run(context().db, a, 'delete from public.objective_steps where action_id = $1', [objective]);
    expect(result.affected).toBe(1);
  });

  it.each([
    ['areas', 'name'],
    ['actions', 'title'],
    ['objective_steps', 'title'],
    ['rewards', 'name'],
  ])('%s.%s cannot be only blanks', async (table, column) => {
    await direct(`update public.${table} set ${column} = E'  \\t\\n'`, [], `${table}_${column}_not_blank`, '23514');
  });

  it.each(['2026-12-31', '2028-01-01'])('a completion on %s is outside the plan year', async (date) => {
    await fails(
      context().db,
      'superuser',
      'update public.actions set completed_on = $1, points_awarded = 1 where id = $2',
      [date, context().data.a.objective],
      'P0001',
      'completed_on_outside_plan_year',
    );
  });

  it('one open interval per action, which does not end before it starts', async () => {
    const { plan, habit } = context().data.a;
    const open = `insert into public.action_archives (user_id, plan_id, action_id, archived_at, restored_at)
      values ($1, $2, $3, '2027-03-02', $4)`;
    await sql(open, [USER_A, plan, habit, null]);
    await fails(context().db, 'superuser', open, [USER_A, plan, habit, null], '23505', 'action_archives_open');
    await fails(context().db, 'superuser', open, [USER_A, plan, habit, '2027-03-01'], '23514', 'action_archives_order');
  });

  it('the client has no clock of the database to call', async () => {
    await direct('select public.app_now()', [], 'permission denied for function', '42501');
  });
});

it('the account is deleted with archived and completed things in a closed year', async () => {
  const { db, data } = context();
  await sql("update public.actions set completed_on = '2027-03-01', points_awarded = 50 where id = $1", [
    data.a.objective,
  ]);
  await sql('update public.actions set archived_at = now() where id = $1', [data.a.objective]);
  await sql('update public.areas set archived_at = now() where id = $1', [data.a.area]);
  await sql("update public.year_plans set status = 'closed', closed_at = now() where id = $1", [data.a.plan]);

  await run(db, 'auth_admin', 'delete from auth.users where id = $1', [USER_A]);
  await db.exec('set constraints all immediate');

  for (const table of await accountTables(db)) {
    expect(await sql(`select 1 from public.${table} where user_id = $1`, [USER_A]), table).toEqual([]);
    expect((await sql(`select 1 from public.${table} where user_id = $1`, [USER_B])).length, table).toBeGreaterThan(0);
  }
});

it('applies over the base schema with rows already in it', async () => {
  const db = await createDb('0002');
  try {
    await db.query('insert into auth.users (id) values ($1)', [USER_A]);
    const plan = await insert(db, 'year_plans', { user_id: USER_A, year: 2027 });
    const own = { user_id: USER_A, plan_id: plan };
    const area = await insert(db, 'areas', { ...own, position: 1, name: '  ', icon: 'x' });
    const action = await insert(db, 'actions', {
      ...own,
      area_id: area,
      position: 1,
      kind: 'habit',
      title: ' ',
      icon: 'x',
      starts_on: '2027-01-01',
      archived_at: '2027-02-01T00:00:00Z',
    });

    await migrate(db, '0002_editing.sql');

    const { rows } = await db.query(
      `select r.name, a.title, x.restored_at from public.action_archives x
         join public.actions a on a.id = x.action_id join public.areas r on r.id = a.area_id
        where x.action_id = $1`,
      [action],
    );
    expect(rows).toEqual([{ name: 'Sin nombre', title: 'Sin nombre', restored_at: null }]);
  } finally {
    await db.close();
  }
}, 60_000);

it('renames blank names in a closed year too, and leaves it closed', async () => {
  const db = await createDb('0002');
  try {
    await db.query('insert into auth.users (id) values ($1)', [USER_A]);
    const plan = await insert(db, 'year_plans', { user_id: USER_A, year: 2027, timezone: 'UTC', starts_on: '2027-01-01' });
    const own = { user_id: USER_A, plan_id: plan };
    const area = await insert(db, 'areas', { ...own, position: 1, name: ' ', icon: 'x' });
    const action = await insert(db, 'actions', {
      ...own,
      area_id: area,
      position: 1,
      kind: 'objective',
      title: ' ',
      icon: 'x',
      starts_on: '2027-01-01',
      due_on: '2027-06-30',
      size: 'small',
    });
    await insert(db, 'objective_steps', { ...own, action_id: action, position: 1, title: ' ' });
    await insert(db, 'rewards', { ...own, name: ' ', icon: 'x', cost: 1 });
    await db.query("update public.year_plans set status = 'closed', closed_at = now() where id = $1", [plan]);

    await migrate(db, '0002_editing.sql');

    const { rows } = await db.query<{ n: string }>(
      `select name as n from public.areas union all select title from public.actions
       union all select title from public.objective_steps union all select name from public.rewards`,
    );
    expect(rows.map((row) => row.n)).toEqual(Array(4).fill('Sin nombre'));
    for (const table of ['areas', 'actions', 'objective_steps', 'rewards']) {
      await expect(db.query(`update public.${table} set user_id = user_id`), table).rejects.toThrow('plan_closed');
    }
  } finally {
    await db.close();
  }
}, 60_000);
