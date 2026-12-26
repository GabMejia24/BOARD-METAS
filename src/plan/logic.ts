import { daysBetween, formatDay, formatWeekday } from '@/plan/dates';
import type { Action, Area, Frequency, ObjectiveSize, PlanData, Schedule, Step } from '@/plan/types';

/** The 3 x 3 grid read left to right, top to bottom: areas and actions go round the centre. */
export const GRID = [1, 2, 3, 8, 0, 4, 7, 6, 5] as const;
export const SQUARES = [1, 2, 3, 4, 5, 6, 7, 8] as const;

export const SQUARE_NAMES: Record<number, string> = {
  1: 'Arriba a la izquierda',
  2: 'Arriba',
  3: 'Arriba a la derecha',
  4: 'Derecha',
  5: 'Abajo a la derecha',
  6: 'Abajo',
  7: 'Abajo a la izquierda',
  8: 'Izquierda',
};

export const WEEKDAYS = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];

export const SIZES: { value: ObjectiveSize; label: string }[] = [
  { value: 'small', label: 'Pequeño' },
  { value: 'medium', label: 'Mediano' },
  { value: 'large', label: 'Grande' },
];

export const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export function frequencyWords(frequency: Frequency) {
  if (frequency.mode === 'times') return `${plural(frequency.times, 'vez', 'veces')} por semana`;
  if (frequency.weekdays.length === 7) return 'Todos los días';
  const names = [...frequency.weekdays].sort((a, b) => a - b).map((day) => WEEKDAYS[day - 1]!);
  return capitalize(new Intl.ListFormat('es').format(names));
}

export const sameFrequency = (a: Frequency, b: Frequency) =>
  a.mode === 'days'
    ? b.mode === 'days' && a.weekdays.length === b.weekdays.length && a.weekdays.every((d) => b.weekdays.includes(d))
    : b.mode === 'times' && a.times === b.times;

/** What applies today, and the change still to come. A habit not started yet shows its first frequency. */
export function frequencyState(schedules: Schedule[], actionId: string, today: string) {
  const own = schedules
    .filter((s) => s.actionId === actionId)
    .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  let index = 0;
  own.forEach((schedule, i) => {
    if (schedule.effectiveFrom <= today) index = i;
  });
  return { current: own[index], pending: own[index + 1] };
}

export const pendingWords = (schedule: Schedule) =>
  `Desde el ${formatWeekday(schedule.effectiveFrom)} ${formatDay(schedule.effectiveFrom)}: ${frequencyWords(schedule.frequency).toLowerCase()}`;

export const term = (action: Action) =>
  action.dueOn && daysBetween(action.startsOn, action.dueOn) <= 90 ? 'Corto plazo' : 'Largo plazo';

export const stepsOf = (steps: Step[], actionId: string) =>
  steps.filter((s) => s.actionId === actionId).sort((a, b) => a.position - b.position);

/** How much of the square is inked: only objectives have progress so far. */
export function inkLevel(action: Action, steps: Step[]) {
  if (action.kind !== 'objective') return 0;
  if (action.completedOn) return 1;
  const own = stepsOf(steps, action.id);
  // A full square means completed, and ticking the last step does not complete it.
  return own.length ? Math.min(0.9, own.filter((s) => s.done).length / own.length) : 0;
}

/** The actions that come back when an archived area is recovered. */
export const archivedWith = (data: PlanData, area: Area) =>
  data.actions.filter((a) => a.areaId === area.id && a.archived && a.archivedAt === area.archivedAt);

export const activeAreas = (data: PlanData) =>
  data.areas.filter((a) => !a.archived).sort((a, b) => a.position - b.position);
export const activeActions = (data: PlanData) => data.actions.filter((a) => !a.archived);
export const actionsIn = (data: PlanData, area: Area) => activeActions(data).filter((a) => a.areaId === area.id);
export const areaAt = (data: PlanData, position: number) => activeAreas(data).find((a) => a.position === position);
export const actionAt = (data: PlanData, area: Area, position: number) =>
  actionsIn(data, area).find((a) => a.position === position);

export const freeSquares = (data: PlanData, area: Area) => SQUARES.filter((s) => !actionAt(data, area, s));
export const freeAreaPositions = (data: PlanData) => SQUARES.filter((s) => !areaAt(data, s));

export const hasHistory = (data: PlanData, action: Action) =>
  action.completedOn !== null ||
  data.loggedActionIds.includes(action.id) ||
  data.steps.some((s) => s.actionId === action.id && s.done);

export const GUIDE_STEPS = ['Visión', 'Meta central', 'Áreas', 'Acciones', 'Premio', 'Activar'];

export function firstIncompleteStep(data: PlanData) {
  if (!data.plan?.centralGoal.trim()) return data.vision || data.plan ? 2 : 1;
  if (activeAreas(data).length === 0) return 3;
  if (activeActions(data).length === 0) return 4;
  return data.rewards.length === 0 ? 5 : 6;
}
