/**
 * What Hoy can say without the server: which days are open, what is due and about how many
 * points there are. It is an estimate for showing only. The database decides.
 */
import { addDays, isoWeekday, mondayOf } from '@/plan/dates';
import type { DayState, HabitProgress, PlanData, Schedule } from '@/plan/types';

export type OfflineView = { data: PlanData; estimated: boolean };

/** As the database does: the latest frequency in force by that week's Sunday. */
function frequencyFor(schedules: Schedule[], actionId: string, monday: string) {
  const own = schedules
    .filter((s) => s.actionId === actionId)
    .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  return (own.filter((s) => s.effectiveFrom <= addDays(monday, 6)).at(-1) ?? own[0])?.frequency;
}

/** The week's own bonus: the goal met with more than 3 usable days. */
const bonus = (done: number, expected: number, usable: number) => (expected >= 1 && done === expected && usable > 3 ? 20 : 0);

const quota = (times: number, availableDays: number) =>
  availableDays <= 0 ? 0 : Math.min(availableDays, Math.max(1, Math.round((times * availableDays) / 7)));

/** Today and yesterday, inside the year. The longer initial load is left to the server. */
function openDatesOn(data: PlanData, today: string) {
  const { year, startsOn } = data.plan!;
  const first = startsOn ?? `${year}-01-01`;
  if (today < first) return [];
  return [today, addDays(today, -1)].filter((date) => date >= first && date <= `${year}-12-31`);
}

/**
 * `marks` is what was tapped and not read back, by "action|date". `offline` says the reading
 * cannot be refreshed now; a later day than the reading's is worked out either way.
 */
export function offlineView(data: PlanData, marks: Readonly<Record<string, boolean>>, today: string, offline: boolean): OfflineView {
  const { plan, progress } = data;
  const newDay = progress !== null && today > progress.today;
  if (plan?.status !== 'active' || !progress || (!newDay && !offline)) return { data, estimated: false };

  const openDates = newDay ? openDatesOn(data, today) : progress.openDates;
  let points = 0;
  let touched = false;

  function habitView(habit: HabitProgress): HabitProgress {
    const action = data.actions.find((a) => a.id === habit.actionId);
    if (!action) return habit;
    const read = new Map(habit.days.map((day) => [day.date, day]));
    const own = Object.entries(marks).flatMap(([key, marked]) => {
      const [actionId, date] = key.split('|') as [string, string];
      return actionId === habit.actionId ? [{ date, marked }] : [];
    });
    const marked = new Map<string, boolean>(habit.days.map((day) => [day.date, day.marked]));
    for (const mark of own) marked.set(mark.date, mark.marked);

    const first = action.startsOn > plan!.startsOn! ? action.startsOn : plan!.startsOn!;
    const available = (date: string) =>
      read.get(date)?.available ??
      (!action.archived &&
        date >= first &&
        date <= `${plan!.year}-12-31` &&
        !(habit.pause && date >= habit.pause.startsOn && date <= habit.pause.endsOn));
    const weekDates = (monday: string) => Array.from({ length: 7 }, (_, i) => addDays(monday, i));

    /** The week as read, plus what was tapped since, counting the points that moves. */
    const weeks = new Map<string, { done: number; expected: number; mode: string; usable: number; capped: boolean }>();
    function week(date: string) {
      const monday = mondayOf(date);
      let found = weeks.get(monday);
      if (found) return found;
      const frequency = frequencyFor(data.schedules, habit.actionId, monday);
      const known = habit.days.find((day) => mondayOf(day.date) === monday)?.week;
      const usable = weekDates(monday).filter(available);
      const expected =
        known?.expected ??
        (frequency?.mode === 'days'
          ? usable.filter((day) => frequency.weekdays.includes(isoWeekday(day))).length
          : quota(frequency?.times ?? 0, usable.length));
      const mode = frequency?.mode ?? 'days';
      const done = known?.done ?? 0;
      // A full quota may hide more marks: days up to the reading that it does not list, plus the
      // marks it does list, could add up to more than the quota.
      const unread = usable.filter((day) => day <= progress!.today && !read.has(day)).length;
      const listed = habit.days.filter((day) => mondayOf(day.date) === monday && day.marked).length;
      const capped = mode === 'times' && done >= expected && unread + listed > expected;
      found = { done, expected, mode, usable: usable.length, capped };
      weeks.set(monday, found);
      return found;
    }

    for (const mark of own) {
      if (mark.marked === (read.get(mark.date)?.marked ?? false)) continue;
      const current = week(mark.date);
      touched = true;
      // Nothing to add to a full quota, and no telling whether an unmark takes anything away.
      if (current.capped) continue;
      // With fixed days, only those days count.
      const due = read.get(mark.date)?.due;
      const frequency = frequencyFor(data.schedules, habit.actionId, mondayOf(mark.date));
      if (frequency?.mode === 'days' && !(due ?? frequency.weekdays.includes(isoWeekday(mark.date)))) continue;
      const next = current.done + (mark.marked ? 1 : -1);
      const counted = (done: number) => (current.mode === 'times' ? Math.min(done, current.expected) : done);
      const worth = (done: number) => 10 * counted(done) + bonus(counted(done), current.expected, current.usable);
      points += worth(next) - worth(current.done);
      current.done = next;
    }

    const days = openDates.map((date): DayState => {
      const frequency = frequencyFor(data.schedules, habit.actionId, mondayOf(date));
      const current = week(date);
      const sunday = addDays(mondayOf(date), 6);
      return {
        date,
        available: available(date),
        due:
          read.get(date)?.due ??
          (frequency?.mode === 'days' && available(date) && frequency.weekdays.includes(isoWeekday(date))),
        marked: marked.get(date) ?? false,
        week: {
          done: Math.max(0, Math.min(current.done, current.expected)),
          expected: current.expected,
          daysLeft: weekDates(mondayOf(date)).filter((d) => d >= date && d <= sunday && available(d) && !marked.get(d)).length,
        },
      };
    });
    return { ...habit, days };
  }

  const habits = progress.habits.map(habitView);
  return {
    data: {
      ...data,
      progress: {
        ...progress,
        today: newDay ? today : progress.today,
        openDates,
        habits,
        points: {
          ...progress.points,
          balance: progress.points.balance + points,
          earned: progress.points.earned + points,
        },
      },
    },
    estimated: newDay || touched,
  };
}
