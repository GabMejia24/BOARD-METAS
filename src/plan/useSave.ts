import { useEffect, useRef, useState } from 'react';
import type { PlanApi } from '@/plan/api';
import { type RunOptions, usePlan } from '@/plan/PlanProvider';

/** One save at a time, with its message. `done` runs only while the form is still on screen. */
export function useSave() {
  const { run } = usePlan();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // A state update is too late to stop a second tap in the same frame.
  const locked = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function save<T>(change: (api: PlanApi) => Promise<T>, done?: () => void, options?: RunOptions<T>) {
    if (locked.current) return false;
    locked.current = true;
    setBusy(true);
    setError('');
    const result = await run(change, options);
    locked.current = false;
    if (!mounted.current) return result.ok;
    setBusy(false);
    if (result.ok) done?.();
    else setError(result.message);
    return result.ok;
  }

  return { busy, error, setError, save };
}
