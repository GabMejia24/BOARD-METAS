import { useEffect, useState } from 'react';
import { usePlan } from '@/plan/PlanProvider';
import type { PlanData, YearSummary } from '@/plan/types';

/** The figures of the year, asked again with every new reading of the plan. */
export function useYearSummary(data: PlanData) {
  const { read } = usePlan();
  const planId = data.plan!.id;
  const [answer, setAnswer] = useState<{ summary: YearSummary; of: unknown } | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let newest = true;
    setFailed(false);
    read((api) => api.loadYearSummary(planId)).then(
      (summary) => newest && setAnswer({ summary, of: data.progress }),
      () => newest && setFailed(true),
    );
    return () => {
      newest = false;
    };
  }, [read, planId, data.progress, attempt]);

  // `fresh` while it belongs to the reading of the plan that is on screen.
  const fresh = !failed && answer !== null && answer.of === data.progress;
  return { summary: answer?.summary ?? null, fresh, failed, retry: () => setAttempt((n) => n + 1) };
}
