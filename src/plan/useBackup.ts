import { useCallback, useState } from 'react';
import { COPY_FAILED, downloadBackup } from '@/plan/backup';
import { usePlan } from '@/plan/PlanProvider';

/** The download button's state. `done` runs once a file was saved. */
export function useBackup(done?: () => void) {
  const { read } = usePlan();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const download = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      await read(downloadBackup);
      done?.();
    } catch {
      setError(COPY_FAILED);
    }
    setBusy(false);
  }, [read, done]);

  return { busy, error, download };
}
