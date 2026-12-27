import { addDays, daysBetween, formatDay, formatWeekday } from '@/plan/dates';
import type { Action, Area, Frequency, Mandala, ObjectiveSize, PlanData, Schedule, Step, Streak } from '@/plan/types';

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

/** Shown before confirming; the server is who awards them. */
export const OBJECTIVE_POINTS: Record<ObjectiveSize, number> = { small: 50, medium: 150, large: 400 };

const numberFormat = new Intl.NumberFormat('es', { useGrouping: 'always' });
export const formatNumber = (value: number) => numberFormat.format(value);

/** Only a full ratio reads as 100 %. */
export const percent = (ratio: number) => `${ratio < 1 ? Math.min(99, Math.round(ratio * 100)) : Math.round(ratio * 100)} %`;

/** The length of a bar: visibly short of full until the ratio is. */
export const barRatio = (ratio: number) => (ratio < 1 ? Math.min(0.95, ratio) : 1);

/** The first day a pause could start: today, or tomorrow once today is marked. */
export function firstPauseDay(data: PlanData, actionId: string) {
  const today = data.progress!.today;
  const marked = habitProgress(data, actionId)?.days.some((day) => day.date === today && day.marked) ?? false;
  const first = marked ? addDays(today, 1) : today;
  const startsOn = data.plan!.startsOn ?? `${today.slice(0, 4)}-01-01`;
  return { day: first > startsOn ? first : startsOn, afterMark: marked };
}

export const streakWords = ({ count, unit }: Streak) =>
  unit === 'days' ? plural(count, 'día seguido', 'días seguidos') : plural(count, 'semana seguida', 'semanas seguidas');

export const habitProgress = (data: PlanData, actionId: string) =>
  data.progress?.habits.find((h) => h.actionId === actionId);
export const objectiveProgress = (data: PlanData, actionId: string) =>
  data.progress?.objectives.find((o) => o.actionId === actionId);

/** How much of the square is inked, and whether it shows the seal. */
export function inkLevel(data: PlanData, action: Action) {
  if (action.kind === 'habit') {
    const habit = habitProgress(data, action.id);
    return { level: habit?.progress ?? 0, sealed: habit?.sealed ?? false };
  }
  const sealed = action.completedOn !== null;
  return { level: sealed ? 1 : (objectiveProgress(data, action.id)?.progress ?? 0), sealed };
}

/** The actions that come back when an archived area is recovered. */
export const archivedWith = (data: PlanData, area: Area) =>
  data.actions.filter((a) => a.areaId === area.id && a.archived && a.archivedAt === area.archivedAt);

export const MAX_MANDALAS = 4;

export const activeMandalas = (data: PlanData) =>
  data.mandalas.filter((m) => !m.archived).sort((a, b) => a.position - b.position);
export const activeAreas = (data: PlanData, mandalaId: string) =>
  data.areas.filter((a) => !a.archived && a.mandalaId === mandalaId).sort((a, b) => a.position - b.position);
export const activeActions = (data: PlanData) => data.actions.filter((a) => !a.archived);
export const actionsIn = (data: PlanData, area: Area) => activeActions(data).filter((a) => a.areaId === area.id);
export const areaAt = (data: PlanData, mandalaId: string, position: number) =>
  activeAreas(data, mandalaId).find((a) => a.position === position);
export const actionsOfMandala = (data: PlanData, mandalaId: string) =>
  activeAreas(data, mandalaId).flatMap((area) => actionsIn(data, area));
/** The mandala an action sits in, through its area. */
export const mandalaOf = (data: PlanData, action: Action) => {
  const area = data.areas.find((a) => a.id === action.areaId);
  return data.mandalas.find((m) => m.id === area?.mandalaId);
};
export const actionAt = (data: PlanData, area: Area, position: number) =>
  actionsIn(data, area).find((a) => a.position === position);

export const freeSquares = (data: PlanData, area: Area) => SQUARES.filter((s) => !actionAt(data, area, s));
export const freeAreaPositions = (data: PlanData, mandalaId: string) =>
  SQUARES.filter((s) => !areaAt(data, mandalaId, s));

/** Archiving a mandala stamps what goes with it, and recovering it brings exactly that back. */
export const areasArchivedWith = (data: PlanData, mandala: Mandala) =>
  data.areas.filter((a) => a.mandalaId === mandala.id && a.archived && a.archivedAt === mandala.archivedAt);
export const actionsArchivedWith = (data: PlanData, mandala: Mandala) =>
  data.actions.filter((a) => a.archived && a.archivedAt === mandala.archivedAt && mandalaOf(data, a)?.id === mandala.id);

export const hasHistory = (data: PlanData, action: Action) =>
  action.completedOn !== null ||
  (habitProgress(data, action.id) ?? objectiveProgress(data, action.id))?.hasHistory === true ||
  data.steps.some((s) => s.actionId === action.id && s.done);

export const GUIDE_STEPS = ['Visión', 'Meta central', 'Áreas', 'Acciones', 'Premio', 'Activar'];

export function firstIncompleteStep(data: PlanData) {
  if (!data.plan?.centralGoal.trim()) return data.vision || data.plan ? 2 : 1;
  // The guide works on the first mandala.
  const first = activeMandalas(data)[0];
  if (!first || activeAreas(data, first.id).length === 0) return 3;
  if (actionsOfMandala(data, first.id).length === 0) return 4;
  return data.rewards.length === 0 ? 5 : 6;
}
