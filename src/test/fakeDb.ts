import { vi } from 'vitest';
import type { DataClient } from '@/plan/api';

/**
 * In-memory stand-in for the database: the queries the app uses and a simplified
 * version of its functions. The real rules are tested against the real SQL.
 */

export type Row = Record<string, unknown>;
type DbError = { code: string; message: string };
type Reply = { data: unknown; error: DbError | null };
type Verb = 'select' | 'insert' | 'update' | 'delete' | 'upsert' | 'rpc';

const TABLES = [
  'vision', 'year_plans', 'areas', 'actions', 'habit_schedules', 'habit_logs', 'objective_steps', 'rewards',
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
  const settings = { today: '2026-12-26', nextMonday: '2027-01-04' as string | null };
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
    if (holding === target) return new Promise((resolve) => held.push(() => resolve(run())));
    return Promise.resolve().then(run);
  }

  const defaults: Partial<Record<Table, Row>> = {
    year_plans: { status: 'preparation', central_goal: '', timezone: null, starts_on: null },
    areas: { archived_at: null },
    actions: { due_on: null, size: null, completed_on: null, archived_at: null },
    objective_steps: { done: false },
    rewards: { archived_at: null },
  };

  function from(table: Table) {
    let verb: Verb = 'select';
    let payload: Row = {};
    let columns: string[] | null = null;
    let sort: string | null = null;
    const filters: [string, unknown][] = [];
    const matches = (row: Row) => filters.every(([column, value]) => (row[column] ?? null) === value);
    const pick = (rows: Row[]) =>
      columns ? rows.map((row) => Object.fromEntries(columns!.map((c) => [c, row[c] ?? null]))) : null;

    function work() {
      const rows = tables[table];
      if (verb === 'select') {
        const found = rows.filter(matches);
        if (sort) {
          const key = sort;
          found.sort((a, b) => (a[key]! < b[key]! ? -1 : a[key]! > b[key]! ? 1 : 0));
        }
        return pick(found);
      }
      writes.push({ verb, target: table, payload });
      if (verb === 'insert') {
        if (
          table === 'areas' &&
          rows.some((r) => r.position === payload.position && r.plan_id === payload.plan_id && !r.archived_at)
        ) {
          return raise('duplicate_position');
        }
        const row = { id: id(), ...defaults[table], ...payload };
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
      if (verb === 'update') found.forEach((row) => Object.assign(row, payload));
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
      order(column: string) {
        sort = column;
        return builder;
      },
      then(resolve: (reply: Reply) => unknown, reject?: (reason: unknown) => unknown) {
        return answer(verb, table, work).then(resolve, reject);
      },
    };
    return builder;
  }

  const find = (table: Table, rowId: unknown) => tables[table].find((r) => r.id === rowId) ?? raise('not_found');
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

  const functions: Record<string, (args: Row) => unknown> = {
    start_plan(args) {
      const existing = tables.year_plans.find((p) => p.year === args.p_year);
      if (existing) return existing.id;
      const row = { id: id(), ...defaults.year_plans, year: args.p_year };
      tables.year_plans.push(row);
      return row.id;
    },
    activate_year(args) {
      const plan = find('year_plans', args.p_plan);
      const starts = args.p_from_day_one || settings.today <= '2027-01-01' ? '2027-01-01' : settings.today;
      Object.assign(plan, { status: 'active', timezone: args.p_timezone, starts_on: starts });
      return starts;
    },
    create_habit(args) {
      const action = addAction(args, { kind: 'habit', starts_on: '2027-01-01' });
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
    move_area(args) {
      const area = find('areas', args.p_area);
      const other = tables.areas.find((a) => a.position === args.p_position && !a.archived_at);
      if ((other?.id ?? null) !== args.p_expected) raise('place_changed');
      if (other) other.position = area.position;
      area.position = args.p_position;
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
    restore_area(args) {
      const area = find('areas', args.p_area);
      if (!area.archived_at) raise('area_not_archived');
      if (tables.areas.some((a) => a.position === args.p_position && !a.archived_at)) raise('square_taken');
      for (const action of tables.actions) {
        if (action.area_id === area.id && action.archived_at === area.archived_at) action.archived_at = null;
      }
      Object.assign(area, { position: args.p_position, archived_at: null });
    },
  };

  const rpc = vi.fn((name: string, args: Row) =>
    answer('rpc', name, () => {
      writes.push({ verb: 'rpc', target: name, payload: args });
      return functions[name]!(args);
    }),
  );

  return {
    client: { from: vi.fn(from), rpc } as unknown as DataClient,
    rows: (table: Table) => tables[table],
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
    release() {
      holding = null;
      held.splice(0).forEach((resolve) => resolve());
    },
  };
}

export type FakeDb = ReturnType<typeof createFakeDb>;

/** A plan with two areas, a daily habit and an objective with steps. */
export function seedPlan(plan: Row = {}): Partial<Record<Table, Row[]>> {
  const base = { plan_id: 'plan' };
  const action = { ...base, completed_on: null, archived_at: null, due_on: null, size: null };
  return {
    vision: [{ body: 'Vivir con calma' }],
    year_plans: [
      {
        id: 'plan',
        year: 2027,
        status: 'preparation',
        central_goal: 'Estar en forma',
        timezone: null,
        starts_on: null,
        ...plan,
      },
    ],
    areas: [
      { ...base, id: 'salud', position: 1, name: 'Salud', icon: 'cruz', archived_at: null },
      { ...base, id: 'hogar', position: 2, name: 'Hogar', icon: 'casa', archived_at: null },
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
