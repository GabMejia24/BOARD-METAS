/** `from` is the saved text the value is compared with; `last`, what the newest save still running carries. */
type Draft = { value: string; from: string; sending: number; last?: string };

/** Text written and not saved yet, and the saves of it that are on their way. One per account. */
export function createDraftStore() {
  const drafts = new Map<string, Draft>();
  const accepted = new Map<string, string>();
  const queues = new Map<string, Promise<unknown>>();
  const watchers = new Set<() => void>();
  const listeners = new Set<(key: string, text: string) => void>();
  let version = 0;

  const changedDraft = () => {
    version++;
    watchers.forEach((watcher) => watcher());
  };
  /** Gone once nothing is running and it says what is saved. */
  const drop = (key: string, draft: Draft) => {
    if (!draft.sending && draft.value.trim() === draft.from.trim()) drafts.delete(key);
  };

  return {
    subscribe(watcher: () => void) {
      watchers.add(watcher);
      return () => void watchers.delete(watcher);
    },
    version: () => version,
    value: (key: string, saved: string) => drafts.get(key)?.value ?? saved,
    write(key: string, value: string, saved: string) {
      const draft = drafts.get(key) ?? { value: saved, from: saved, sending: 0 };
      // While a save runs even the old text is a change still to be made.
      if (value === draft.from && !draft.sending) drafts.delete(key);
      else drafts.set(key, { ...draft, value });
      changedDraft();
    },
    /** What would be saved, or undefined when there is nothing new. */
    changed(key: string) {
      const draft = drafts.get(key);
      const base = draft?.sending ? draft.last! : draft?.from;
      return draft && draft.value.trim() !== base!.trim() ? draft.value.trim() : undefined;
    },
    /** The keys holding something that is not known to be saved. */
    unsaved: () =>
      [...drafts].filter(([, d]) => d.sending || d.value.trim() !== d.from.trim()).map(([key]) => key),

    start(key: string, sent: string) {
      const draft = drafts.get(key);
      if (draft) drafts.set(key, { ...draft, sending: draft.sending + 1, last: sent });
    },
    /** The server took `sent`. Saves run in order, so the latest call is what it holds. */
    accept(key: string, sent: string) {
      accepted.set(key, sent);
      const draft = drafts.get(key);
      if (draft) drafts.set(key, { ...draft, from: sent });
      listeners.forEach((listener) => listener(key, sent));
    },
    finish(key: string) {
      const draft = drafts.get(key);
      if (!draft) return;
      const next = { ...draft, sending: Math.max(0, draft.sending - 1) };
      drafts.set(key, next);
      drop(key, next);
      changedDraft();
    },
    discard(key: string) {
      drafts.delete(key);
      changedDraft();
    },
    latest: (key: string) => accepted.get(key),
    onAccept(listener: (key: string, text: string) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Runs the saves of one thing one after another, in the order asked. */
    inOrder<T>(queue: string, task: () => Promise<T>) {
      const run = (queues.get(queue) ?? Promise.resolve()).then(task, task);
      queues.set(
        queue,
        run.catch(() => {}),
      );
      return run;
    },
  };
}

export type DraftStore = ReturnType<typeof createDraftStore>;
