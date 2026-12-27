import { CURRENT_YEAR } from '@/lib/edition';
import type { PlanApi } from '@/plan/api';
import type { Rated } from '@/plan/conflicts';
import type { AreaExample, HabitExample, ObjectiveExample } from '@/plan/examples';

/** One of the ready-made actions the guide offers. */
export type Example = (HabitExample & { kind: 'habit' }) | (ObjectiveExample & { kind: 'objective' });

export const EXAMPLE_DUE_ON = `${CURRENT_YEAR}-12-31`;

export const examplesOf = (area: AreaExample): Example[] => [
  ...area.habits.map((e) => ({ ...e, kind: 'habit' as const })),
  ...area.objectives.map((e) => ({ ...e, kind: 'objective' as const })),
];

export const exampleDraft = (example: Example): Rated => ({
  id: 'new',
  kind: example.kind,
  title: example.title,
  frequency: example.kind === 'habit' ? example.frequency : null,
  minutes: null,
});

export function createExample(api: PlanApi, areaId: string, position: number, example: Example) {
  const action = { areaId, position, title: example.title, icon: example.icon };
  return example.kind === 'habit'
    ? api.createHabit(action, example.frequency)
    : api.createObjective(action, EXAMPLE_DUE_ON, example.size, []);
}
