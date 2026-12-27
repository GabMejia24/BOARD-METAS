/**
 * localStorage for what has to survive without a connection. It never throws: a value the
 * device refuses to save stays in memory, and `set` says so.
 */
const memory = new Map<string, string | null>();

export const deviceStore = {
  get(key: string): string | null {
    if (memory.has(key)) return memory.get(key) ?? null;
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  /** False when it was only kept in memory, so closing the app would lose it. */
  set(key: string, value: string): boolean {
    try {
      localStorage.setItem(key, value);
      memory.delete(key);
      return true;
    } catch {
      memory.set(key, value);
      return false;
    }
  },
  remove(key: string) {
    try {
      localStorage.removeItem(key);
      memory.delete(key);
    } catch {
      memory.set(key, null);
    }
  },
  keys(prefix: string): string[] {
    const found = new Set<string>();
    try {
      for (let i = 0; i < localStorage.length; i++) found.add(localStorage.key(i)!);
    } catch {
      // Only what is in memory can be listed.
    }
    for (const [key, value] of memory) if (value === null) found.delete(key);
    else found.add(key);
    return [...found].filter((key) => key.startsWith(prefix));
  },
  /** A stored object, or null when there is none or it is damaged. */
  read(key: string): unknown {
    try {
      return JSON.parse(deviceStore.get(key) ?? 'null');
    } catch {
      return null;
    }
  },
};

/** Everything of one account goes under these, so it can be removed at once. */
export const accountKeys = {
  plan: (userId: string) => `mis-planes:plan:${userId}`,
  marks: (userId: string) => `mis-planes:mark:${userId}:`,
  confirmed: (userId: string) => `mis-planes:confirmed:${userId}:`,
  snooze: (userId: string) => `mis-planes:copy-snooze:${userId}`,
  lit: (userId: string) => `mis-planes:lit:${userId}:`,
};

/**
 * Removes the readings of every account but this one, for a session that ended without signing
 * out. The marks to send stay: they are only sent, and only seen, by their own account.
 */
export function keepOnlyPlanOf(userId?: string) {
  const own = userId && accountKeys.plan(userId);
  for (const key of deviceStore.keys(accountKeys.plan(''))) if (key !== own) deviceStore.remove(key);
}

export function clearAccount(userId: string) {
  deviceStore.remove(accountKeys.plan(userId));
  deviceStore.remove(accountKeys.snooze(userId));
  for (const prefix of [accountKeys.marks(userId), accountKeys.confirmed(userId), accountKeys.lit(userId)]) {
    deviceStore.keys(prefix).forEach(deviceStore.remove);
  }
}
