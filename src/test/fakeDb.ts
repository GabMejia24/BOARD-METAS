import { vi } from 'vitest';
import type { DataClient } from '@/plan/api';
import { addDays, isoWeekday, mondayOf, todayIn } from '@/plan/dates';

/**
 * In-memory stand-in for the database: the queries the app uses and a simplified
 * version of its functions. The real rules are tested against the real SQL.
 */

export type Row = Record<string, unknown>;
type DbError = { code: string; message: string };
type Reply = { data: unknown; error: DbError | null };
type Verb = 'select' | 'insert' | 'update' | 'delete' | 'upsert' | 'rpc' | 'invoke';
export const FAKE_PUBLIC_KEY = 'BAECAwQF';

const TABLES = [
  'vision', 'year_plans', 'mandalas', 'action_links', 'areas', 'actions', 'habit_schedules', 'habit_logs', 'objective_steps', 'rewards',
  'redemptions',
  'reminder_settings', 'push_devices', 'week_reviews',
] as const;
type Table = (typeof TABLES)[number];

export function createFakeDb(seed: Partial<Record<Table, Row[]>> = {}) {
  const tables = Object.fromEntries(TABLES.map((name) => [name, [...(seed[name] ?? [])]])) as Record<Table, Row[]>;
  let ids = 0;
  const id = () => `id-${++ids}`;
  /** Every write and function call, in order. */
  const writes: { verb: Verb; target: string; payload?: unknown }[] = [];
  const failures: { verb: Verb; target: string; reply: Reply; times: number }[] = [];
  const held: (() => void)[] = [];
  let holding: string | null = null;
  let late: string | null = null;
  const settings = {
    today: '2026-12-26',
    nextMonday: '2027-01-04' as string | null,
    history: [] as Row[],
    pace: { weekly: 100, basis: 'recent' } as { weekly: number; basis: 'recent' | 'planned' },
    /** Changes what plan_progress answers, for what the fake does not work out. */
    adjust: null as ((progress: FakeProgress) => void) | null,
    /** The same for week_review and year_summary. */
    adjustWeek: null as ((week: FakeWeek) => void) | null,
    adjustYear: null as ((summary: FakeSummary) => void) | null,
    lastBackup: null as string | null,
  };
  /** `sync_mark` operations applied or superseded, so sending one again changes nothing. */
  const operations = new Map<string, { asked: string; result: string }>();
  /** When each habit and day last changed, and by which operation. */
  const changes = new Map<string, { at: number; op: string | null }>();
  const pauses = new Map<string, { starts_on: string; ends_on: string }>();
  /** `redeem_reward` requests already answered, kept even when the redemption is undone. */
  const requests = new Map<string, { reward: unknown; redemption: string }>();
  let moments = 0;
  const moment = () => `2026-12-26T12:00:${String(++moments).padStart(2, '0')}Z`;

  class Failed extends Error {}
  const raise = (message: string): never => {
    throw new Failed(message);
  };

  function answer(verb: Verb, target: string, work: () => unknown): Promise<Reply> {
    const failure = failures.find((f) => f.verb === verb && f.target === target && f.times > 0);
    const run = (): Reply => {
      if (failure) {
        failure.times -= 1;
        return failure.reply;
      }
      try {
        return { data: structuredClone(work() ?? null), error: null };
      } catch (error) {
        if (!(error instanceof Failed)) throw error;
        return { data: null, error: { code: 'P0001', message: error.message } };
      }
    };
    if (late === `${verb} ${target}`) {
      late = null;
      const reply = run();
      return new Promise((resolve) => held.push(() => resolve(reply)));
    }
    if (holding === target) return new Promise((resolve) => held.push(() => resolve(run())));
    return Promise.resolve().then(run);
  }

  const defaults: Partial<Record<Table, Row>> = {
    year_plans: { status: 'preparation', central_goal: '', timezone: null, starts_on: null },
    mandalas: { archived_at: null, goal: '', reminders_on: true, reminder_time: '21:00:00' },
    areas: { archived_at: null },
    actions: { due_on: null, size: null, completed_on: null, minutes: null, reminder_time: null, archived_at: null },
    objective_steps: { done: false },
    rewards: { archived_at: null },
  };

  function from(table: Table) {
    let verb: Verb = 'select';
    let payload: Row = {};
    let columns: string[] | null = null;
    const sorts: { key: string; way: 1 | -1 }[] = [];
    const filters: [string, unknown][] = [];
    const matches = (row: Row) => filters.every(([column, value]) => (row[column] ?? null) === value);
    const pick = (rows: Row[]) =>
      columns ? rows.map((row) => Object.fromEntries(columns!.map((c) => [c, row[c] ?? null]))) : null;

    function work() {
      const rows = tables[table];
      if (verb === 'select') {
        const found = rows.filter(matches);
        found.sort((a, b) => {
          for (const { key, way } of sorts) {
            if (a[key]! < b[key]!) return -way;
            if (a[key]! > b[key]!) return way;
          }
          return 0;
        });
        return pick(found);
      }
      writes.push({ verb, target: table, payload });
      if (verb === 'insert') {
        const extra: Row = {};
        if (table === 'areas') {
          // An older app does not say which mandala.
          const mandalaId = payload.mandala_id ?? mandalasOf(payload.plan_id)[0]?.id;
          if (find('mandalas', mandalaId).archived_at) return raise('mandala_archived');
          if (areaIn(mandalaId, payload.position)) return raise('duplicate_position');
          extra.mandala_id = mandalaId;
        }
        const row = { id: id(), ...defaults[table], ...payload, ...extra };
        rows.push(row);
        return pick([row]);
      }
      if (verb === 'upsert') {
        const row = rows[0] ?? {};
        Object.assign(row, payload);
        if (!rows.length) rows.push(row);
        return pick([row]);
      }
      const found = rows.filter(matches);
      if (verb === 'update') {
        if (table === 'mandalas' && found.some((m) => m.archived_at)) return raise('mandala_archived');
        found.forEach((row) => Object.assign(row, payload));
        // The year's goal and the goal of its first mandala are one and the same.
        if (table === 'year_plans' && 'central_goal' in payload) {
          for (const plan of found) {
            const first = mandalasOf(plan.id)[0];
            if (first) first.goal = payload.central_goal;
          }
        }
        if (table === 'mandalas' && 'goal' in payload) {
          for (const mandala of found) {
            if (mandalasOf(mandala.plan_id)[0] === mandala) find('year_plans', mandala.plan_id).central_goal = payload.goal;
          }
        }
      }
      else tables[table] = rows.filter((row) => !found.includes(row));
      return pick(found);
    }

    const builder = {
      select(list: string) {
        columns = list.split(',').map((c) => c.trim());
        return builder;
      },
      insert(row: Row) {
        verb = 'insert';
        payload = row;
        return builder;
      },
      update(changes: Row) {
        verb = 'update';
        payload = changes;
        return builder;
      },
      upsert(row: Row) {
        verb = 'upsert';
        payload = row;
        return builder;
      },
      delete() {
        verb = 'delete';
        return builder;
      },
      eq(column: string, value: unknown) {
        filters.push([column, value]);
        return builder;
      },
      is(column: string, value: null) {
        filters.push([column, value]);
        return builder;
      },
      order(column: string, { ascending = true } = {}) {
        sorts.push({ key: column, way: ascending ? 1 : -1 });
        return builder;
      },
      then(resolve: (reply: Reply) => unknown, reject?: (reason: unknown) => unknown) {
        return answer(verb, table, work).then(resolve, reject);
      },
    };
    return builder;
  }

  const find = (table: Table, rowId: unknown) => tables[table].find((r) => r.id === rowId) ?? raise('not_found');
  /** Active mandalas of a plan, first place first. */
  const mandalasOf = (planId: unknown) =>
    tables.mandalas
      .filter((m) => m.plan_id === planId && !m.archived_at)
      .sort((a, b) => Number(a.position) - Number(b.position));
  const areaIn = (mandalaId: unknown, position: unknown) =>
    tables.areas.find((a) => a.mandala_id === mandalaId && a.position === position && !a.archived_at);
  const freeMandalaPlace = (planId: unknown) =>
    [1, 2, 3, 4].find((p) => mandalasOf(planId).every((m) => m.position !== p)) ?? raise('mandala_limit');
  function activeMandala(mandalaId: unknown, planId: unknown) {
    const mandala = find('mandalas', mandalaId);
    if (mandala.plan_id !== planId) raise('not_found');
    if (mandala.archived_at) raise('mandala_archived');
    return mandala;
  }
  function syncGoal(planId: unknown) {
    const first = mandalasOf(planId)[0];
    if (first) find('year_plans', planId).central_goal = first.goal;
  }
  const unlink = (actionId: unknown) => {
    tables.action_links = tables.action_links.filter((l) => l.action_a !== actionId && l.action_b !== actionId);
  };
  const taken = (areaId: unknown, position: unknown) =>
    tables.actions.find((a) => a.area_id === areaId && a.position === position && !a.archived_at);

  function addAction(args: Row, fields: Row) {
    const area = find('areas', args.p_area);
    if (taken(area.id, args.p_position)) raise('square_taken');
    const row = {
      id: id(),
      ...defaults.actions,
      plan_id: area.plan_id,
      area_id: area.id,
      position: args.p_position,
      title: args.p_title,
      icon: args.p_icon,
      ...fields,
    };
    tables.actions.push(row);
    return row;
  }

  const schedule = (action: Row, args: Row, from: unknown) => ({
    id: id(),
    plan_id: action.plan_id,
    action_id: action.id,
    mode: args.p_mode,
    weekdays: args.p_weekdays,
    times: args.p_times,
    effective_from: from,
  });

  const spentOn = (planId: unknown) =>
    tables.redemptions.filter((r) => r.plan_id === planId).reduce((sum, r) => sum + Number(r.cost), 0);
  const now = (plan: Row) => todayIn((plan.timezone as string | null) ?? 'UTC');
  const planOf = (actionId: unknown) => find('year_plans', find('actions', actionId).plan_id);
  const isMarked = (actionId: unknown, date: unknown) =>
    tables.habit_logs.some((l) => l.action_id === actionId && l.day === date);

  function progress(planId: unknown): FakeProgress {
    const plan = find('year_plans', planId);
    const today = now(plan);
    const first = (plan.starts_on as string | null) ?? `${plan.year}-01-01`;
    const openDates =
      plan.status === 'active' && today >= first
        ? [today, addDays(today, -1)].filter((d) => d >= first && d <= `${plan.year}-12-31`)
        : [];
    const own = tables.actions.filter((a) => a.plan_id === plan.id);
    const logsOf = (id: unknown) => tables.habit_logs.filter((l) => l.action_id === id);

    const habits = own
      .filter((a) => a.kind === 'habit')
      .map((action) => {
        const pause = pauses.get(action.id as string) ?? null;
        const schedules = tables.habit_schedules
          .filter((s) => s.action_id === action.id)
          .sort((a, b) => String(a.effective_from).localeCompare(String(b.effective_from)));
        const scheduleFor = (date: string) =>
          schedules.filter((s) => String(s.effective_from) <= addDays(mondayOf(date), 6)).at(-1) ?? schedules[0];
        const days = openDates.map((date) => {
          const schedule = scheduleFor(date);
          const weekdays = (schedule?.weekdays as number[] | null) ?? [];
          const byDays = schedule?.mode === 'days';
          const expected = byDays ? weekdays.length : Number(schedule?.times ?? 0);
          const monday = mondayOf(date);
          const inWeek = logsOf(action.id).filter((l) => String(l.day) >= monday && String(l.day) <= addDays(monday, 6));
          const available = !pause || date < pause.starts_on || date > pause.ends_on;
          return {
            date,
            available,
            due: byDays && available && weekdays.includes(isoWeekday(date)),
            marked: isMarked(action.id, date),
            week: {
              done: Math.min(inWeek.length, expected),
              expected,
              days_left: 8 - isoWeekday(date) - (isMarked(action.id, date) ? 1 : 0),
            },
          };
        });
        const marks = logsOf(action.id).length;
        return {
          action_id: action.id as string,
          archived: action.archived_at != null,
          has_history: marks > 0,
          days,
          streak: {
            count: 0,
            unit: (scheduleFor(today)?.mode === 'times' ? 'weeks' : 'days') as 'days' | 'weeks',
          },
          done_to_date: marks,
          expected_to_date: marks,
          progress: 0,
          sealed: false,
          months: Array.from({ length: 12 }, () => 'open' as 'lit' | 'open' | 'none'),
          pause: pause && pause.ends_on >= today ? pause : null,
        };
      });

    const objectives = own
      .filter((a) => a.kind === 'objective')
      .map((action) => {
        const steps = tables.objective_steps.filter((s) => s.action_id === action.id);
        const done = steps.filter((s) => s.done).length;
        return {
          action_id: action.id as string,
          archived: action.archived_at != null,
          has_history: action.completed_on != null || done > 0,
          progress: action.completed_on ? 1 : steps.length ? Math.min(0.95, done / steps.length) : 0,
          points: action.completed_on ? Number(action.points_awarded ?? 0) : null,
        };
      });

    const earned = 10 * tables.habit_logs.length + objectives.reduce((sum, o) => sum + (o.points ?? 0), 0);
    const areas = tables.areas
      .filter((a) => a.plan_id === plan.id && !a.archived_at)
      .map((a) => ({
        area_id: a.id as string,
        progress: own.some((x) => x.area_id === a.id && !x.archived_at) ? 0 : null,
        complete: false,
      }));
    const mandalas = mandalasOf(plan.id).map((m) => {
      const own = areas.filter((a) => find('areas', a.area_id).mandala_id === m.id && a.progress !== null);
      return { mandala_id: m.id as string, progress: own.length ? 0 : null, complete: false };
    });
    const result: FakeProgress = {
      today,
      open_dates: openDates,
      points: { balance: earned - spentOn(plan.id), earned, spent: spentOn(plan.id) },
      habits,
      objectives,
      areas,
      mandalas,
      center: areas.length ? 0 : null,
    };
    settings.adjust?.(result);
    return result;
  }

  /** The weeks that can be seen, and the one shown when none is asked for. */
  function weeks(planId: unknown, asked: unknown) {
    const plan = find('year_plans', planId);
    if (plan.status === 'preparation') raise('plan_not_active');
    const today = now(plan);
    if (today < String(plan.starts_on)) raise('year_not_started');
    const end = `${plan.year}-12-31`;
    const firstWeek = mondayOf(String(plan.starts_on));
    const lastWeek = mondayOf(today < end ? today : end);
    let initial = isoWeekday(today) === 7 ? mondayOf(today) : addDays(mondayOf(today), -7);
    initial = initial < firstWeek ? firstWeek : initial > lastWeek ? lastWeek : initial;
    const week = (asked as string | null) ?? initial;
    if (week !== mondayOf(week) || week < firstWeek || week > lastWeek) raise('invalid_week');
    return { plan, today, week, firstWeek, lastWeek, initial };
  }

  /** A simplified week: a habit's days and counts, without pauses. */
  function weekReview(args: Row): FakeWeek {
    const { plan, today, week, firstWeek, lastWeek, initial } = weeks(args.p_plan, args.p_week);
    const dates = Array.from({ length: 7 }, (_, i) => addDays(week, i));
    let marks = 0;
    const habits = tables.actions
      .filter((a) => a.plan_id === plan.id && a.kind === 'habit')
      .flatMap((action) => {
        const schedule = tables.habit_schedules
          .filter((s) => s.action_id === action.id && String(s.effective_from) <= dates[6]!)
          .sort((a, b) => String(a.effective_from).localeCompare(String(b.effective_from)))
          .at(-1);
        if (!schedule) return [];
        const byDays = schedule.mode === 'days';
        const inRange = (d: string) => d >= String(plan.starts_on) && d <= `${plan.year}-12-31` && !action.archived_at;
        const scheduled = (d: string) => byDays && inRange(d) && (schedule.weekdays as number[]).includes(isoWeekday(d));
        const days = dates.map((date) => {
          if (isMarked(action.id, date)) return 'done' as const;
          if (!scheduled(date)) return 'none' as const;
          return date >= addDays(today, -1) ? ('open' as const) : ('missed' as const);
        });
        const made = days.filter((d) => d === 'done').length;
        marks += made;
        const expected = byDays ? dates.filter(scheduled).length : action.archived_at ? 0 : Number(schedule.times);
        if (!expected && !made) return [];
        const area = find('areas', action.area_id);
        return [
          {
            action_id: action.id as string,
            title: action.title as string,
            icon: action.icon as string,
            mandala_id: area.mandala_id as string,
            archived: action.archived_at != null,
            mode: schedule.mode as 'days' | 'times',
            expected,
            done: expected ? Math.min(made, expected) : made,
            complete: expected > 0 && made >= expected,
            days,
          },
        ];
      });
    const ended = dates[6]! < today;
    const rate = (h: (typeof habits)[number]) => h.done / h.expected;
    const hardest = ended
      ? habits
          .filter((h) => !h.archived && h.expected >= 2 && rate(h) < 2 / 3)
          .sort((a, b) => rate(a) - rate(b) || b.expected - b.done - (a.expected - a.done))[0]
      : undefined;
    const row = tables.week_reviews.find((r) => r.plan_id === plan.id && r.week_start === week);
    const result: FakeWeek = {
      week_start: week,
      first_week: firstWeek,
      last_week: lastWeek,
      default_week: initial,
      ended,
      final: addDays(week, 7) < today,
      points: 10 * marks,
      habits,
      hardest: hardest?.action_id ?? null,
      review: row
        ? { worked: row.worked as string, hindered: row.hindered as string, adjust: row.adjust as string }
        : null,
    };
    settings.adjustWeek?.(result);
    return result;
  }

  function yearSummary(planId: unknown): FakeSummary {
    const plan = find('year_plans', planId);
    const reached = progress(planId);
    const objectives = tables.actions.filter(
      (a) => a.plan_id === planId && a.kind === 'objective' && (!a.archived_at || a.completed_on),
    );
    const closesOn = `${Number(plan.year) + 1}-01-02`;
    const result: FakeSummary = {
      marks: tables.habit_logs.filter((l) => l.plan_id === planId).length,
      complete_weeks: 0,
      earned: reached.points.earned,
      spent: reached.points.spent,
      balance: reached.points.balance,
      objectives_done: objectives.filter((a) => a.completed_on).length,
      objectives_total: objectives.length,
      seals: reached.habits.filter((h) => h.sealed).length,
      months_lit: reached.habits.flatMap((h) => h.months).filter((m) => m === 'lit').length,
      redemptions: tables.redemptions.filter((r) => r.plan_id === planId).length,
      can_close: plan.status === 'active' && now(plan) >= closesOn,
      closes_on: closesOn,
      closed_at: (plan.closed_at as string | null) ?? null,
    };
    settings.adjustYear?.(result);
    return result;
  }

  function setMark(actionId: unknown, date: unknown, marked: boolean) {
    const plan = planOf(actionId);
    if (!marked) tables.habit_logs = tables.habit_logs.filter((l) => l.action_id !== actionId || l.day !== date);
    else if (!isMarked(actionId, date)) tables.habit_logs.push({ plan_id: plan.id, action_id: actionId, day: date });
  }

  /** The contract of 0008: the moment of the tap decides the day, and the order between devices. */
  function syncMark(args: Row) {
    const seconds = args.p_seconds_ago as number;
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) raise('invalid_moment');
    if (seconds > 14 * 86_400) raise('mark_too_old');
    const asked = JSON.stringify([args.p_action, args.p_date, args.p_marked]);
    const sent = operations.get(args.p_op as string);
    if (sent) return sent.asked === asked ? sent.result : raise('op_reused');
    const plan = planOf(args.p_action);
    if (plan.status !== 'active') raise(plan.status === 'closed' ? 'plan_closed' : 'plan_not_active');
    const moment = Date.now() - seconds * 1000;
    // Before the activation there was nothing to touch.
    if (plan.activated_at && moment < Date.parse(plan.activated_at as string)) raise('day_not_open');
    const day = todayIn((plan.timezone as string | null) ?? 'UTC', new Date(moment));
    const open = [day, addDays(day, -1), ...progress(plan.id).open_dates];
    if (!open.includes(args.p_date as string)) raise('day_not_open');
    const key = `${String(args.p_action)}|${String(args.p_date)}`;
    const last = changes.get(key);
    const after = args.p_after != null && args.p_after === last?.op;
    let result = 'applied';
    if (last && !after && moment < last.at) result = 'superseded';
    else {
      setMark(args.p_action, args.p_date, args.p_marked as boolean);
      changes.set(key, { at: moment, op: args.p_op as string });
    }
    operations.set(args.p_op as string, { asked, result });
    return result;
  }

  const functions: Record<string, (args: Row) => unknown> = {
    sync_mark: syncMark,
    export_backup: () => ({
      format: 'mi-plan',
      version: 1,
      exported_at: new Date().toISOString(),
      tables: Object.fromEntries(
        Object.entries(tables)
          .filter(([name]) => name !== 'push_devices')
          // The fake's one name that differs from the real table.
          .map(([name, rows]) => [name === 'week_reviews' ? 'weekly_reviews' : name, rows]),
      ),
    }),
    note_backup: () => {
      settings.lastBackup = new Date().toISOString();
    },
    last_backup: () => settings.lastBackup,
    week_review: weekReview,
    save_review(args) {
      const { plan, week } = weeks(args.p_plan, args.p_week);
      if (plan.status === 'closed') raise('plan_closed');
      const sent = { worked: args.p_worked, hindered: args.p_hindered, adjust: args.p_adjust };
      const given = Object.fromEntries(Object.entries(sent).filter(([, value]) => value !== null));
      if (!Object.keys(given).length) return;
      const row = tables.week_reviews.find((r) => r.plan_id === plan.id && r.week_start === week);
      if (row) Object.assign(row, given);
      else tables.week_reviews.push({ plan_id: plan.id, week_start: week, worked: '', hindered: '', adjust: '', ...given });
    },
    year_summary: (args) => yearSummary(args.p_plan),
    close_year(args) {
      const plan = find('year_plans', args.p_plan);
      if (plan.status === 'closed') raise('plan_closed');
      if (plan.status !== 'active') raise('plan_not_active');
      if (now(plan) < `${Number(plan.year) + 1}-01-02`) raise('close_too_early');
      if (progress(plan.id).points.balance !== args.p_expected_balance) raise('balance_changed');
      Object.assign(plan, { status: 'closed', closed_at: new Date().toISOString() });
    },
    register_device(args) {
      if (!String(args.p_endpoint).startsWith('https://')) raise('invalid_device');
      const own = tables.push_devices.find((d) => d.endpoint === args.p_endpoint);
      if (!own && tables.push_devices.length >= 10) raise('device_limit');
      const keys = { p256dh: args.p_p256dh, auth: args.p_auth };
      if (own) Object.assign(own, keys);
      else tables.push_devices.push({ id: id(), endpoint: args.p_endpoint, ...keys });
      return own?.id ?? tables.push_devices.at(-1)!.id;
    },
    remove_device(args) {
      tables.push_devices = tables.push_devices.filter((d) => d.endpoint !== args.p_endpoint);
    },
    plan_progress: (args) => progress(args.p_plan),
    points_pace: () => settings.pace,
    redeem_reward(args) {
      const reward = find('rewards', args.p_reward);
      const request = requests.get(args.p_request as string);
      if (request) return request.reward === reward.id ? request.redemption : raise('request_reused');
      const plan = find('year_plans', reward.plan_id);
      if (plan.status !== 'active') raise('plan_not_active');
      if (now(plan) < String(plan.starts_on)) raise('year_not_started');
      if (reward.archived_at) raise('reward_archived');
      if (args.p_expected_cost !== reward.cost) raise('cost_changed');
      if (progress(plan.id).points.balance < Number(reward.cost)) raise('not_enough_points');
      const row = {
        id: id(),
        plan_id: plan.id,
        reward_id: reward.id,
        reward_name: reward.name,
        cost: reward.cost,
        redeemed_at: new Date().toISOString(),
      };
      tables.redemptions.push(row);
      requests.set(args.p_request as string, { reward: reward.id, redemption: row.id });
      return row.id;
    },
    undo_redemption(args) {
      const redemption = find('redemptions', args.p_redemption);
      const plan = find('year_plans', redemption.plan_id);
      const zone = (plan.timezone as string | null) ?? 'UTC';
      if (todayIn(zone, new Date(String(redemption.redeemed_at))) !== now(plan)) raise('undo_too_late');
      tables.redemptions = tables.redemptions.filter((r) => r !== redemption);
    },
    archive_reward(args) {
      const reward = find('rewards', args.p_reward);
      if (reward.archived_at) raise('reward_archived');
      reward.archived_at = moment();
    },
    restore_reward(args) {
      const reward = find('rewards', args.p_reward);
      if (!reward.archived_at) raise('reward_not_archived');
      reward.archived_at = null;
    },
    delete_unused_reward(args) {
      const reward = find('rewards', args.p_reward);
      if (tables.redemptions.some((r) => r.reward_id === reward.id)) raise('reward_has_history');
      tables.rewards = tables.rewards.filter((r) => r !== reward);
    },
    points_history: () => settings.history,
    mark_habit(args) {
      setMark(args.p_action, args.p_date, true);
      changes.set(`${String(args.p_action)}|${String(args.p_date)}`, { at: Date.now(), op: null });
    },
    unmark_habit(args) {
      setMark(args.p_action, args.p_date, false);
      changes.set(`${String(args.p_action)}|${String(args.p_date)}`, { at: Date.now(), op: null });
    },
    complete_objective(args) {
      const action = find('actions', args.p_action);
      const points = { small: 50, medium: 150, large: 400 }[action.size as 'small' | 'medium' | 'large'];
      if (args.p_expected !== points) raise('points_changed');
      Object.assign(action, { completed_on: now(planOf(action.id)), points_awarded: points });
      return points;
    },
    reopen_objective(args) {
      Object.assign(find('actions', args.p_action), { completed_on: null, points_awarded: null });
    },
    pause_habit(args) {
      const plan = planOf(args.p_action);
      const today = now(plan);
      const starts = isMarked(args.p_action, today) ? addDays(today, 1) : today;
      const ends = (args.p_ends_on as string | null) ?? `${plan.year}-12-31`;
      pauses.set(args.p_action as string, { starts_on: starts, ends_on: ends });
      return starts;
    },
    resume_habit(args) {
      if (!pauses.delete(args.p_action as string)) raise('not_paused');
    },
    start_plan(args) {
      const existing = tables.year_plans.find((p) => p.year === args.p_year);
      if (existing) return existing.id;
      const row = { id: id(), ...defaults.year_plans, year: args.p_year };
      tables.year_plans.push(row);
      tables.mandalas.push({
        id: id(),
        ...defaults.mandalas,
        plan_id: row.id,
        position: 1,
        name: 'Mi meta',
        icon: 'estrella',
      });
      return row.id;
    },
    activate_year(args) {
      const plan = find('year_plans', args.p_plan);
      const starts = args.p_from_day_one || settings.today <= '2027-01-01' ? '2027-01-01' : settings.today;
      Object.assign(plan, { status: 'active', timezone: args.p_timezone, starts_on: starts });
      return starts;
    },
    create_habit(args) {
      const action = addAction(args, {
        kind: 'habit',
        starts_on: '2027-01-01',
        minutes: args.p_minutes ?? null,
        reminder_time: args.p_reminder_time ?? null,
      });
      tables.habit_schedules.push(schedule(action, args, '2027-01-01'));
      return action.id;
    },
    create_objective(args) {
      const action = addAction(args, {
        kind: 'objective',
        starts_on: settings.today,
        due_on: args.p_due_on,
        size: args.p_size,
      });
      (args.p_steps as string[]).forEach((title, i) =>
        tables.objective_steps.push({
          id: id(),
          plan_id: action.plan_id,
          action_id: action.id,
          position: i + 1,
          title,
          done: false,
        }),
      );
      return action.id;
    },
    frequency_change_date: () => settings.nextMonday,
    set_habit_frequency(args) {
      const from = settings.nextMonday ?? raise('frequency_change_too_late');
      if (args.p_from !== from) raise('date_changed');
      const action = find('actions', args.p_action);
      tables.habit_schedules = tables.habit_schedules.filter(
        (s) => s.action_id !== action.id || s.effective_from !== from,
      );
      tables.habit_schedules.push(schedule(action, args, from));
      return from;
    },
    move_action(args) {
      const action = find('actions', args.p_action);
      const other = taken(args.p_area, args.p_position);
      if ((other?.id ?? null) !== args.p_expected) raise('place_changed');
      if (other) Object.assign(other, { area_id: action.area_id, position: action.position });
      Object.assign(action, { area_id: args.p_area, position: args.p_position });
    },
    create_mandala(args) {
      const position = freeMandalaPlace(args.p_plan);
      const row = {
        id: id(),
        ...defaults.mandalas,
        plan_id: args.p_plan,
        position,
        name: args.p_name,
        icon: args.p_icon,
        goal: args.p_goal,
      };
      tables.mandalas.push(row);
      return row.id;
    },
    remove_mandala(args) {
      const mandala = find('mandalas', args.p_mandala);
      if (mandala.archived_at) raise('mandala_archived');
      if (mandalasOf(mandala.plan_id).length === 1) raise('last_mandala');
      const own = tables.areas.filter((a) => a.mandala_id === mandala.id);
      if (!own.length) {
        tables.mandalas = tables.mandalas.filter((m) => m !== mandala);
        syncGoal(mandala.plan_id);
        return 'deleted';
      }
      const at = moment();
      for (const area of own.filter((a) => !a.archived_at)) {
        for (const action of tables.actions) if (action.area_id === area.id) action.archived_at ??= at;
        area.archived_at = at;
      }
      mandala.archived_at = at;
      syncGoal(mandala.plan_id);
      return 'archived';
    },
    restore_mandala(args) {
      const mandala = find('mandalas', args.p_mandala);
      if (!mandala.archived_at) raise('mandala_not_archived');
      const position = freeMandalaPlace(mandala.plan_id);
      for (const area of tables.areas) {
        if (area.mandala_id !== mandala.id) continue;
        for (const action of tables.actions) {
          if (action.area_id === area.id && action.archived_at === mandala.archived_at) action.archived_at = null;
        }
        if (area.archived_at === mandala.archived_at) area.archived_at = null;
      }
      Object.assign(mandala, { position, archived_at: null });
      syncGoal(mandala.plan_id);
    },
    move_area_to(args) {
      const area = find('areas', args.p_area);
      if (area.archived_at) raise('area_archived');
      activeMandala(args.p_mandala, area.plan_id);
      if (area.mandala_id === args.p_mandala && area.position === args.p_position) return;
      const other = areaIn(args.p_mandala, args.p_position);
      if ((other?.id ?? null) !== args.p_expected) raise('place_changed');
      if (other) Object.assign(other, { mandala_id: area.mandala_id, position: area.position });
      Object.assign(area, { mandala_id: args.p_mandala, position: args.p_position });
    },
    set_action_link(args) {
      const [a, b] = [args.p_a as string, args.p_b as string].sort();
      const plan = planOf(a);
      tables.action_links = tables.action_links.filter((l) => l.action_a !== a || l.action_b !== b);
      if (args.p_kind) {
        tables.action_links.push({ plan_id: plan.id, action_a: a, action_b: b, kind: args.p_kind });
      }
    },
    reorder_steps(args) {
      (args.p_steps as string[]).forEach((stepId, i) => {
        find('objective_steps', stepId).position = i + 1;
      });
    },
    archive_action(args) {
      const action = find('actions', args.p_action);
      if (action.archived_at) raise('action_archived');
      action.archived_at = moment();
    },
    restore_action(args) {
      const action = find('actions', args.p_action);
      if (taken(args.p_area, args.p_position)) raise('square_taken');
      Object.assign(action, { area_id: args.p_area, position: args.p_position, archived_at: null });
    },
    delete_unused_action(args) {
      const action = find('actions', args.p_action);
      tables.actions = tables.actions.filter((a) => a !== action);
      unlink(action.id);
      tables.habit_schedules = tables.habit_schedules.filter((s) => s.action_id !== action.id);
      tables.objective_steps = tables.objective_steps.filter((s) => s.action_id !== action.id);
    },
    remove_area(args) {
      const area = find('areas', args.p_area);
      const own = tables.actions.filter((a) => a.area_id === area.id);
      if (!own.length) {
        tables.areas = tables.areas.filter((a) => a !== area);
        return 'deleted';
      }
      const at = moment();
      for (const action of own) action.archived_at ??= at;
      area.archived_at = at;
      return 'archived';
    },
    restore_area_to(args) {
      const area = find('areas', args.p_area);
      if (!area.archived_at) raise('area_not_archived');
      activeMandala(args.p_mandala, area.plan_id);
      if (areaIn(args.p_mandala, args.p_position)) raise('square_taken');
      for (const action of tables.actions) {
        if (action.area_id === area.id && action.archived_at === area.archived_at) action.archived_at = null;
      }
      Object.assign(area, { mandala_id: args.p_mandala, position: args.p_position, archived_at: null });
    },
  };

  const READS = [
    'plan_progress',
    'points_history',
    'points_pace',
    'week_review',
    'year_summary',
    'export_backup',
    'last_backup',
  ];
  const rpc = vi.fn((name: string, args: Row) =>
    answer('rpc', name, () => {
      if (!READS.includes(name)) writes.push({ verb: 'rpc', target: name, payload: args });
      return functions[name]!(args);
    }),
  );

  /** The send-reminders function: `target` is its action. */
  const invoke = vi.fn(async (_: string, { body }: { body: { action: string; endpoint?: string } }) => {
    const { data, error } = await answer('invoke', body.action, () => {
      writes.push({ verb: 'invoke', target: body.action, payload: body });
      return body.action === 'public_key' ? { publicKey: FAKE_PUBLIC_KEY } : { sent: true };
    });
    return { data, error };
  });

  return {
    client: { from: vi.fn(from), rpc, functions: { invoke } } as unknown as DataClient,
    rows: (table: Table) => tables[table],
    pauses,
    writes,
    settings,
    /** Makes the next calls fail. The default is what the client returns without a connection. */
    fail(
      verb: Verb,
      target: string,
      error: DbError = { code: '', message: 'TypeError: Failed to fetch' },
      times = 1,
    ) {
      failures.push({ verb, target, reply: { data: null, error }, times });
    },
    /** Makes a write answer without reaching any row. */
    reachNothing(verb: Verb, target: string) {
      failures.push({ verb, target, reply: { data: [], error: null }, times: 1 });
    },
    /** Keeps the calls to a table or function unanswered until `release`. */
    hold(target: string) {
      holding = target;
    },
    /** Answers the next such call with what there is now, but only at `release`. */
    holdReply(verb: Verb, target: string) {
      late = `${verb} ${target}`;
    },
    release() {
      holding = null;
      held.splice(0).forEach((resolve) => resolve());
    },
  };
}

export type FakeDb = ReturnType<typeof createFakeDb>;

export type FakeWeek = {
  week_start: string;
  first_week: string;
  last_week: string;
  default_week: string;
  ended: boolean;
  final: boolean;
  points: number;
  habits: {
    action_id: string;
    title: string;
    icon: string;
    mandala_id: string;
    archived: boolean;
    mode: 'days' | 'times';
    expected: number;
    done: number;
    complete: boolean;
    days: ('done' | 'missed' | 'open' | 'none')[];
  }[];
  hardest: string | null;
  review: { worked: string; hindered: string; adjust: string } | null;
};

export type FakeSummary = {
  marks: number;
  complete_weeks: number;
  earned: number;
  spent: number;
  balance: number;
  objectives_done: number;
  objectives_total: number;
  seals: number;
  months_lit: number;
  redemptions: number;
  can_close: boolean;
  closes_on: string;
  closed_at: string | null;
};

export type FakeProgress = {
  today: string;
  open_dates: string[];
  points: { balance: number; earned: number; spent: number };
  habits: {
    action_id: string;
    archived: boolean;
    has_history: boolean;
    days: {
      date: string;
      available: boolean;
      due: boolean;
      marked: boolean;
      week: { done: number; expected: number; days_left: number };
    }[];
    streak: { count: number; unit: 'days' | 'weeks' };
    done_to_date: number;
    expected_to_date: number;
    progress: number;
    sealed: boolean;
    months: ('lit' | 'open' | 'none')[];
    pause: { starts_on: string; ends_on: string } | null;
  }[];
  objectives: { action_id: string; archived: boolean; has_history: boolean; progress: number; points: number | null }[];
  areas: { area_id: string; progress: number | null; complete: boolean }[];
  mandalas: { mandala_id: string; progress: number | null; complete: boolean }[];
  center: number | null;
};

/** A plan with one mandala, two areas, a daily habit and an objective with steps. */
export function seedPlan(plan: Row = {}): Partial<Record<Table, Row[]>> {
  const base = { plan_id: 'plan' };
  const action = { ...base, completed_on: null, archived_at: null, due_on: null, size: null, minutes: null };
  const goal = String(plan.central_goal ?? 'Estar en forma');
  return {
    vision: [{ body: 'Vivir con calma' }],
    year_plans: [
      {
        id: 'plan',
        year: 2027,
        status: 'preparation',
        central_goal: goal,
        timezone: null,
        starts_on: null,
        ...plan,
      },
    ],
    mandalas: [
      {
        ...base,
        id: 'meta',
        position: 1,
        name: goal.trim().slice(0, 40) || 'Mi meta',
        icon: 'estrella',
        goal,
        archived_at: null,
      },
    ],
    areas: [
      { ...base, mandala_id: 'meta', id: 'salud', position: 1, name: 'Salud', icon: 'cruz', archived_at: null },
      { ...base, mandala_id: 'meta', id: 'hogar', position: 2, name: 'Hogar', icon: 'casa', archived_at: null },
    ],
    actions: [
      { ...action, id: 'run', area_id: 'salud', position: 1, kind: 'habit', title: 'Correr', icon: 'zapatilla', starts_on: '2027-01-01' },
      {
        ...action,
        id: 'paint',
        area_id: 'hogar',
        position: 1,
        kind: 'objective',
        title: 'Pintar la sala',
        icon: 'rodillo',
        starts_on: '2027-01-01',
        due_on: '2027-03-01',
        size: 'medium',
      },
    ],
    habit_schedules: [
      { ...base, id: 's1', action_id: 'run', mode: 'days', weekdays: [1, 3, 5], times: null, effective_from: '2027-01-01' },
    ],
    objective_steps: [
      { ...base, id: 'one', action_id: 'paint', position: 1, title: 'Comprar pintura', done: false },
      { ...base, id: 'two', action_id: 'paint', position: 2, title: 'Cubrir muebles', done: false },
    ],
    rewards: [{ ...base, id: 'cafe', name: 'Un café favorito', icon: 'cafe', cost: 300, archived_at: null }],
  };
}
