import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { CURRENT_YEAR } from '@/lib/edition';
import { createPlanApi, type DataClient, type PlanApi } from '@/plan/api';
import { createDraftStore, type DraftStore } from '@/plan/drafts';
import { deviceTimeZone, todayIn } from '@/plan/dates';
import { errorMessage, NEEDS_CONNECTION, REFRESHED } from '@/plan/messages';
import type { PlanData } from '@/plan/types';

/** `code` is set when the server itself refused: 'P0001' is one of the app's own rules. */
export type Result = { ok: true } | { ok: false; message: string; code?: string };

export type RunOptions<T> = {
  /** Applies an accepted change to what is shown when reading the plan again fails. */
  confirmed?: (data: PlanData, value: T) => PlanData;
  /** For a change the server can safely receive twice: it is sent even over old data. */
  evenIfStale?: boolean;
};

type State =
  | { status: 'loading' }
  | { status: 'error' }
  /** `stale` means the last refresh failed, so what is shown may be old. */
  | { status: 'ready'; data: PlanData; stale: boolean };

type PlanContextValue = {
  state: State;
  reload: () => Promise<boolean>;
  /** Saves a change and reads the plan again. It never throws. */
  run: <T>(change: (api: PlanApi) => Promise<T>, options?: RunOptions<T>) => Promise<Result>;
  /** A question to the server that changes nothing. */
  read: <T>(question: (api: PlanApi) => Promise<T>) => Promise<T>;
  /** Marks and unmarks at once on screen, and sends them behind, one after another. */
  mark: (actionId: string, date: string, marked: boolean) => void;
  /** What was tapped and the server has not been read back yet, by `markKey`. */
  marks: Readonly<Record<string, boolean>>;
  markError: string;
  dismissMarkError: () => void;
  /** Said once to screen readers. */
  announcement: string;
  announce: (text: string) => void;
  /** What was typed and not saved yet. It lasts as long as this account stays in. */
  drafts: DraftStore;
};

export const markKey = (actionId: string, date: string) => `${actionId}|${date}`;

const without = (marks: Record<string, boolean>, key: string) => {
  const rest = { ...marks };
  delete rest[key];
  return rest;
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
  const [marks, setMarks] = useState<Record<string, boolean>>({});
  const [drafts] = useState(createDraftStore);
  const [markError, setMarkError] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const queue = useRef<Promise<void>>(Promise.resolve());
  const unsent = useRef(0);
  const newest = useRef(new Map<string, number>());
  const taps = useRef(0);
  /** What the server last accepted and has not been read back, by `markKey`. */
  const saved = useRef(new Map<string, boolean>());
  /** The day, in the plan's zone, on which what is shown was asked for. */
  const readOn = useRef<{ zone: string; day: string } | null>(null);

  /** Resolves once the newest read has settled, whether or not it was this one. */
  const reload = useCallback(() => {
    const own = ++sequence.current;
    // A read that crosses midnight may answer with the day before.
    const asked = new Date();
    const read = api.load(CURRENT_YEAR).then(
      (data) => {
        if (own !== sequence.current) return latest.current;
        stale.current = false;
        const zone = data.plan?.timezone ?? deviceTimeZone();
        readOn.current = { zone, day: todayIn(zone, asked) };
        setState({ status: 'ready', data, stale: false });
        // With nothing left to send, what was just read already includes every tap.
        if (unsent.current === 0) {
          saved.current.clear();
          setMarks({});
        }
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
    const midnight = window.setInterval(() => {
      const shown = readOn.current;
      if (shown && todayIn(shown.zone) !== shown.day) refresh();
    }, 30_000);
    return () => {
      window.clearInterval(midnight);
      alive.current = false;
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [reload]);

  const run = useCallback(
    async <T,>(change: (api: PlanApi) => Promise<T>, { confirmed, evenIfStale }: RunOptions<T> = {}): Promise<Result> => {
      // Marks tapped before this change reach the server before it.
      await queue.current;
      // The change was decided on old data and could repeat something already saved:
      // read again, and let the person look before saving.
      if (stale.current && !evenIfStale) {
        return { ok: false, message: (await reload()) ? REFRESHED : NEEDS_CONNECTION };
      }
      let value: T;
      try {
        value = await change(api);
      } catch (error) {
        await reload();
        return { ok: false, message: errorMessage(error), code: (error as { code?: string } | null)?.code };
      }
      if (!(await reload()) && confirmed) {
        setState((previous) =>
          previous.status === 'ready' ? { ...previous, data: confirmed(previous.data, value) } : previous,
        );
      }
      return { ok: true };
    },
    [api, reload],
  );

  const read = useCallback(<T,>(question: (api: PlanApi) => Promise<T>) => question(api), [api]);

  const mark = useCallback(
    (actionId: string, date: string, marked: boolean) => {
      const key = markKey(actionId, date);
      const tap = ++taps.current;
      newest.current.set(key, tap);
      unsent.current += 1;
      setMarkError('');
      setMarks((previous) => ({ ...previous, [key]: marked }));
      queue.current = queue.current.then(async () => {
        try {
          await (marked ? api.markHabit(actionId, date) : api.unmarkHabit(actionId, date));
          saved.current.set(key, marked);
        } catch (error) {
          // A later tap on the same day decides; only the last one can be undone.
          if (newest.current.get(key) === tap) {
            // The screen may be older than the last thing the server accepted.
            const accepted = saved.current.get(key);
            setMarks((previous) => (accepted === undefined ? without(previous, key) : { ...previous, [key]: accepted }));
            setMarkError(errorMessage(error));
          }
        }
        unsent.current -= 1;
        // Points and streaks come from the server.
        if (unsent.current === 0) void reload();
      });
    },
    [api, reload],
  );

  const dismissMarkError = useCallback(() => setMarkError(''), []);

  const value = useMemo(
    () => ({
      state,
      reload: retry,
      run,
      read,
      mark,
      marks,
      markError,
      dismissMarkError,
      announcement,
      announce: setAnnouncement,
      drafts,
    }),
    [state, retry, run, read, mark, marks, markError, dismissMarkError, announcement, drafts],
  );

  return <PlanContext value={value}>{children}</PlanContext>;
}
