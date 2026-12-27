import { accountKeys, deviceStore } from '@/offline/deviceStore';
import type { PlanData } from '@/plan/types';

/** Changes when the shape of `PlanData` does, so an older copy is ignored. */
const VERSION = 1;

export type CachedPlan = { data: PlanData; savedAt: number };

const LISTS = [
  'mandalas',
  'links',
  'areas',
  'actions',
  'schedules',
  'steps',
  'rewards',
  'archivedRewards',
  'redemptions',
] as const;
const PROGRESS_LISTS = ['openDates', 'habits', 'objectives', 'areas', 'mandalas'] as const;

function isPlanData(value: unknown): value is PlanData {
  const data = value as PlanData | null;
  if (typeof data?.vision !== 'string' || !LISTS.every((key) => Array.isArray(data[key]))) return false;
  if (data.plan === null) return data.progress === null;
  if (typeof data.plan?.id !== 'string' || typeof data.plan.status !== 'string') return false;
  const progress = data.progress;
  return (
    progress !== null &&
    typeof progress?.today === 'string' &&
    typeof progress.points?.balance === 'number' &&
    PROGRESS_LISTS.every((key) => Array.isArray(progress[key]))
  );
}

export function loadPlan(userId: string, year: number): CachedPlan | null {
  const stored = deviceStore.read(accountKeys.plan(userId)) as { version?: number; savedAt?: number; data?: unknown } | null;
  if (stored?.version !== VERSION || typeof stored.savedAt !== 'number' || !isPlanData(stored.data)) return null;
  if (stored.data.plan && stored.data.plan.year !== year) return null;
  return { data: stored.data, savedAt: stored.savedAt };
}

export function savePlan(userId: string, { data, savedAt }: CachedPlan) {
  deviceStore.set(accountKeys.plan(userId), JSON.stringify({ version: VERSION, savedAt, data }));
}
