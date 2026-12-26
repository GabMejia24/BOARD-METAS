import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { CURRENT_YEAR } from '@/lib/edition';
import { createPlanApi, type DataClient, type PlanApi } from '@/plan/api';
import { errorMessage, NEEDS_CONNECTION, REFRESHED } from '@/plan/messages';
import type { PlanData } from '@/plan/types';

export type Result = { ok: true } | { ok: false; message: string };

type State =
  | { status: 'loading' }
  | { status: 'error' }
  /** `stale` means the last refresh failed, so what is shown may be old. */
  | { status: 'ready'; data: PlanData; stale: boolean };

type PlanContextValue = {
  state: State;
  reload: () => Promise<boolean>;
  /** Saves a change and reads the plan again. It never throws. */
  run: (change: (api: PlanApi) => Promise<unknown>) => Promise<Result>;
  /** A question to the server that changes nothing. */
  read: <T>(question: (api: PlanApi) => Promise<T>) => Promise<T>;
};

const PlanContext = createContext<PlanContextValue | null>(null);

export function usePlan() {
  const value = useContext(PlanContext);
  if (!value) throw new Error('usePlan needs a PlanProvider');
  return value;
}

/** Holds one account's plan: give it a `key` per account, so nothing carries over. */
export function PlanProvider({ client, children }: { client: DataClient; children: ReactNode }) {
  const alive = useRef(true);
  const [api] = useState(() => createPlanApi(client, () => alive.current));
  const [state, setState] = useState<State>({ status: 'loading' });
  const sequence = useRef(0);
  const latest = useRef<Promise<boolean>>(Promise.resolve(false));
  const stale = useRef(false);

  /** Resolves once the newest read has settled, whether or not it was this one. */
  const reload = useCallback(() => {
    const own = ++sequence.current;
    const read = api.load(CURRENT_YEAR).then(
      (data) => {
        if (own !== sequence.current) return latest.current;
        stale.current = false;
        setState({ status: 'ready', data, stale: false });
        return true;
      },
      () => {
        if (own !== sequence.current) return latest.current;
        stale.current = true;
        // A failed refresh keeps what was on screen; only a first load can end in the error screen.
        setState((previous) => (previous.status === 'ready' ? { ...previous, stale: true } : { status: 'error' }));
        return false;
      },
    );
    latest.current = read;
    return read;
  }, [api]);

  const retry = useCallback(() => {
    setState((previous) => (previous.status === 'error' ? { status: 'loading' } : previous));
    return reload();
  }, [reload]);

  useEffect(() => {
    alive.current = true;
    void reload();
    const refresh = () => {
      if (document.visibilityState === 'visible') void reload();
    };
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('online', refresh);
    return () => {
      alive.current = false;
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [reload]);

  const run = useCallback(
    async (change: (api: PlanApi) => Promise<unknown>): Promise<Result> => {
      // The change was decided on old data and could repeat something already saved:
      // read again, and let the person look before saving.
      if (stale.current) {
        return { ok: false, message: (await reload()) ? REFRESHED : NEEDS_CONNECTION };
      }
      try {
        await change(api);
      } catch (error) {
        await reload();
        return { ok: false, message: errorMessage(error) };
      }
      await reload();
      return { ok: true };
    },
    [api, reload],
  );

  const read = useCallback(<T,>(question: (api: PlanApi) => Promise<T>) => question(api), [api]);

  const value = useMemo(() => ({ state, reload: retry, run, read }), [state, retry, run, read]);

  return <PlanContext value={value}>{children}</PlanContext>;
}
