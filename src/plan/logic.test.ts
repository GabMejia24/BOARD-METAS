import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatDay, formatWeekday, todayIn } from '@/plan/dates';
import { frequencyState, frequencyWords, firstIncompleteStep, pendingWords, term } from '@/plan/logic';
import { errorMessage, NEEDS_CONNECTION } from '@/plan/messages';
import type { Action, PlanData, Schedule } from '@/plan/types';
import { iconName } from '@/ui/iconName';

afterEach(() => vi.unstubAllEnvs());

describe('dates', () => {
  it('takes today from the zone of the plan', () => {
    const now = new Date('2027-03-10T02:00:00Z');
    expect(todayIn('America/Santo_Domingo', now)).toBe('2027-03-09');
    expect(todayIn('Europe/Madrid', now)).toBe('2027-03-10');
  });

  it('does not shift a plain date, even west of Greenwich', () => {
    vi.stubEnv('TZ', 'America/Santo_Domingo');
    expect(formatDay('2027-03-08')).toBe('8 de marzo');
    expect(formatWeekday('2027-03-08')).toBe('lunes');
  });

  it('survives a zone the device does not know', () => {
    expect(todayIn('Nowhere/Nothing')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('frequency in words', () => {
  it.each([
    [{ mode: 'days', weekdays: [5, 1, 3] }, 'Lunes, miércoles y viernes'],
    [{ mode: 'days', weekdays: [1, 2, 3, 4, 5, 6, 7] }, 'Todos los días'],
    [{ mode: 'times', times: 1 }, '1 vez por semana'],
    [{ mode: 'times', times: 3 }, '3 veces por semana'],
  ] as const)('reads %o', (frequency, words) => {
    expect(frequencyWords(frequency as Schedule['frequency'])).toBe(words);
  });

  const schedules: Schedule[] = [
    { actionId: 'a', effectiveFrom: '2027-01-01', frequency: { mode: 'times', times: 2 } },
    { actionId: 'a', effectiveFrom: '2027-03-08', frequency: { mode: 'times', times: 4 } },
  ];

  it('tells apart what applies now and what is coming', () => {
    const { current, pending } = frequencyState(schedules, 'a', '2027-03-04');
    expect(current?.frequency).toEqual({ mode: 'times', times: 2 });
    expect(pendingWords(pending!)).toBe('Desde el lunes 8 de marzo: 4 veces por semana');
    expect(frequencyState(schedules, 'a', '2027-03-08').pending).toBeUndefined();
  });

  it('shows the first one of a habit that has not started', () => {
    const { current } = frequencyState(schedules.slice(0, 1), 'a', '2026-12-26');
    expect(current?.effectiveFrom).toBe('2027-01-01');
  });
});

it('calls an objective short term up to 90 days', () => {
  const action = { startsOn: '2027-01-01', dueOn: '2027-04-01' } as Action;
  expect(term(action)).toBe('Corto plazo');
  expect(term({ ...action, dueOn: '2027-04-02' })).toBe('Largo plazo');
});

it('opens the guide at the first thing missing', () => {
  const empty = { vision: '', plan: null, areas: [], actions: [], rewards: [] } as unknown as PlanData;
  expect(firstIncompleteStep(empty)).toBe(1);
  expect(firstIncompleteStep({ ...empty, vision: 'x' })).toBe(2);
});

describe('messages', () => {
  it.each(['square_taken', 'due_on_outside_plan_year', 'due_on_before_starts_on', 'starts_on_too_early'])(
    'explains %s',
    (message) => expect(errorMessage({ code: 'P0001', message })).not.toMatch(/Inténtalo de nuevo en un momento/),
  );

  it('explains a taken place and a missing connection', () => {
    expect(errorMessage({ code: '23P01', message: 'conflicting key value' })).toBe(
      'Ese lugar ya está ocupado. Elige otro.',
    );
    expect(errorMessage({ code: '', message: 'TypeError: Failed to fetch' })).toBe(NEEDS_CONNECTION);
    expect(errorMessage({ code: 'x', message: 'constructor' })).toMatch(/No se pudo guardar/);
  });
});

it('draws a default icon for an unknown name', () => {
  expect(iconName('casa')).toBe('casa');
  expect(iconName('<script>')).toBe('estrella');
});
