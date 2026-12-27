/**
 * Which server record this browser is, kept in Cache Storage so that public/push-sw.js can read it:
 * a reminder names its record, and the worker shows nothing of the plan when they differ.
 * Both sides use these two names.
 */
const CACHE = 'mis-planes-device';
const KEY = '/mis-planes-device-id';

export async function readDeviceId(): Promise<string | null> {
  try {
    return (await (await (await caches.open(CACHE)).match(KEY))?.text()) ?? null;
  } catch {
    return null;
  }
}

export async function saveDeviceId(id: string): Promise<void> {
  try {
    await (await caches.open(CACHE)).put(KEY, new Response(id));
  } catch {
    // Without storage the reminders stay generic.
  }
}

/** With `only`, leaves alone an id that someone else stored in the meantime. */
export async function clearDeviceId(only?: string): Promise<void> {
  try {
    const cache = await caches.open(CACHE);
    if (only !== undefined && (await (await cache.match(KEY))?.text()) !== only) return;
    await cache.delete(KEY);
  } catch {
    // Storage that cannot be written cannot be read by the worker either.
  }
}
