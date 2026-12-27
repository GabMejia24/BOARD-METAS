import { accountKeys, deviceStore } from '@/offline/deviceStore';

/**
 * Marks tapped and not yet read back from the server. One entry per operation, so two tabs
 * never rewrite each other's list.
 */
export type MarkOp = {
  /** Identifies the operation: sending it again never applies it twice. */
  op: string;
  actionId: string;
  date: string;
  marked: boolean;
  /** When it was tapped, by this device's clock. */
  at: number;
  /** The last operation of this device on the same habit and day that the server confirmed; set on sending. */
  after: string | null;
  /** It left for the server, which may have applied it: it is only ever sent again as it is. */
  tried?: boolean;
  /** The habit's name when tapped, to tell it without the plan. */
  title: string;
  /** `done` was accepted but the plan has not been read since. */
  status: 'pending' | 'done' | 'rejected';
  /** The server's own word for a refusal. */
  reason?: string;
};

export type Tap = Pick<MarkOp, 'actionId' | 'date' | 'marked' | 'title'>;

export type Sending = {
  send: (op: MarkOp) => Promise<string>;
  /** Whether this account is still the one signed in, with a usable session. */
  ready: () => Promise<boolean>;
  /** Called after each operation that left the queue or changed state. */
  changed?: (result: 'applied' | 'superseded' | 'rejected', op: MarkOp) => void;
};

/** A request with no answer must not hold the queue for ever; the same operation is sent again. */
const SEND_TIMEOUT_MS = 30_000;
/** The server refuses anything older than 14 days, so nothing older is worth keeping. */
const KEEP_MS = 15 * 86_400_000;

let lastAt = 0;

function inTime<T>(request: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    request,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject({ code: '', message: 'network timeout' }), SEND_TIMEOUT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
}

export function createMarkQueue(userId: string) {
  const prefix = accountKeys.marks(userId);
  const confirmedPrefix = accountKeys.confirmed(userId);
  const confirmedKey = (op: Pick<MarkOp, 'actionId' | 'date'>) => `${confirmedPrefix}${op.actionId}|${op.date}`;
  const opKey = (op: string) => prefix + op;
  const stored = (key: string) => deviceStore.read(key) as MarkOp | null;
  const write = (op: MarkOp) => deviceStore.set(opKey(op.op), JSON.stringify(op));

  /** Oldest first, which is the order they are sent in. */
  function list(): MarkOp[] {
    return deviceStore
      .keys(prefix)
      .map(stored)
      .filter((op): op is MarkOp => typeof op?.op === 'string' && typeof op.at === 'number')
      .sort((a, b) => a.at - b.at || a.op.localeCompare(b.op));
  }
  const pending = () => list().filter((op) => op.status === 'pending');

  function prune() {
    const old = Date.now() - KEEP_MS;
    for (const op of list()) if (op.status === 'done' && op.at < old) deviceStore.remove(opKey(op.op));
    for (const key of deviceStore.keys(confirmedPrefix)) {
      const at = (deviceStore.read(key) as { at?: number } | null)?.at ?? 0;
      if (at < old) deviceStore.remove(key);
    }
  }

  const sameDay = (a: MarkOp | Tap, b: MarkOp | Tap) => a.actionId === b.actionId && a.date === b.date;

  async function drainNow({ send, ready, changed }: Sending): Promise<void> {
    while (pending().length > 0) {
      if (!(await ready())) return;
      // Read again: a later tap may have replaced it meanwhile. Oldest first, one at a time,
      // so none leaves before the one before it on the same habit and day is confirmed.
      const next = pending()[0];
      if (!next) return;
      const confirmed = (deviceStore.read(confirmedKey(next)) as { op?: string } | null)?.op ?? null;
      const op: MarkOp = { ...next, after: confirmed, tried: true };
      // Written before it leaves: from here on a later tap cannot take its place.
      write(op);
      try {
        const result = (await inTime(send(op))) === 'superseded' ? 'superseded' : 'applied';
        // Gone only by signing out, and then nothing may be written back.
        if (deviceStore.get(opKey(op.op)) === null) return;
        if (result === 'applied') {
          deviceStore.set(confirmedKey(op), JSON.stringify({ op: op.op, at: op.at }));
          write({ ...op, status: 'done' });
        } else deviceStore.remove(opKey(op.op));
        changed?.(result, op);
      } catch (error) {
        const { code, message } = (error ?? {}) as { code?: string; message?: string };
        // Only the app's own rules refuse a mark. Anything else is tried again as it is.
        if (code !== 'P0001' || !(await ready())) return;
        if (deviceStore.get(opKey(op.op)) === null) return;
        // A later tap on the same day decides, so this refusal no longer matters.
        if (pending().some((other) => other.op !== op.op && sameDay(other, op))) deviceStore.remove(opKey(op.op));
        else write({ ...op, status: 'rejected', reason: message });
        changed?.('rejected', op);
      }
    }
  }

  let chain: Promise<void> = Promise.resolve();
  prune();

  return {
    list,
    pending,
    rejected: () => list().filter((op) => op.status === 'rejected'),

    /** Saved on the device before anything is sent. */
    add(tap: Tap): { op: MarkOp; persisted: boolean } {
      // Strictly increasing for taps within the same moment, but following a clock set back.
      const now = Date.now();
      lastAt = now > lastAt || lastAt - now > 1000 ? now : lastAt + 1;
      // And after whatever is already kept for this habit and day, whatever the clock says now.
      const before = list().filter((other) => sameDay(other, tap));
      const at = Math.max(lastAt, ...before.map((other) => other.at + 1));
      const op: MarkOp = { ...tap, op: crypto.randomUUID(), at, after: null, status: 'pending' };
      const persisted = write(op);
      // Of two unsent taps only the last is worth sending, but the earlier one is what a reopened
      // app would find if the new one is not on the device.
      if (persisted) {
        for (const other of before) if (other.status === 'pending' && !other.tried) deviceStore.remove(opKey(other.op));
      }
      return { op, persisted };
    },

    /** One tab at a time, and one call after another within this one. */
    drain(sending: Sending): Promise<void> {
      const run = () => {
        const work = () => drainNow(sending);
        return navigator.locks ? navigator.locks.request(`mis-planes-send:${userId}`, work) : work();
      };
      chain = chain.then(run, run);
      return chain.catch(() => {});
    },

    remove(ids: readonly string[]) {
      ids.forEach((id) => deviceStore.remove(opKey(id)));
    },

    clear() {
      deviceStore.keys(prefix).forEach(deviceStore.remove);
      deviceStore.keys(confirmedPrefix).forEach(deviceStore.remove);
    },
  };
}

export type MarkQueue = ReturnType<typeof createMarkQueue>;
