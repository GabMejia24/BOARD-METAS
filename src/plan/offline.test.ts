import { describe, expect, it } from 'vitest';
import { offlineView } from '@/plan/offline';
import type { DayState, PlanData, Schedule } from '@/plan/types';

const day = (date: string, more: Partial<DayState> = {}): DayState => ({
  date,
  available: true,
  due: true,
  marked: false,
  week: { done: 0, expected: 3, daysLeft: 3 },
  ...more,
});

const days: Schedule = { actionId: 'run', effectiveFrom: '2027-01-01', frequency: { mode: 'days', weekdays: [1, 3, 5] } };
const times: Schedule = { actionId: 'read', effectiveFrom: '2027-01-01', frequency: { mode: 'times', times: 3 } };

/** Read on Sunday, March 28, 2027: the last day of a week, and close to a new month. */
function read({
  today = '2027-03-28',
  openDates = ['2027-03-28', '2027-03-27'],
  runDays = [day('2027-03-28', { week: { done: 2, expected: 3, daysLeft: 1 } }), day('2027-03-27', { due: false, week: { done: 2, expected: 3, daysLeft: 2 } })],
  readDays = [day('2027-03-28', { due: false, week: { done: 3, expected: 3, daysLeft: 0 } }), day('2027-03-27', { due: false, marked: true, week: { done: 3, expected: 3, daysLeft: 1 } })],
  pause = null as { startsOn: string; endsOn: string } | null,
  balance = 100,
} = {}): PlanData {
  const habit = (actionId: string, list: DayState[], stop: typeof pause = null) => ({
    actionId,
    hasHistory: true,
    days: list,
    streak: { count: 4, unit: 'days' as const },
    doneToDate: 1,
    expectedToDate: 1,
    progress: 0.2,
    sealed: false,
    months: [],
    pause: stop,
  });
  const action = { areaId: 'salud', position: 1, kind: 'habit' as const, icon: 'x', startsOn: '2027-01-01', archived: false };
  return {
    plan: { id: 'plan', year: 2027, status: 'active', centralGoal: '', timezone: 'UTC', startsOn: '2027-01-01' },
    actions: [
      { ...action, id: 'run', title: 'Correr' },
      { ...action, id: 'read', title: 'Leer' },
    ],
    schedules: [days, times],
    progress: {
      today,
      openDates,
      points: { balance, earned: balance, spent: 0 },
      habits: [habit('run', runDays, pause), habit('read', readDays)],
      objectives: [],
      areas: [],
      mandalas: [],
      center: 0,
    },
  } as unknown as PlanData;
}

const habit = (data: PlanData, id: string) => data.progress!.habits.find((h) => h.actionId === id)!;

describe('the same day', () => {
  it('leaves the reading alone while there is a connection', () => {
    const data = read();
    expect(offlineView(data, { 'run|2027-03-28': true }, '2027-03-28', false)).toEqual({ data, estimated: false });
  });

  it('adds what is pending to the last balance, and says it is an estimate', () => {
    const view = offlineView(read(), { 'run|2027-03-28': true }, '2027-03-28', true);
    expect(view.estimated).toBe(true);
    // Ten for the mark and twenty for the week it completes.
    expect(view.data.progress!.points.balance).toBe(130);
    expect(habit(view.data, 'run').days[0]!.week.done).toBe(3);
  });

  it('counts nothing beyond the weekly quota', () => {
    expect(offlineView(read(), { 'read|2027-03-28': true }, '2027-03-28', true).data.progress!.points.balance).toBe(100);
  });

  const week = (done: number, expected: number) => ({ done, expected, daysLeft: 1 });
  const balance = (data: PlanData, marks: Record<string, boolean>, today = data.progress!.today) =>
    offlineView(data, marks, today, true).data.progress!.points.balance;

  it('adds the 20 of a week that a tap completes, only with more than 3 days available', () => {
    expect(balance(read(), { 'run|2027-03-28': true })).toBe(130);
    // Three usable days: completing it pays no bonus.
    const short = read({
      pause: { startsOn: '2027-03-22', endsOn: '2027-03-25' },
    });
    expect(balance(short, { 'run|2027-03-28': true })).toBe(110);
  });

  it('takes the 20 back when an unmark undoes a week known in full', () => {
    const data = read({
      runDays: [
        day('2027-03-28', { due: false, week: week(3, 3) }),
        day('2027-03-27', { due: false, week: week(3, 3) }),
      ],
    });
    // Monday, Wednesday and Friday: nothing beyond the three due days counts.
    expect(balance(data, { 'run|2027-03-24': false })).toBe(100);
    const due = read({
      today: '2027-03-26',
      openDates: ['2027-03-26', '2027-03-25'],
      runDays: [day('2027-03-26', { marked: true, week: week(3, 3) }), day('2027-03-25', { due: false, week: week(3, 3) })],
    });
    expect(balance(due, { 'run|2027-03-26': false })).toBe(70);
  });

  it('takes nothing when the reading cannot tell whether there were marks beyond the quota', () => {
    expect(balance(read(), { 'read|2027-03-27': false })).toBe(100);
    // Read on Tuesday: both days of the week so far are in the reading.
    const known = read({
      today: '2027-03-23',
      openDates: ['2027-03-23', '2027-03-22'],
      readDays: [day('2027-03-23', { marked: true, week: week(2, 2) }), day('2027-03-22', { marked: true, week: week(2, 2) })],
    });
    expect(balance(known, { 'read|2027-03-23': false })).toBe(70);
  });

  it('says nothing is estimated with nothing pending', () => {
    expect(offlineView(read(), {}, '2027-03-28', true).estimated).toBe(false);
  });
});

describe('a later day', () => {
  it('starts a new week and month from nothing and keeps streaks', () => {
    // Read on Sunday, March 28; opened on Thursday, April 1.
    const view = offlineView(read(), {}, '2027-04-01', true);
    const { progress } = view.data;
    expect(view.estimated).toBe(true);
    expect(progress!.today).toBe('2027-04-01');
    expect(progress!.openDates).toEqual(['2027-04-01', '2027-03-31']);
    // Thursday is not a Mon-Wed-Fri day; Wednesday is.
    expect(habit(view.data, 'run').days.map((d) => d.due)).toEqual([false, true]);
    expect(habit(view.data, 'run').days[0]!.week).toEqual({ done: 0, expected: 3, daysLeft: 4 });
    expect(habit(view.data, 'run').streak.count).toBe(4);
    expect(habit(view.data, 'read').days[0]!.week).toEqual({ done: 0, expected: 3, daysLeft: 4 });
  });

  it('keeps the week of the reading when the new day is still in it', () => {
    // Read on Monday the 29th, opened on Wednesday the 31st.
    const monday = [day('2027-03-29', { marked: true, week: { done: 1, expected: 3, daysLeft: 6 } }), day('2027-03-28')];
    const data = read({ today: '2027-03-29', openDates: ['2027-03-29', '2027-03-28'], runDays: monday, readDays: monday });
    const view = offlineView(data, { 'run|2027-03-31': true }, '2027-03-31', true);
    expect(habit(view.data, 'run').days[0]).toMatchObject({ date: '2027-03-31', marked: true, week: { done: 2, expected: 3 } });
    expect(view.data.progress!.points.balance).toBe(110);
  });

  it('leaves a paused habit and an archived one out of the new days', () => {
    const data = read({ pause: { startsOn: '2027-03-28', endsOn: '2027-04-10' } });
    data.actions[1]!.archived = true;
    const view = offlineView(data, {}, '2027-03-29', true);
    expect(habit(view.data, 'run').days[0]).toMatchObject({ date: '2027-03-29', available: false, due: false });
    expect(habit(view.data, 'read').days[0]!.available).toBe(false);
  });

  it('cuts the quota of a week with paused days, as the database does', () => {
    const data = read();
    habit(data, 'read').pause = { startsOn: '2027-04-01', endsOn: '2027-04-04' };
    // Monday to Wednesday are left: round(3 * 3 / 7) is 1.
    expect(habit(offlineView(data, {}, '2027-03-30', true).data, 'read').days[0]!.week.expected).toBe(1);
  });

  it('uses the frequency in force by that Sunday', () => {
    const data = read();
    data.schedules.push({ actionId: 'run', effectiveFrom: '2027-03-29', frequency: { mode: 'days', weekdays: [2] } });
    expect(habit(offlineView(data, {}, '2027-03-30', true).data, 'run').days.map((d) => d.due)).toEqual([true, false]);
  });

  it('has no days left to mark after the year', () => {
    expect(offlineView(read(), {}, '2028-01-05', true).data.progress!.openDates).toEqual([]);
  });

  it('opens the first day of a year activated beforehand', () => {
    const data = read({ today: '2026-12-31', openDates: [], runDays: [], readDays: [] });
    expect(offlineView(data, {}, '2027-01-01', true).data.progress!.openDates).toEqual(['2027-01-01']);
  });

  it('changes nothing without an active year or with a clock set back', () => {
    const closed = read();
    closed.plan!.status = 'closed';
    expect(offlineView(closed, {}, '2027-04-01', true).data).toBe(closed);
    const data = read();
    expect(offlineView(data, {}, '2027-03-20', false).data).toBe(data);
  });
});
