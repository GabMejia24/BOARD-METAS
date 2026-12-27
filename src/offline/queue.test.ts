import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMarkQueue } from '@/offline/queue';

const tap = (marked: boolean, date = '2027-03-10', actionId = 'run') => ({ actionId, date, marked, title: 'Correr' });
/** Two tabs: two queues of one account over the same storage. */
const tabs = () => [createMarkQueue('user-a'), createMarkQueue('user-a')] as const;

beforeEach(() => {
  localStorage.clear();
  createMarkQueue('user-a').clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('one entry per operation', () => {
  it('keeps what both tabs wrote', () => {
    const [first, second] = tabs();
    first.add(tap(true));
    second.add(tap(true, '2027-03-09'));
    expect(first.pending().map((op) => op.date)).toEqual(['2027-03-10', '2027-03-09']);
    expect(Object.keys(localStorage).filter((key) => key.startsWith('mis-planes:mark:user-a:'))).toHaveLength(2);
  });

  it('keeps only the last unsent tap of a habit and day, whichever tab made it', () => {
    const [first, second] = tabs();
    first.add(tap(true));
    second.add(tap(false));
    expect(first.pending()).toMatchObject([{ marked: false, after: null }]);
  });

  it('names the last operation of that habit and day that the server confirmed', async () => {
    const [first, second] = tabs();
    const sent: { op: string; after: string | null }[] = [];
    const ready = async () => true;
    const send = async (op: { op: string; after: string | null }) => {
      sent.push({ op: op.op, after: op.after });
      return 'applied';
    };
    first.add(tap(true));
    await first.drain({ send, ready });
    second.add(tap(false));
    second.add(tap(true, '2027-03-09'));
    await second.drain({ send, ready });
    expect(sent.map((s) => s.after)).toEqual([null, sent[0]!.op, null]);
  });

  it('keeps an operation that left unanswered, sends it again first and only then the next tap', async () => {
    const queue = createMarkQueue('user-a');
    const ready = async () => true;
    const { op: left } = queue.add(tap(true));
    await queue.drain({
      send: async () => {
        throw { code: '', message: 'Failed to fetch' };
      },
      ready,
    });
    queue.add(tap(false));
    queue.add(tap(true));
    queue.add(tap(false));
    expect(queue.pending().map((op) => op.marked)).toEqual([true, false]);
    const sent: { op: string; marked: boolean; after: string | null }[] = [];
    await queue.drain({
      send: async (op) => {
        sent.push({ op: op.op, marked: op.marked, after: op.after });
        return 'applied';
      },
      ready,
    });
    expect(sent).toMatchObject([
      { op: left.op, marked: true, after: null },
      { marked: false, after: left.op },
    ]);
  });

  it('does not send the next tap of a habit and day while the one before is unanswered', async () => {
    const queue = createMarkQueue('user-a');
    const ready = async () => true;
    let answer = (_: string) => {};
    const send = vi.fn((_: { marked: boolean }) => new Promise<string>((resolve) => (answer = resolve)));
    queue.add(tap(true));
    const first = queue.drain({ send, ready });
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    queue.add(tap(false));
    void queue.drain({ send, ready });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(send).toHaveBeenCalledTimes(1);
    answer('applied');
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    answer('applied');
    await first;
  });

  it('forgets a refusal that a later tap of the same day replaced', async () => {
    const queue = createMarkQueue('user-a');
    queue.add(tap(true));
    await queue.drain({
      send: async (op) => {
        if (!op.marked) return 'applied';
        queue.add(tap(false));
        throw { code: 'P0001', message: 'habit_paused' };
      },
      ready: async () => true,
    });
    expect(queue.rejected()).toEqual([]);
    expect(queue.pending()).toEqual([]);
  });

  it('puts a new tap after those of its habit and day when the clock went back', async () => {
    const queue = createMarkQueue('user-a');
    const ready = async () => true;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2027-03-10T12:00:00Z'));
    const { op: first } = queue.add(tap(true));
    await queue.drain({
      send: async () => {
        throw { code: '', message: 'Failed to fetch' };
      },
      ready,
    });
    clock.mockReturnValue(Date.parse('2027-03-10T11:00:00Z'));
    queue.add(tap(false));
    const sent: { marked: boolean; after: string | null }[] = [];
    await queue.drain({
      send: async (op) => {
        sent.push({ marked: op.marked, after: op.after });
        return 'applied';
      },
      ready,
    });
    expect(sent).toEqual([
      { marked: true, after: null },
      { marked: false, after: first.op },
    ]);
  });

  it('keeps the earlier tap when the device cannot save the new one', async () => {
    const queue = createMarkQueue('user-a');
    queue.add(tap(true));
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    expect(queue.add(tap(false)).persisted).toBe(false);
    expect(queue.pending().map((op) => op.marked)).toEqual([true, false]);
    // What a reopened app would still find.
    expect(Object.keys(localStorage).filter((key) => key.startsWith('mis-planes:mark:user-a:'))).toHaveLength(1);
    const sent: boolean[] = [];
    await queue.drain({
      send: async (op) => {
        sent.push(op.marked);
        return 'applied';
      },
      ready: async () => true,
    });
    expect(sent).toEqual([true, false]);
  });

  it('does not show another account what this one wrote', () => {
    createMarkQueue('user-a').add(tap(true));
    expect(createMarkQueue('user-b').list()).toEqual([]);
  });

  it('keeps the tap in memory and says so when the device cannot save', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const queue = createMarkQueue('user-a');
    expect(queue.add(tap(true)).persisted).toBe(false);
    expect(queue.pending()).toHaveLength(1);
  });
});

/** A stand-in for navigator.locks: one holder at a time per name, shared by every tab. */
function fakeLocks() {
  const tails = new Map<string, Promise<unknown>>();
  return {
    request(name: string, work: () => Promise<unknown>) {
      const next = (tails.get(name) ?? Promise.resolve()).then(work);
      tails.set(
        name,
        next.catch(() => {}),
      );
      return next;
    },
  };
}

describe('sending', () => {
  it('sends each operation once and in order with two tabs at it', async () => {
    vi.stubGlobal('navigator', { onLine: true, locks: fakeLocks() });
    const [first, second] = tabs();
    const sent: string[] = [];
    const send = async (op: { date: string }) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      sent.push(op.date);
      return 'applied';
    };
    first.add(tap(true, '2027-03-09'));
    second.add(tap(true, '2027-03-10'));
    const ready = async () => true;
    await Promise.all([first.drain({ send, ready }), second.drain({ send, ready })]);
    expect(sent).toEqual(['2027-03-09', '2027-03-10']);
    expect(first.pending()).toEqual([]);
  });

  it('keeps the same operation after a network failure and drops to attention on a refusal', async () => {
    const queue = createMarkQueue('user-a');
    const { op } = queue.add(tap(true));
    const ready = async () => true;
    const offline = vi.fn(async () => {
      throw { code: '', message: 'TypeError: Failed to fetch' };
    });
    await queue.drain({ send: offline, ready });
    expect(queue.pending()).toMatchObject([{ op: op.op }]);
    await queue.drain({
      send: async () => {
        throw { code: 'P0001', message: 'day_not_open' };
      },
      ready,
    });
    expect(queue.pending()).toEqual([]);
    expect(queue.rejected()).toMatchObject([{ op: op.op, reason: 'day_not_open' }]);
  });

  it('sends nothing, and refuses nothing, once the account is no longer the open one', async () => {
    const queue = createMarkQueue('user-a');
    queue.add(tap(true));
    const send = vi.fn(async () => 'applied');
    await queue.drain({ send, ready: async () => false });
    expect(send).not.toHaveBeenCalled();
    let open = true;
    await queue.drain({
      send: async () => {
        // Another account took over while this was on its way.
        open = false;
        throw { code: 'P0001', message: 'not_found' };
      },
      ready: async () => open,
    });
    expect(queue.rejected()).toEqual([]);
    expect(queue.pending()).toHaveLength(1);
  });

  it('does not bring back what another tab cleared on signing out', async () => {
    const [first, second] = tabs();
    first.add(tap(true));
    await first.drain({
      send: async () => {
        second.clear();
        return 'applied';
      },
      ready: async () => true,
    });
    expect(Object.keys(localStorage)).toEqual([]);
  });
});
