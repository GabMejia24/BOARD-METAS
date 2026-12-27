// Stage 5: redeeming, undoing, archiving rewards and the weekly pace.
import { beforeEach, describe, expect, it } from 'vitest';
import { fails, insert, run, useDb, USER_A, USER_B, type Actor } from './helpers';

const a = { user: USER_A };
const b = { user: USER_B };
const ZONE = 'America/Santo_Domingo';

interface Ids {
  plan: string;
  daily: string;
  weekly: string;
  objective: string;
  reward: string;
  other: string;
  planB: string;
  rewardB: string;
}

const context = useDb<Ids>(async (db) => {
  await db.query('insert into auth.users (id) values ($1), ($2)', [USER_A, USER_B]);
  const account = async (user: string) => {
    const plan = await insert(db, 'year_plans', {
      user_id: user,
      year: 2027,
      status: 'active',
      central_goal: 'Meta',
      timezone: ZONE,
      starts_on: '2027-01-01',
      activated_at: '2026-12-20T12:00:00-04:00',
    });
    const own = { user_id: user, plan_id: plan };
    const area = await insert(db, 'areas', { ...own, position: 1, name: 'Salud', icon: 'heart' });
    const action = { ...own, area_id: area, icon: 'x', starts_on: '2027-01-01' };
    const habit = async (position: number, title: string, schedule: Record<string, unknown>) => {
      const id = await insert(db, 'actions', { ...action, position, kind: 'habit', title });
      await insert(db, 'habit_schedules', { ...own, action_id: id, effective_from: '2027-01-01', ...schedule });
      return id;
    };
    const daily = await habit(1, 'Verduras', { mode: 'days', weekdays: '{1,2,3,4,5}' });
    const weekly = await habit(2, 'Correr', { mode: 'times', times: 3 });
    const objective = await insert(db, 'actions', {
      ...action,
      position: 3,
      kind: 'objective',
      title: 'Chequeo',
      due_on: '2027-06-30',
      size: 'medium',
    });
    const reward = await insert(db, 'rewards', { ...own, name: 'Cine', icon: 'film', cost: 100 });
    const other = await insert(db, 'rewards', { ...own, name: 'Cena', icon: 'food', cost: 100 });
    return { plan, daily, weekly, objective, reward, other };
  };
  const first = await account(USER_A);
  const second = await account(USER_B);
  return { ...first, planB: second.plan, rewardB: second.reward };
});
const db = () => context().db;
const ids = () => context().data;

const at = (date: string, time = '12:00') => `${date}T${time}:00-04:00`;
async function setNow(date: string, time = '12:00'): Promise<void> {
  await db().exec(
    `create or replace function public.app_now() returns timestamptz
     language sql stable set search_path = '' as $$ select '${at(date, time)}'::timestamptz $$`,
  );
}

async function query<R = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<R[]> {
  return (await db().query<R>(sql, params)).rows;
}
async function call<V>(name: string, params: unknown[], actor: Actor = a): Promise<V> {
  const marks = params.map((_, i) => `$${i + 1}`).join(', ');
  return (await run<{ v: V }>(db(), actor, `select public.${name}(${marks}) as v`, params)).rows[0]!.v;
}
const refused = (name: string, params: unknown[], message: string, actor: Actor = a) =>
  fails(db(), actor, `select public.${name}(${params.map((_, i) => `$${i + 1}`).join(', ')})`, params, 'P0001', message);

const request = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`;
const redeem = (reward: string, n: number, cost = 100, actor: Actor = a) =>
  call<string>('redeem_reward', [reward, cost, request(n)], actor);

const points = async () =>
  (await call<{ points: { balance: number; spent: number } }>('plan_progress', [ids().plan])).points;
const balance = async () => (await points()).balance;
const redemptions = async () => (await query('select 1 from public.redemptions')).length;
const setCost = (cost: number) =>
  run(db(), a, 'update public.rewards set cost = $2 where id = $1', [ids().reward, cost]);

/** An objective met: 150 points. */
const earn = () => call('complete_objective', [ids().objective, 150]);
const mark = (action: string, date: string) =>
  insert(db(), 'habit_logs', {
    user_id: USER_A,
    plan_id: ids().plan,
    action_id: action,
    log_date: date,
    marked_at: at(date),
  });

const TODAY = '2027-03-10';
beforeEach(async () => {
  await setNow(TODAY);
});

describe('redeem_reward', () => {
  it('saves the name, cost and moment, up to the last point', async () => {
    await earn();
    await setCost(150);
    const id = await redeem(ids().reward, 1, 150);
    const rows = await query(
      'select id, reward_name, cost, redeemed_at = public.app_now() as now from public.redemptions',
    );
    expect(rows).toEqual([{ id, reward_name: 'Cine', cost: 150, now: true }]);
    expect(await points()).toMatchObject({ balance: 0, spent: 150 });
  });

  it('refuses when one point is missing', async () => {
    await earn();
    await setCost(151);
    await refused('redeem_reward', [ids().reward, 151, request(1)], 'not_enough_points');
    expect(await redemptions()).toBe(0);
  });

  it('cannot spend the same points twice', async () => {
    await earn();
    await redeem(ids().reward, 1);
    await refused('redeem_reward', [ids().reward, 100, request(2)], 'not_enough_points');
    await refused('redeem_reward', [ids().other, 100, request(3)], 'not_enough_points');
    expect(await balance()).toBe(50);
  });

  it('redeems the same reward again with another request', async () => {
    await earn();
    await setCost(50);
    expect(await redeem(ids().reward, 1, 50)).not.toBe(await redeem(ids().reward, 2, 50));
    expect(await balance()).toBe(50);
  });

  it('charges a repeated request once, whatever happened to the reward since', async () => {
    await earn();
    const id = await redeem(ids().reward, 1);
    expect(await redeem(ids().reward, 1)).toBe(id);
    await setCost(999);
    await call('archive_reward', [ids().reward]);
    expect(await redeem(ids().reward, 1)).toBe(id);
    expect(await redemptions()).toBe(1);
    expect(await balance()).toBe(50);
  });

  it('does not take a request back for another reward', async () => {
    await earn();
    await redeem(ids().reward, 1);
    await refused('redeem_reward', [ids().other, 100, request(1)], 'request_reused');
    expect(await redemptions()).toBe(1);
  });

  it('does not charge again for a request whose redemption was undone', async () => {
    await earn();
    const id = await redeem(ids().reward, 1);
    await call('undo_redemption', [id]);
    expect(await redeem(ids().reward, 1)).toBe(id);
    expect(await redemptions()).toBe(0);
    expect(await balance()).toBe(150);
  });

  it('still answers a late repeat after the reward is gone or the year closed', async () => {
    await earn();
    const id = await redeem(ids().reward, 1);
    await call('undo_redemption', [id]);
    await call('delete_unused_reward', [ids().reward]);
    expect(await redeem(ids().reward, 1)).toBe(id);
    await refused('redeem_reward', [ids().other, 100, request(1)], 'request_reused');
    await refused('redeem_reward', [ids().reward, 100, request(2)], 'not_found');
    // Not for another account, to which that request says nothing.
    await refused('redeem_reward', [ids().reward, 100, request(1)], 'not_found', b);
    await query("update public.year_plans set status = 'closed', closed_at = now() where id = $1", [ids().plan]);
    expect(await redeem(ids().reward, 1)).toBe(id);
    expect(await redemptions()).toBe(0);
  });

  it('keeps the requests of each account apart', async () => {
    await earn();
    await insert(db(), 'habit_logs', {
      user_id: USER_B,
      plan_id: ids().planB,
      action_id: (await query<{ id: string }>("select id from public.actions where plan_id = $1 and title = 'Correr'", [ids().planB]))[0]!.id,
      log_date: TODAY,
      marked_at: at(TODAY),
    });
    await run(db(), b, 'update public.rewards set cost = 10 where id = $1', [ids().rewardB]);
    const mine = await redeem(ids().reward, 1);
    const theirs = await redeem(ids().rewardB, 1, 10, b);
    expect(theirs).not.toBe(mine);
    expect(await redemptions()).toBe(2);
  });

  it('refuses a cost that changed, an archived reward and no request', async () => {
    await earn();
    await refused('redeem_reward', [ids().reward, 90, request(1)], 'cost_changed');
    await refused('redeem_reward', [ids().reward, null, request(1)], 'cost_changed');
    await refused('redeem_reward', [ids().reward, 100, null], 'invalid_request');
    await call('archive_reward', [ids().reward]);
    await refused('redeem_reward', [ids().reward, 100, request(1)], 'reward_archived');
    expect(await redemptions()).toBe(0);
    // Nothing was written down for the refused ones: the request is still free.
    await call('restore_reward', [ids().reward]);
    await redeem(ids().reward, 1);
  });

  it('keeps the rule for undoing what gave the points already spent', async () => {
    await mark(ids().weekly, TODAY);
    await setCost(10);
    await redeem(ids().reward, 1, 10);
    await refused('unmark_habit', [ids().weekly, TODAY], 'points_spent');
    await earn();
    await redeem(ids().other, 2);
    await refused('reopen_objective', [ids().objective], 'points_spent');
    // With 50 to spare, the mark of 10 can go.
    await call('unmark_habit', [ids().weekly, TODAY]);
    expect(await balance()).toBe(40);
  });
});

describe('undo_redemption', () => {
  it('returns the points until the day ends where the plan is', async () => {
    await earn();
    await setNow(TODAY, '00:05');
    const id = await redeem(ids().reward, 1);
    await setNow(TODAY, '23:59');
    await call('undo_redemption', [id]);
    expect(await balance()).toBe(150);
    await refused('undo_redemption', [id], 'not_found');
  });

  it('is too late the next day', async () => {
    await earn();
    await setNow(TODAY, '23:59');
    const id = await redeem(ids().reward, 1);
    await setNow('2027-03-11', '00:00');
    await refused('undo_redemption', [id], 'undo_too_late');
    expect(await redemptions()).toBe(1);
  });
});

describe('archiving and deleting rewards', () => {
  const rows = () => query('select archived_at is not null as archived from public.rewards where id = $1', [ids().reward]);

  it('archives and restores', async () => {
    await refused('restore_reward', [ids().reward], 'reward_not_archived');
    await call('archive_reward', [ids().reward]);
    expect(await rows()).toEqual([{ archived: true }]);
    await refused('archive_reward', [ids().reward], 'reward_archived');
    await call('restore_reward', [ids().reward]);
    expect(await rows()).toEqual([{ archived: false }]);
  });

  it('deletes only a reward that was never redeemed', async () => {
    await earn();
    const id = await redeem(ids().reward, 1);
    await refused('delete_unused_reward', [ids().reward], 'reward_has_history');
    await call('archive_reward', [ids().reward]);
    await refused('delete_unused_reward', [ids().reward], 'reward_has_history');
    await call('undo_redemption', [id]);
    await call('delete_unused_reward', [ids().reward]);
    expect(await rows()).toEqual([]);
  });

  it('still takes the direct writes of the published client', async () => {
    await run(db(), a, "insert into public.rewards (plan_id, name, icon, cost) values ($1, 'Libro', 'x', 5)", [ids().plan]);
    const changed = await run(
      db(),
      a,
      "update public.rewards set name = 'Teatro', icon = 'y', cost = 7, archived_at = now() where id = $1",
      [ids().reward],
    );
    expect(changed.affected).toBe(1);
  });
});

describe('when rewards can be used', () => {
  it('lets rewards be managed before the year, but not redeemed', async () => {
    await query("update public.year_plans set status = 'preparation' where id = $1", [ids().plan]);
    await setNow('2026-12-28');
    await refused('redeem_reward', [ids().reward, 100, request(1)], 'plan_not_active');
    await call('archive_reward', [ids().reward]);
    await call('restore_reward', [ids().reward]);
    await call('delete_unused_reward', [ids().reward]);
  });

  it('starts on the first day of the plan', async () => {
    await setNow('2026-12-31', '23:59');
    await refused('redeem_reward', [ids().reward, 100, request(1)], 'year_not_started');
  });

  it('goes on after December 31', async () => {
    await earn();
    await setNow('2028-02-01');
    const id = await redeem(ids().reward, 1);
    await call('undo_redemption', [id]);
  });

  it('ends when the year is closed', async () => {
    await earn();
    const id = await redeem(ids().reward, 1);
    await query("update public.year_plans set status = 'closed', closed_at = now() where id = $1", [ids().plan]);
    await refused('redeem_reward', [ids().reward, 100, request(2)], 'plan_closed');
    await refused('undo_redemption', [id], 'plan_closed');
    for (const name of ['archive_reward', 'restore_reward', 'delete_unused_reward']) {
      await refused(name, [ids().other], 'plan_closed');
    }
    expect(await call('points_pace', [ids().plan])).toMatchObject({ basis: 'recent' });
  });
});

// A week judged with days lost can have paid its bonus. Giving the days back, or
// losing more of them, can take it away: not once it was spent.
describe('the points already spent stay earned', () => {
  const run_ = (name: string, params: unknown[]) => call(name, params);
  const spend = async (cost: number) => {
    await setCost(cost);
    await redeem(ids().reward, 1, cost);
  };
  const areaOf = async () =>
    (await query<{ area_id: string }>('select area_id from public.actions where id = $1', [ids().daily]))[0]!.area_id;
  const mandalaOf = async () =>
    (await query<{ mandala_id: string }>('select mandala_id from public.areas where id = $1', [await areaOf()]))[0]!
      .mandala_id;
  const otherMandala = () => call<string>('create_mandala', [ids().plan, 'Otra', 'x', '']);

  type Way = () => Promise<{ archive: () => Promise<unknown>; restore: [string, unknown[]] }>;
  const ways: [string, Way][] = [
    ['restore_action', async () => {
      const area = await areaOf();
      return {
        archive: () => run_('archive_action', [ids().daily]),
        restore: ['restore_action', [ids().daily, area, 1]],
      };
    }],
    ['restore_area', async () => {
      const area = await areaOf();
      return { archive: () => run_('remove_area', [area]), restore: ['restore_area', [area, 1]] };
    }],
    ['restore_area_to', async () => {
      const area = await areaOf();
      const mandala = await mandalaOf();
      return { archive: () => run_('remove_area', [area]), restore: ['restore_area_to', [area, mandala, 1]] };
    }],
    ['restore_mandala', async () => {
      const mandala = await mandalaOf();
      await otherMandala();
      return { archive: () => run_('remove_mandala', [mandala]), restore: ['restore_mandala', [mandala]] };
    }],
  ];

  // Mondays and Fridays. Monday marked and archived on Friday: the week is met,
  // 10 and the bonus of 20.
  describe.each(ways)('%s', (_, way) => {
    const archived = async () => {
      await query("update public.habit_schedules set weekdays = '{1,5}' where action_id = $1", [ids().daily]);
      await setNow('2027-03-08');
      await mark(ids().daily, '2027-03-08');
      const made = await way();
      await setNow('2027-03-12');
      await made.archive();
      expect(await balance()).toBe(30);
      return made.restore;
    };

    it('is refused when the bonus was spent', async () => {
      const restore = await archived();
      await spend(30);
      await refused(...restore, 'points_spent');
      expect(await balance()).toBe(0);
    });

    it('works when nothing was spent', async () => {
      const restore = await archived();
      await call(...restore);
      expect(await balance()).toBe(10);
    });

    it('works again the following Monday', async () => {
      const restore = await archived();
      await spend(30);
      await setNow('2027-03-15');
      await call(...restore);
      expect(await balance()).toBe(0);
    });
  });

  // 3 times a week, marked Monday and Tuesday, paused Wednesday and Thursday: 2
  // were expected, so 20 and the bonus. Losing Friday to Sunday too leaves a
  // short week, which pays no bonus.
  const paidByAPause = async () => {
    await setNow('2027-03-08');
    await mark(ids().weekly, '2027-03-08');
    await setNow('2027-03-09');
    await mark(ids().weekly, '2027-03-09');
    await call('pause_habit', [ids().weekly, '2027-03-11']);
    expect(await balance()).toBe(40);
  };
  const losses: [string, () => Promise<[string, unknown[]]>][] = [
    ['archive_action', async () => ['archive_action', [ids().weekly]]],
    ['remove_area', async () => ['remove_area', [await areaOf()]]],
    ['remove_mandala', async () => {
      const mandala = await mandalaOf();
      await otherMandala();
      return ['remove_mandala', [mandala]];
    }],
    ['pause_habit', async () => {
      await setNow('2027-03-12');
      return ['pause_habit', [ids().weekly, null]];
    }],
  ];

  describe.each(losses)('%s', (_, loss) => {
    it('is refused when the bonus was spent', async () => {
      await paidByAPause();
      const lose = await loss();
      await spend(40);
      await refused(...lose, 'points_spent');
      expect(await balance()).toBe(0);
    });

    it('works when nothing was spent', async () => {
      await paidByAPause();
      await call(...(await loss()));
      expect(await balance()).toBe(20);
    });

    it('works the following Monday', async () => {
      await paidByAPause();
      await spend(40);
      const lose = await loss();
      await setNow('2027-03-15');
      await call(...lose);
      expect(await balance()).toBe(0);
    });
  });

  it('does not lose a bonus paid early just because days pass', async () => {
    await paidByAPause();
    await spend(40);
    for (const date of ['2027-03-12', '2027-03-15', '2027-03-23', '2028-01-20']) {
      await setNow(date);
      expect(await balance(), date).toBe(0);
    }
  });
});

describe('other accounts', () => {
  it('cannot touch rewards, redemptions or the pace', async () => {
    await earn();
    const id = await redeem(ids().reward, 1);
    for (const actor of [b, 'no_session'] as const) {
      await refused('redeem_reward', [ids().reward, 100, request(9)], 'not_found', actor);
      await refused('undo_redemption', [id], 'not_found', actor);
      for (const name of ['archive_reward', 'restore_reward', 'delete_unused_reward']) {
        await refused(name, [ids().other], 'not_found', actor);
      }
      await refused('points_pace', [ids().plan], 'not_found', actor);
    }
    expect(await redemptions()).toBe(1);
  });

  it('gives anon none of the functions', async () => {
    const calls = {
      redeem_reward: [ids().reward, 100, request(1)],
      undo_redemption: [ids().reward],
      archive_reward: [ids().reward],
      restore_reward: [ids().reward],
      delete_unused_reward: [ids().reward],
      points_pace: [ids().plan],
    };
    for (const [name, params] of Object.entries(calls)) {
      const marks = params.map((_, i) => `$${i + 1}`).join(', ');
      await fails(db(), 'anon', `select public.${name}(${marks})`, params, '42501', `permission denied for function ${name}`);
    }
  });
});

describe('points_pace', () => {
  const pace = () => call<{ weekly: number; basis: string }>('points_pace', [ids().plan]);

  // Five days a week: 70. Three times a week: 50.
  it('uses the plan while no week has finished', async () => {
    await setNow('2027-01-03');
    expect(await pace()).toEqual({ weekly: 120, basis: 'planned' });
  });

  it('uses the plan before the year, in preparation', async () => {
    await query("update public.year_plans set status = 'preparation', starts_on = null where id = $1", [ids().plan]);
    await setNow('2026-12-28');
    expect(await pace()).toEqual({ weekly: 120, basis: 'planned' });
  });

  it('leaves paused and archived habits out of the plan', async () => {
    await setNow('2027-01-02');
    await call('pause_habit', [ids().daily, null]);
    expect(await pace()).toEqual({ weekly: 50, basis: 'planned' });
    await call('archive_action', [ids().weekly]);
    expect(await pace()).toEqual({ weekly: 0, basis: 'planned' });
  });

  it('counts the first week, short as it is, once it is over', async () => {
    await mark(ids().weekly, '2027-01-02');
    await setNow('2027-01-04');
    expect(await pace()).toEqual({ weekly: 10, basis: 'recent' });
  });

  it('averages the last 4 finished weeks, empty ones too, without what was spent', async () => {
    // Too old, and this week: neither counts.
    await mark(ids().weekly, '2027-02-02');
    await mark(ids().weekly, '2027-03-08');
    // Week of March 1: 3 marks and the bonus, 50. Week of February 22: 10.
    for (const day of ['03-01', '03-02', '03-03', '02-22']) await mark(ids().weekly, `2027-${day}`);
    // Week of February 15: the objective, 150.
    await query(
      "update public.actions set completed_on = '2027-02-16', points_awarded = 150 where id = $1",
      [ids().objective],
    );
    await redeem(ids().reward, 1);
    expect(await pace()).toEqual({ weekly: (50 + 10 + 150 + 0) / 4, basis: 'recent' });
  });

  it('says 0 when nothing was done, and stays within the year afterwards', async () => {
    expect(await pace()).toEqual({ weekly: 0, basis: 'recent' });
    for (const day of ['12-20', '12-21', '12-22']) await mark(ids().weekly, `2027-${day}`);
    await setNow('2028-03-01');
    // The weeks of December 6, 13, 20 and 27.
    expect(await pace()).toEqual({ weekly: 50 / 4, basis: 'recent' });
  });
});
