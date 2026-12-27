import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { CURRENT_YEAR } from '@/lib/edition';
import { createPlanApi, type DataClient, type PlanApi } from '@/plan/api';
import { createDraftStore, type DraftStore } from '@/plan/drafts';
import { deviceTimeZone, todayIn } from '@/plan/dates';
import {
  errorMessage,
  isConnectionError,
  NEEDS_CONNECTION,
  NOT_SAVED_ON_DEVICE,
  REFRESHED,
  refusalMessage,
} from '@/plan/messages';
import type { PlanData } from '@/plan/types';
import { loadPlan, savePlan } from '@/offline/planCache';
import { createMarkQueue, type MarkOp } from '@/offline/queue';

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
  /**
   * `savedAt` is when what is shown was read. `stale` means the last refresh failed, so it may
   * be old; `offline`, that it failed for want of a connection.
   */
  | { status: 'ready'; data: PlanData; savedAt: number; stale: boolean; offline: boolean };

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
  /** The marks this device still holds: to send, sent and not read back, or refused. */
  ops: readonly MarkOp[];
  /** True for a moment after the last mark waiting was saved. */
  justSaved: boolean;
  /** Tries to send what is waiting. It never throws. */
  sendMarks: () => Promise<void>;
  /** Reads the device again: true if any mark there is still to send or was refused. */
  marksLeft: () => boolean;
  /** "Entendido" on a refused mark. */
  acknowledge: (op: string) => void;
  markError: string;
  dismissMarkError: () => void;
  /** Said once to screen readers. */
  announcement: string;
  announce: (text: string) => void;
  /** What was typed and not saved yet. It lasts as long as this account stays in. */
  drafts: DraftStore;
};

export const markKey = (actionId: string, date: string) => `${actionId}|${date}`;

/** How long "Guardado" stays. */
const SAVED_MS = 2500;
const RETRY_MS = 30_000;

const PlanContext = createContext<PlanContextValue | null>(null);

export function usePlan() {
  const value = useContext(PlanContext);
  if (!value) throw new Error('usePlan needs a PlanProvider');
  return value;
}

type Props = {
  client: DataClient;
  userId: string;
  /** Whether requests would go out as this account right now. */
  signedIn: () => Promise<boolean>;
  children: ReactNode;
};

/** Holds one account's plan: give it a `key` per account, so nothing carries over. */
export function PlanProvider({ client, userId, signedIn, children }: Props) {
  const alive = useRef(true);
  const [api] = useState(() => createPlanApi(client, () => alive.current));
  const [queue] = useState(() => createMarkQueue(userId));
  // The last reading kept on this device is shown at once and refreshed behind.
  const [cached] = useState(() => loadPlan(userId, CURRENT_YEAR));
  const [state, setState] = useState<State>(
    cached ? { status: 'ready', ...cached, stale: false, offline: false } : { status: 'loading' },
  );
  const sequence = useRef(0);
  const latest = useRef<Promise<boolean>>(Promise.resolve(false));
  // Until it is read again, a copy from the device counts as old data.
  const stale = useRef(cached !== null);
  const offline = useRef(false);
  const shownData = useRef<PlanData | null>(null);
  shownData.current = state.status === 'ready' ? state.data : null;
  const [ops, setOps] = useState<readonly MarkOp[]>(queue.list);
  const [justSaved, setJustSaved] = useState(false);
  const [drafts] = useState(createDraftStore);
  const [markError, setMarkError] = useState('');
  const [announcement, setAnnouncement] = useState('');
  /** The day, in the plan's zone, on which what is shown was asked for. */
  const readOn = useRef<{ zone: string; day: string } | null>(null);
  if (cached && !readOn.current) {
    const zone = cached.data.plan?.timezone ?? deviceTimeZone();
    readOn.current = { zone, day: todayIn(zone, new Date(cached.savedAt)) };
  }

  const shownOps = useRef(ops);
  /** Sent and forgotten by another tab, and shown here until this one has read the plan again. */
  const held = useRef(new Map<string, MarkOp>());
  const reread = useRef(() => {});

  const refreshOps = useCallback(() => {
    const list = queue.list();
    const sameDay = (a: MarkOp, b: MarkOp) => a.actionId === b.actionId && a.date === b.date;
    // Gone from the device with nothing in its place: what was read here is from before it.
    const gone = shownOps.current.filter(
      (op) =>
        op.status !== 'rejected' &&
        !held.current.has(op.op) &&
        !list.some((other) => other.op === op.op || (other.status !== 'rejected' && sameDay(other, op))),
    );
    for (const op of gone) held.current.set(op.op, { ...op, status: 'done' });
    shownOps.current = [...held.current.values(), ...list].sort((a, b) => a.at - b.at);
    setOps(shownOps.current);
    if (gone.length > 0) reread.current();
  }, [queue]);

  /** Removes what this tab is done with, which is not the same as another one taking it. */
  const forget = useCallback(
    (ids: readonly string[]) => {
      queue.remove(ids);
      for (const id of ids) held.current.delete(id);
      shownOps.current = shownOps.current.filter((op) => !ids.includes(op.op));
      refreshOps();
    },
    [queue, refreshOps],
  );

  /** Kept for opening without a connection, while this account is still the open one. */
  const keep = useCallback(
    (data: PlanData, savedAt: number) => {
      const own = sequence.current;
      void signedIn().then((ok) => {
        if (ok && alive.current && own === sequence.current) savePlan(userId, { data, savedAt });
      });
    },
    [signedIn, userId],
  );

  /** Resolves once the newest read has settled, whether or not it was this one. */
  const reload = useCallback(() => {
    const own = ++sequence.current;
    // A read that crosses midnight may answer with the day before.
    const asked = new Date();
    // Marks accepted before this read began are part of what it answers.
    const settled = [...queue.list().flatMap((op) => (op.status === 'done' ? [op.op] : [])), ...held.current.keys()];
    const read = signedIn()
      .then((ok) => {
        // Without a usable session the request would go out as nobody.
        if (!ok) throw { code: '', message: 'Failed to fetch' };
        return api.load(CURRENT_YEAR);
      })
      .then(
        (data) => {
          if (own !== sequence.current) return latest.current;
          stale.current = false;
          offline.current = false;
          const zone = data.plan?.timezone ?? deviceTimeZone();
          readOn.current = { zone, day: todayIn(zone, asked) };
          const savedAt = asked.getTime();
          setState({ status: 'ready', data, savedAt, stale: false, offline: false });
          forget(settled);
          keep(data, savedAt);
          return true;
        },
        (error: unknown) => {
          if (own !== sequence.current) return latest.current;
          stale.current = true;
          offline.current = isConnectionError(error);
          // A failed refresh keeps what was on screen; only a first load can end in the error screen.
          setState((previous) =>
            previous.status === 'ready' ? { ...previous, stale: true, offline: offline.current } : { status: 'error' },
          );
          return false;
        },
      );
    latest.current = read;
    return read;
  }, [api, queue, signedIn, forget, keep]);

  const retry = useCallback(() => {
    setState((previous) => (previous.status === 'error' ? { status: 'loading' } : previous));
    return reload();
  }, [reload]);

  const sendMarks = useCallback(async () => {
    if (queue.pending().length === 0 || !navigator.onLine) return;
    await queue.drain({
      ready: async () => alive.current && (await signedIn()),
      send: (op) => api.syncMark(op, Math.max(0, (Date.now() - op.at) / 1000)),
      changed: (result, op) => {
        if (!alive.current) return;
        // The server's value wins: nothing of this tap is left to show.
        if (result === 'superseded') forget([op.op]);
        else refreshOps();
        const refused = queue.rejected();
        if (result === 'rejected' && refused.some((other) => other.op === op.op)) {
          setMarkError(refusalMessage(refused.find((other) => other.op === op.op)!.reason));
        }
        if (queue.pending().length > 0) return;
        if (result !== 'rejected') setJustSaved(true);
        // Points and streaks come from the server.
        void reload();
      },
    });
    if (alive.current) refreshOps();
  }, [api, queue, signedIn, refreshOps, forget, reload]);

  useEffect(() => {
    alive.current = true;
    reread.current = () => void reload();
    void reload();
    void sendMarks();
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      void sendMarks();
      void reload();
    };
    // Another tab added, sent or cleared marks.
    const changedElsewhere = () => refreshOps();
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('online', refresh);
    window.addEventListener('storage', changedElsewhere);
    const timer = window.setInterval(() => {
      const shown = readOn.current;
      if (shown && todayIn(shown.zone) !== shown.day) return refresh();
      if (queue.pending().length > 0) void sendMarks();
      // The network can answer again without the device ever saying it was gone.
      if (offline.current && navigator.onLine) void reload();
    }, RETRY_MS);
    return () => {
      window.clearInterval(timer);
      alive.current = false;
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('online', refresh);
      window.removeEventListener('storage', changedElsewhere);
    };
  }, [reload, sendMarks, refreshOps, queue]);

  useEffect(() => {
    if (!justSaved) return;
    const timer = window.setTimeout(() => setJustSaved(false), SAVED_MS);
    return () => window.clearTimeout(timer);
  }, [justSaved]);

  const run = useCallback(
    async <T,>(change: (api: PlanApi) => Promise<T>, { confirmed, evenIfStale }: RunOptions<T> = {}): Promise<Result> => {
      // Everything but marking needs a connection: said at once, with what was typed left in place.
      if (!navigator.onLine) return { ok: false, message: NEEDS_CONNECTION };
      // Marks tapped before this change reach the server before it.
      await sendMarks();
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
      if (!(await reload()) && confirmed && shownData.current) {
        const data = confirmed(shownData.current, value);
        setState((previous) => (previous.status === 'ready' ? { ...previous, data } : previous));
        keep(data, Date.now());
      }
      return { ok: true };
    },
    [api, reload, sendMarks, keep],
  );

  const read = useCallback(<T,>(question: (api: PlanApi) => Promise<T>) => question(api), [api]);

  const mark = useCallback(
    (actionId: string, date: string, marked: boolean) => {
      const title = shownData.current?.actions.find((a) => a.id === actionId)?.title ?? '';
      const { persisted } = queue.add({ actionId, date, marked, title });
      setMarkError(persisted ? '' : NOT_SAVED_ON_DEVICE);
      setJustSaved(false);
      refreshOps();
      void sendMarks();
    },
    [queue, refreshOps, sendMarks],
  );

  const marksLeft = useCallback(() => {
    refreshOps();
    return queue.pending().length > 0 || queue.rejected().length > 0;
  }, [queue, refreshOps]);

  const acknowledge = useCallback(
    (op: string) => {
      forget([op]);
      setMarkError('');
    },
    [forget],
  );

  // The latest tap of each habit and day that was not refused.
  const marks = useMemo(() => {
    const latestTaps: Record<string, boolean> = {};
    for (const op of ops) if (op.status !== 'rejected') latestTaps[markKey(op.actionId, op.date)] = op.marked;
    return latestTaps;
  }, [ops]);

  const dismissMarkError = useCallback(() => setMarkError(''), []);

  const value = useMemo(
    () => ({
      state,
      reload: retry,
      run,
      read,
      mark,
      marks,
      ops,
      justSaved,
      sendMarks,
      marksLeft,
      acknowledge,
      markError,
      dismissMarkError,
      announcement,
      announce: setAnnouncement,
      drafts,
    }),
    [state, retry, run, read, mark, marks, ops, justSaved, sendMarks, marksLeft, acknowledge, markError, dismissMarkError, announcement, drafts],
  );

  return <PlanContext value={value}>{children}</PlanContext>;
}
