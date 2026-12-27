import type { SupabaseClient } from '@supabase/supabase-js';
import type { MarkOp } from '@/offline/queue';
import type {
  Action,
  ActionLink,
  Area,
  Frequency,
  Mandala,
  ObjectiveSize,
  Plan,
  PlanData,
  PointsPace,
  PointsItem,
  PointsWeek,
  Progress,
  ReviewAnswers,
  Reward,
  Schedule,
  Step,
  WeekHabit,
  WeekReview,
  YearSummary,
} from '@/plan/types';
import { DEFAULT_LEVEL, type ReminderLevel } from '@/push/levels';

export type DataClient = Pick<SupabaseClient, 'from' | 'rpc'> & {
  functions: Pick<SupabaseClient['functions'], 'invoke'>;
};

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
type MandalaRow = {
  id: string;
  position: number;
  name: string;
  icon: string;
  goal: string;
  reminders_on: boolean;
  reminder_time: string;
  archived_at: string | null;
};
type AreaRow = {
  id: string;
  mandala_id: string;
  position: number;
  name: string;
  icon: string;
  archived_at: string | null;
};
type LinkRow = { action_a: string; action_b: string; kind: ActionLink['kind'] };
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
  minutes: number | null;
  reminder_time: string | null;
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

type RewardRow = Reward & { archived_at: string | null };
type RedemptionRow = { id: string; reward_id: string; reward_name: string; cost: number; redeemed_at: string };

type ProgressRow = {
  today: string;
  open_dates: string[];
  points: Progress['points'];
  habits: {
    action_id: string;
    archived: boolean;
    has_history: boolean;
    days: (Omit<Progress['habits'][number]['days'][number], 'week'> & {
      week: { done: number; expected: number; days_left: number };
    })[];
    streak: Progress['habits'][number]['streak'];
    done_to_date: number;
    expected_to_date: number;
    progress: number;
    sealed: boolean;
    months: Progress['habits'][number]['months'];
    pause: { starts_on: string; ends_on: string } | null;
  }[];
  objectives: { action_id: string; archived: boolean; has_history: boolean; progress: number; points: number | null }[];
  areas: { area_id: string; progress: number | null; complete: boolean }[];
  mandalas: { mandala_id: string; progress: number | null; complete: boolean }[];
  center: number | null;
};
type PointsItemRow =
  | { kind: 'habit'; action_id: string; title: string; icon: string; marks: number; points: number; bonus: number }
  | { kind: 'objective'; action_id: string; title: string; icon: string; points: number; date: string }
  | { kind: 'redemption'; title: string; points: number; date: string };
type PointsWeekRow = { week_start: string; total: number; items: PointsItemRow[] };

type WeekReviewRow = {
  week_start: string;
  first_week: string;
  last_week: string;
  ended: boolean;
  final: boolean;
  points: number;
  habits: (Omit<WeekHabit, 'actionId' | 'mandalaId'> & { action_id: string; mandala_id: string })[];
  hardest: string | null;
  review: ReviewAnswers | null;
};
type YearSummaryRow = {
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

const toWeekReview = (row: WeekReviewRow): WeekReview => ({
  weekStart: row.week_start,
  firstWeek: row.first_week,
  lastWeek: row.last_week,
  ended: row.ended,
  final: row.final,
  points: row.points,
  habits: row.habits.map(({ action_id, mandala_id, ...habit }) => ({
    ...habit,
    actionId: action_id,
    mandalaId: mandala_id,
  })),
  hardest: row.hardest,
  review: row.review,
});

const toProgress = (row: ProgressRow): Progress => ({
  today: row.today,
  openDates: row.open_dates,
  points: row.points,
  habits: row.habits.map((h) => ({
    actionId: h.action_id,
    hasHistory: h.has_history,
    days: h.days.map(({ week, ...day }) => ({
      ...day,
      week: { done: week.done, expected: week.expected, daysLeft: week.days_left },
    })),
    streak: h.streak,
    doneToDate: h.done_to_date,
    expectedToDate: h.expected_to_date,
    progress: h.progress,
    sealed: h.sealed,
    months: h.months,
    pause: h.pause && { startsOn: h.pause.starts_on, endsOn: h.pause.ends_on },
  })),
  objectives: row.objectives.map((o) => ({
    actionId: o.action_id,
    hasHistory: o.has_history,
    progress: o.progress,
    points: o.points,
  })),
  areas: row.areas.map((area) => ({ areaId: area.area_id, progress: area.progress, complete: area.complete })),
  mandalas: row.mandalas.map((m) => ({ mandalaId: m.mandala_id, progress: m.progress, complete: m.complete })),
  center: row.center,
});

/** The database writes times with seconds; the app works to the minute. */
const toMinute = (time: string) => time.slice(0, 5);

/** The server answers at most this many rows, so a list that long says nothing about what is missing. */
const MAX_ROWS = 1000;

/** Whether the tables and plan_progress, read apart, tell the same story. */
function agree(
  mandalas: MandalaRow[],
  areas: AreaRow[],
  actions: ActionRow[],
  redemptions: RedemptionRow[],
  progress: ProgressRow,
) {
  const spent = redemptions.reduce((sum, redemption) => sum + redemption.cost, 0);
  if (redemptions.length < MAX_ROWS && spent !== progress.points.spent) return false;
  const known = new Set(mandalas.map((m) => m.id));
  const counted = new Set(progress.mandalas.map((m) => m.mandala_id));
  if (!areas.every((area) => known.has(area.mandala_id))) return false;
  if (!mandalas.every((m) => m.archived_at !== null || counted.has(m.id))) return false;
  const habits = new Map(progress.habits.map((h) => [h.action_id, h]));
  const objectives = new Map(progress.objectives.map((o) => [o.action_id, o]));
  return (
    (actions.length >= MAX_ROWS || habits.size + objectives.size === actions.length) &&
    actions.every((action) => {
      const archived = action.archived_at !== null;
      if (action.kind === 'habit') return habits.get(action.id)?.archived === archived;
      const objective = objectives.get(action.id);
      return objective?.archived === archived && (objective.points === null) === (action.completed_on === null);
    })
  );
}

const toPointsItem = (item: PointsItemRow): PointsItem => {
  if (item.kind === 'redemption') return item;
  const { action_id, ...rest } = item;
  return { ...rest, actionId: action_id };
};

const toReward = ({ id, name, icon, cost }: RewardRow): Reward => ({ id, name, icon, cost });

const frequencyArgs = (frequency: Frequency) =>
  frequency.mode === 'days'
    ? { p_mode: 'days', p_weekdays: frequency.weekdays, p_times: null }
    : { p_mode: 'times', p_weekdays: null, p_times: frequency.times };

export type MandalaFields = { name: string; icon: string; goal: string };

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

  const loadProgress = async (planId: string) =>
    (await send(db.rpc('plan_progress', { p_plan: planId }))) as ProgressRow;

  async function callReminders(body: { action: 'public_key' } | { action: 'test'; endpoint: string }) {
    // Unlike a query, a function call leaves at once, so this is checked before making it.
    if (!alive()) throw { code: '', message: 'cancelled' } satisfies ApiError;
    const { data, error } = (await db.functions.invoke('send-reminders', { body })) as {
      data: unknown;
      error: { name?: string; message?: string } | null;
    };
    if (error) {
      const offline = error.name === 'FunctionsFetchError';
      throw { code: '', message: offline ? 'Failed to fetch' : (error.message ?? '') } satisfies ApiError;
    }
    return data;
  }

  /**
   * A change made elsewhere between the reads shows as a contradiction: one more try, and if it
   * persists the load fails, so the last good view stays on screen.
   */
  async function load(year: number): Promise<PlanData> {
    const first = await readPlan(year);
    if (first.consistent) return first.data;
    const second = await readPlan(year);
    if (second.consistent) return second.data;
    throw { code: '', message: 'inconsistent_read' } satisfies ApiError;
  }

  async function readPlan(year: number): Promise<{ data: PlanData; consistent: boolean }> {
    const [visions, plans] = await Promise.all([
      rows<{ body: string }>(db.from('vision').select('body')),
      rows<PlanRow>(db.from('year_plans').select('id, year, status, central_goal, timezone, starts_on').eq('year', year)),
    ]);
    const vision = visions[0]?.body ?? '';
    const row = plans[0];
    if (!row) {
      const data: PlanData = {
        vision,
        plan: null,
        mandalas: [],
        links: [],
        areas: [],
        actions: [],
        schedules: [],
        steps: [],
        rewards: [],
        archivedRewards: [],
        redemptions: [],
        progress: null,
      };
      return { data, consistent: true };
    }

    const [mandalas, links, areas, actions, schedules, steps, rewards, redemptions, progress] = await Promise.all([
      rows<MandalaRow>(
        db
          .from('mandalas')
          .select('id, position, name, icon, goal, reminders_on, reminder_time, archived_at')
          .eq('plan_id', row.id)
          .order('position'),
      ),
      rows<LinkRow>(db.from('action_links').select('action_a, action_b, kind').eq('plan_id', row.id)),
      rows<AreaRow>(
        db
          .from('areas')
          .select('id, mandala_id, position, name, icon, archived_at')
          .eq('plan_id', row.id)
          .order('position'),
      ),
      rows<ActionRow>(
        db
          .from('actions')
          .select('id, area_id, position, kind, title, icon, starts_on, due_on, size, completed_on, minutes, reminder_time, archived_at')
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
      rows<RewardRow>(
        db.from('rewards').select('id, name, icon, cost, archived_at').eq('plan_id', row.id).order('cost'),
      ),
      rows<RedemptionRow>(
        db
          .from('redemptions')
          .select('id, reward_id, reward_name, cost, redeemed_at')
          .eq('plan_id', row.id)
          .order('redeemed_at', { ascending: false })
          .order('id', { ascending: false }),
      ),
      loadProgress(row.id),
    ]);

    const data: PlanData = {
      vision,
      plan: {
        id: row.id,
        year: row.year,
        status: row.status,
        centralGoal: row.central_goal,
        timezone: row.timezone,
        startsOn: row.starts_on,
      },
      mandalas: mandalas.map(
        ({ archived_at, reminders_on, reminder_time, ...mandala }): Mandala => ({
          ...mandala,
          remindersOn: reminders_on !== false,
          reminderTime: toMinute(reminder_time ?? '21:00'),
          archived: archived_at !== null,
          archivedAt: archived_at,
        }),
      ),
      links: links.map((l) => ({ a: l.action_a, b: l.action_b, kind: l.kind })),
      areas: areas.map(
        ({ archived_at, mandala_id, ...area }): Area => ({
          ...area,
          mandalaId: mandala_id,
          archived: archived_at !== null,
          archivedAt: archived_at,
        }),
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
        minutes: a.minutes,
        reminderTime: a.reminder_time ? toMinute(a.reminder_time) : null,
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
      rewards: rewards.filter((r) => r.archived_at === null).map(toReward),
      archivedRewards: rewards.filter((r) => r.archived_at !== null).map(toReward),
      redemptions: redemptions.map((r) => ({
        id: r.id,
        rewardId: r.reward_id,
        name: r.reward_name,
        cost: r.cost,
        redeemedAt: r.redeemed_at,
      })),
      progress: toProgress(progress),
    };
    return { data, consistent: agree(mandalas, areas, actions, redemptions, progress) };
  }

  return {
    load,
    loadPointsHistory: async (planId: string): Promise<PointsWeek[]> =>
      ((await send(db.rpc('points_history', { p_plan: planId }))) as PointsWeekRow[]).map((week) => ({
        weekStart: week.week_start,
        total: week.total,
        items: week.items.map(toPointsItem),
      })),

    /** Without a week the server picks one. */
    loadWeekReview: async (planId: string, week: string | null) =>
      toWeekReview((await send(db.rpc('week_review', { p_plan: planId, p_week: week }))) as WeekReviewRow),
    /** An answer left out stays as saved, so what another device wrote is not overwritten. */
    saveReview: async (planId: string, week: string, changes: Partial<ReviewAnswers>) => {
      await send(
        db.rpc('save_review', {
          p_plan: planId,
          p_week: week,
          p_worked: changes.worked ?? null,
          p_hindered: changes.hindered ?? null,
          p_adjust: changes.adjust ?? null,
        }),
      );
    },
    loadYearSummary: async (planId: string): Promise<YearSummary> => {
      const row = (await send(db.rpc('year_summary', { p_plan: planId }))) as YearSummaryRow;
      return {
        marks: row.marks,
        completeWeeks: row.complete_weeks,
        earned: row.earned,
        spent: row.spent,
        balance: row.balance,
        objectivesDone: row.objectives_done,
        objectivesTotal: row.objectives_total,
        seals: row.seals,
        monthsLit: row.months_lit,
        redemptions: row.redemptions,
        canClose: row.can_close,
        closesOn: row.closes_on,
        closedAt: row.closed_at,
      };
    },
    /** `expectedBalance` is what the person was shown. */
    closeYear: async (planId: string, expectedBalance: number) => {
      await send(db.rpc('close_year', { p_plan: planId, p_expected_balance: expectedBalance }));
    },

    /** Every mark and unmark. `secondsAgo` is how long ago it was tapped. */
    syncMark: async (mark: MarkOp, secondsAgo: number) =>
      (await send(
        db.rpc('sync_mark', {
          p_op: mark.op,
          p_action: mark.actionId,
          p_date: mark.date,
          p_marked: mark.marked,
          p_seconds_ago: secondsAgo,
          p_after: mark.after,
        }),
      )) as 'applied' | 'superseded',
    exportBackup: async () => await send(db.rpc('export_backup')),
    noteBackup: async () => {
      await send(db.rpc('note_backup'));
    },
    lastBackup: async () => (await send(db.rpc('last_backup'))) as string | null,
    /** `expected` is what the person was told; the server refuses if it no longer holds. */
    completeObjective: async (actionId: string, expected: number) =>
      (await send(db.rpc('complete_objective', { p_action: actionId, p_expected: expected }))) as number,
    reopenObjective: async (actionId: string) => {
      await send(db.rpc('reopen_objective', { p_action: actionId }));
    },
    /** Without an end the pause lasts until December 31. Returns the day it starts. */
    pauseHabit: async (actionId: string, endsOn: string | null) =>
      (await send(db.rpc('pause_habit', { p_action: actionId, p_ends_on: endsOn }))) as string,
    resumeHabit: async (actionId: string) => {
      await send(db.rpc('resume_habit', { p_action: actionId }));
    },

    saveVision: (body: string) => sendRows(db.from('vision').upsert({ body }).select('body')),

    startPlan: async (year: number, timezone: string) =>
      (await send(db.rpc('start_plan', { p_year: year, p_timezone: timezone }))) as string,
    saveCentralGoal: (planId: string, goal: string) =>
      sendRows(db.from('year_plans').update({ central_goal: goal }).eq('id', planId).select('id')),
    activateYear: async (planId: string, timezone: string, fromDayOne: boolean) =>
      (await send(
        db.rpc('activate_year', { p_plan: planId, p_timezone: timezone, p_from_day_one: fromDayOne }),
      )) as string,

    createMandala: async (planId: string, { name, icon, goal }: MandalaFields) =>
      (await send(
        db.rpc('create_mandala', { p_plan: planId, p_name: name, p_icon: icon, p_goal: goal }),
      )) as string,
    updateMandala: (id: string, changes: Partial<MandalaFields>) =>
      sendRows(db.from('mandalas').update(changes).eq('id', id).select('id')),
    removeMandala: async (id: string) =>
      (await send(db.rpc('remove_mandala', { p_mandala: id }))) as 'deleted' | 'archived',
    restoreMandala: async (id: string) => {
      await send(db.rpc('restore_mandala', { p_mandala: id }));
    },

    addArea: (planId: string, mandalaId: string, position: number, name: string, icon: string) =>
      sendRows(
        db.from('areas').insert({ plan_id: planId, mandala_id: mandalaId, position, name, icon }).select('id'),
      ),
    updateArea: (id: string, name: string, icon: string) =>
      sendRows(db.from('areas').update({ name, icon }).eq('id', id).select('id')),
    /** `expected` is who was seen in that place, so a change made elsewhere is not overwritten. */
    moveArea: async (id: string, mandalaId: string, position: number, expected: string | null) => {
      await send(
        db.rpc('move_area_to', { p_area: id, p_mandala: mandalaId, p_position: position, p_expected: expected }),
      );
    },
    restoreArea: async (id: string, mandalaId: string, position: number) => {
      await send(db.rpc('restore_area_to', { p_area: id, p_mandala: mandalaId, p_position: position }));
    },
    removeArea: async (id: string) => (await send(db.rpc('remove_area', { p_area: id }))) as 'deleted' | 'archived',

    createHabit: async (
      { areaId, position, title, icon }: NewAction,
      frequency: Frequency,
      minutes: number | null = null,
      reminderTime: string | null = null,
    ) => {
      await send(
        db.rpc('create_habit', {
          p_area: areaId,
          p_position: position,
          p_title: title,
          p_icon: icon,
          ...frequencyArgs(frequency),
          p_minutes: minutes,
          p_reminder_time: reminderTime,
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
    updateAction: (
      id: string,
      changes: {
        title?: string;
        icon?: string;
        dueOn?: string;
        size?: ObjectiveSize;
        minutes?: number | null;
        reminderTime?: string | null;
      },
    ) => {
      const { dueOn, reminderTime, ...rest } = changes;
      return sendRows(
        db
          .from('actions')
          .update({
            ...rest,
            ...(dueOn !== undefined && { due_on: dueOn }),
            ...(reminderTime !== undefined && { reminder_time: reminderTime }),
          })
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

    /** `null` removes what was said about the pair; the order of the two does not matter. */
    setActionLink: async (a: string, b: string, kind: ActionLink['kind'] | null) => {
      await send(db.rpc('set_action_link', { p_a: a, p_b: b, p_kind: kind }));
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

    setMandalaReminder: (id: string, changes: { remindersOn?: boolean; reminderTime?: string }) =>
      sendRows(
        db
          .from('mandalas')
          .update({
            ...(changes.remindersOn !== undefined && { reminders_on: changes.remindersOn }),
            ...(changes.reminderTime !== undefined && { reminder_time: changes.reminderTime }),
          })
          .eq('id', id)
          .select('id'),
      ),
    loadReminderLevel: async (): Promise<ReminderLevel> =>
      (await rows<{ level: ReminderLevel }>(db.from('reminder_settings').select('level')))[0]?.level ?? DEFAULT_LEVEL,
    saveReminderLevel: (level: ReminderLevel) =>
      sendRows(db.from('reminder_settings').upsert({ level }).select('level')),

    publicKey: async () => {
      const key = ((await callReminders({ action: 'public_key' })) as { publicKey?: unknown } | null)?.publicKey;
      if (typeof key !== 'string' || !key) throw { code: '', message: 'no_public_key' } satisfies ApiError;
      return key;
    },
    sendTestReminder: async (endpoint: string) => {
      await callReminders({ action: 'test', endpoint });
    },
    /** The id of the record, which every reminder sent to it names. */
    registerDevice: async (endpoint: string, p256dh: string, auth: string) =>
      (await send(db.rpc('register_device', { p_endpoint: endpoint, p_p256dh: p256dh, p_auth: auth }))) as string,
    removeDevice: async (endpoint: string) => {
      await send(db.rpc('remove_device', { p_endpoint: endpoint }));
    },
    deviceRegistered: async (endpoint: string) =>
      (await rows<{ id: string }>(db.from('push_devices').select('id').eq('endpoint', endpoint))).length > 0,

    addReward: (planId: string, name: string, icon: string, cost: number) =>
      sendRows(db.from('rewards').insert({ plan_id: planId, name, icon, cost }).select('id')),
    updateReward: (id: string, name: string, icon: string, cost: number) =>
      sendRows(db.from('rewards').update({ name, icon, cost }).eq('id', id).select('id')),
    archiveReward: async (id: string) => {
      await send(db.rpc('archive_reward', { p_reward: id }));
    },
    restoreReward: async (id: string) => {
      await send(db.rpc('restore_reward', { p_reward: id }));
    },
    /** Only one that was never redeemed. */
    deleteReward: async (id: string) => {
      await send(db.rpc('delete_unused_reward', { p_reward: id }));
    },
    /**
     * `expectedCost` is what the person was shown. Sending the same `request` again returns the
     * redemption already made, so a retry never charges twice.
     */
    redeemReward: async (rewardId: string, expectedCost: number, request: string) =>
      (await send(
        db.rpc('redeem_reward', { p_reward: rewardId, p_expected_cost: expectedCost, p_request: request }),
      )) as string,
    undoRedemption: async (id: string) => {
      await send(db.rpc('undo_redemption', { p_redemption: id }));
    },
    loadPointsPace: async (planId: string) => (await send(db.rpc('points_pace', { p_plan: planId }))) as PointsPace,
  };
}

export type PlanApi = ReturnType<typeof createPlanApi>;
