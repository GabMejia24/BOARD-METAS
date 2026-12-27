import { useSyncExternalStore } from 'react';
import { usePlan } from '@/plan/PlanProvider';

/**
 * Text being written over something saved. It survives leaving the screen and a failed save,
 * and only what really changed is offered to be sent.
 */
export function useDrafts() {
  const { drafts } = usePlan();
  useSyncExternalStore(drafts.subscribe, drafts.version);
  return drafts;
}
