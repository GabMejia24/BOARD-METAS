import type { SupabaseClient } from '@supabase/supabase-js';
import type { Action, Area, Frequency, ObjectiveSize, Plan, PlanData, Reward, Schedule, Step } from '@/plan/types';

export type DataClient = Pick<SupabaseClient, 'from' | 'rpc'>;

export type ApiError = { code: string; message: string };

type Response = { data: unknown; error: ApiError | null };

type PlanRow = {
  id: string;
  year: number;
  status: Plan['status'];
  central_goal: string;
  timezone: string | null;
  starts_on: string | null;
};
type AreaRow = { id: string; position: number; name: string; icon: string; archived_at: string | null };
type ActionRow = {
  id: string;
  area_id: string;
  position: number;
  kind: Action['kind'];
  title: string;
  icon: string;
  starts_on: string;
  due_on: string | null;
  size: ObjectiveSize | null;
  completed_on: string | null;
  archived_at: string | null;
};
type ScheduleRow = {
  action_id: string;
  mode: 'days' | 'times';
  weekdays: number[] | null;
  times: number | null;
  effective_from: string;
};
type StepRow = { id: string; action_id: string; position: number; title: string; done: boolean };

const frequencyArgs = (frequency: Frequency) =>
  frequency.mode === 'days'
    ? { p_mode: 'days', p_weekdays: frequency.weekdays, p_times: null }
    : { p_mode: 'times', p_weekdays: null, p_times: frequency.times };

export type NewAction = { areaId: string; position: number; title: string; icon: string };

/**
 * `alive` turns false once this account's screens are gone. From then on nothing is sent:
 * the client would sign the request as whoever is signed in by now.
 */
export function createPlanApi(db: DataClient, alive: () => boolean = () => true) {
  async function send(request: PromiseLike<unknown>): Promise<unknown> {
    // A query is only sent when awaited, so checking first is enough.
    if (!alive()) throw { code: '', message: 'cancelled' } satisfies ApiError;
    const { data, error } = (await request) as Response;
    if (error) throw { code: error.code ?? '', message: error.message } satisfies ApiError;
    return data;
  }

  /** A write that reaches no row did not happen, even though the server reports no error. */
  async function sendRows(request: PromiseLike<unknown>): Promise<void> {
    const data = await send(request);
    if (!Array.isArray(data) || data.length === 0) throw { code: '', message: 'not_found' } satisfies ApiError;
  }

  const rows = async <T>(request: PromiseLike<unknown>) => (await send(request)) as T[];

  async function load(year: number): Promise<PlanData> {
    const [visions, plans] = await Promise.all([
      rows<{ body: string }>(db.from('vision').select('body')),
      rows<PlanRow>(db.from('year_plans').select('id, year, status, central_goal, timezone, starts_on').eq('year', year)),
    ]);
    const vision = visions[0]?.body ?? '';
    const row = plans[0];
    if (!row) {
      return { vision, plan: null, areas: [], actions: [], schedules: [], steps: [], rewards: [], loggedActionIds: [] };
    }

    const [areas, actions, schedules, steps, rewards, logs] = await Promise.all([
      rows<AreaRow>(
        db.from('areas').select('id, position, name, icon, archived_at').eq('plan_id', row.id).order('position'),
      ),
      rows<ActionRow>(
        db
          .from('actions')
          .select('id, area_id, position, kind, title, icon, starts_on, due_on, size, completed_on, archived_at')
          .eq('plan_id', row.id)
          .order('position'),
      ),
      rows<ScheduleRow>(
        db
          .from('habit_schedules')
          .select('action_id, mode, weekdays, times, effective_from')
          .eq('plan_id', row.id)
          .order('effective_from'),
      ),
      rows<StepRow>(
        db.from('objective_steps').select('id, action_id, position, title, done').eq('plan_id', row.id).order('position'),
      ),
      rows<Reward>(
        db.from('rewards').select('id, name, icon, cost').eq('plan_id', row.id).is('archived_at', null).order('cost'),
      ),
      rows<{ action_id: string }>(db.from('habit_logs').select('action_id').eq('plan_id', row.id)),
    ]);

    return {
      vision,
      plan: {
        id: row.id,
        year: row.year,
        status: row.status,
        centralGoal: row.central_goal,
        timezone: row.timezone,
        startsOn: row.starts_on,
      },
      areas: areas.map(
        ({ archived_at, ...area }): Area => ({ ...area, archived: archived_at !== null, archivedAt: archived_at }),
      ),
      actions: actions.map((a) => ({
        id: a.id,
        areaId: a.area_id,
        position: a.position,
        kind: a.kind,
        title: a.title,
        icon: a.icon,
        startsOn: a.starts_on,
        dueOn: a.due_on,
        size: a.size,
        completedOn: a.completed_on,
        archived: a.archived_at !== null,
        archivedAt: a.archived_at,
      })),
      schedules: schedules.map(
        (s): Schedule => ({
          actionId: s.action_id,
          effectiveFrom: s.effective_from,
          frequency:
            s.mode === 'days' ? { mode: 'days', weekdays: s.weekdays ?? [] } : { mode: 'times', times: s.times ?? 1 },
        }),
      ),
      steps: steps.map((s): Step => ({ id: s.id, actionId: s.action_id, position: s.position, title: s.title, done: s.done })),
      rewards,
      loggedActionIds: logs.map((log) => log.action_id),
    };
  }

  return {
    load,

    saveVision: (body: string) => sendRows(db.from('vision').upsert({ body }).select('body')),

    startPlan: async (year: number, timezone: string) =>
      (await send(db.rpc('start_plan', { p_year: year, p_timezone: timezone }))) as string,
    saveCentralGoal: (planId: string, goal: string) =>
      sendRows(db.from('year_plans').update({ central_goal: goal }).eq('id', planId).select('id')),
    activateYear: async (planId: string, timezone: string, fromDayOne: boolean) =>
      (await send(
        db.rpc('activate_year', { p_plan: planId, p_timezone: timezone, p_from_day_one: fromDayOne }),
      )) as string,

    addArea: (planId: string, position: number, name: string, icon: string) =>
      sendRows(db.from('areas').insert({ plan_id: planId, position, name, icon }).select('id')),
    updateArea: (id: string, name: string, icon: string) =>
      sendRows(db.from('areas').update({ name, icon }).eq('id', id).select('id')),
    /** `expected` is who was seen in that place, so a change made elsewhere is not overwritten. */
    moveArea: async (id: string, position: number, expected: string | null) => {
      await send(db.rpc('move_area', { p_area: id, p_position: position, p_expected: expected }));
    },
    restoreArea: async (id: string, position: number) => {
      await send(db.rpc('restore_area', { p_area: id, p_position: position }));
    },
    removeArea: async (id: string) => (await send(db.rpc('remove_area', { p_area: id }))) as 'deleted' | 'archived',

    createHabit: async ({ areaId, position, title, icon }: NewAction, frequency: Frequency) => {
      await send(
        db.rpc('create_habit', {
          p_area: areaId,
          p_position: position,
          p_title: title,
          p_icon: icon,
          ...frequencyArgs(frequency),
        }),
      );
    },
    createObjective: async (
      { areaId, position, title, icon }: NewAction,
      dueOn: string,
      size: ObjectiveSize,
      steps: string[],
    ) => {
      await send(
        db.rpc('create_objective', {
          p_area: areaId,
          p_position: position,
          p_title: title,
          p_icon: icon,
          p_due_on: dueOn,
          p_size: size,
          p_steps: steps,
        }),
      );
    },
    updateAction: (id: string, changes: { title?: string; icon?: string; dueOn?: string; size?: ObjectiveSize }) => {
      const { dueOn, ...rest } = changes;
      return sendRows(
        db
          .from('actions')
          .update(dueOn === undefined ? rest : { ...rest, due_on: dueOn })
          .eq('id', id)
          .select('id'),
      );
    },
    frequencyChangeDate: async (actionId: string) =>
      (await send(db.rpc('frequency_change_date', { p_action: actionId }))) as string | null,
    /** `from` is the date the user was shown; the server refuses if it no longer holds. */
    setHabitFrequency: async (actionId: string, frequency: Frequency, from: string) =>
      (await send(
        db.rpc('set_habit_frequency', { p_action: actionId, ...frequencyArgs(frequency), p_from: from }),
      )) as string,
    moveAction: async (id: string, areaId: string, position: number, expected: string | null) => {
      await send(db.rpc('move_action', { p_action: id, p_area: areaId, p_position: position, p_expected: expected }));
    },
    archiveAction: async (id: string) => {
      await send(db.rpc('archive_action', { p_action: id }));
    },
    restoreAction: async (id: string, areaId: string, position: number) => {
      await send(db.rpc('restore_action', { p_action: id, p_area: areaId, p_position: position }));
    },
    deleteAction: async (id: string) => {
      await send(db.rpc('delete_unused_action', { p_action: id }));
    },

    addStep: (planId: string, actionId: string, position: number, title: string) =>
      sendRows(
        db.from('objective_steps').insert({ plan_id: planId, action_id: actionId, position, title }).select('id'),
      ),
    updateStep: (id: string, changes: { title: string } | { done: boolean }) =>
      sendRows(db.from('objective_steps').update(changes).eq('id', id).select('id')),
    deleteStep: (id: string) => sendRows(db.from('objective_steps').delete().eq('id', id).select('id')),
    reorderSteps: async (actionId: string, ids: string[]) => {
      await send(db.rpc('reorder_steps', { p_action: actionId, p_steps: ids }));
    },

    addReward: (planId: string, name: string, icon: string, cost: number) =>
      sendRows(db.from('rewards').insert({ plan_id: planId, name, icon, cost }).select('id')),
    // Rewards are never deleted: redemptions point at them.
    removeReward: (id: string) =>
      sendRows(db.from('rewards').update({ archived_at: new Date().toISOString() }).eq('id', id).select('id')),
  };
}

export type PlanApi = ReturnType<typeof createPlanApi>;
