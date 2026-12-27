/**
 * This device's reminders for one account. Three things can disagree (permission, the browser's
 * subscription and the server's list), so what the screen shows is read from all three.
 */
import type { PlanApi } from '@/plan/api';
import { errorMessage, isConnectionError, NEEDS_CONNECTION } from '@/plan/messages';
import { currentSubscription, NotReady, pushSupported, subscribe } from '@/push/browser';
import { clearDeviceId, readDeviceId, saveDeviceId } from '@/push/deviceId';

type Api = Pick<PlanApi, 'publicKey' | 'registerDevice' | 'removeDevice' | 'deviceRegistered'>;

export type DeviceState = 'unsupported' | 'denied' | 'off' | 'on' | 'unknown';
export type DeviceResult = { ok: true } | { ok: false; message: string };

export const NOT_ALLOWED = 'No diste permiso para las notificaciones, así que siguen apagadas.';
export const NOT_READY =
  'La app todavía no termina de instalarse en este dispositivo. Ciérrala, ábrela de nuevo e inténtalo otra vez.';
const NOT_ENABLED = 'No se pudieron encender las notificaciones. Inténtalo de nuevo en un momento.';
const NOT_DISABLED = 'No se pudieron apagar las notificaciones. Inténtalo de nuevo en un momento.';

/** How long signing out waits for this device to be removed. */
export const FORGET_WAIT = 2500;

/** Remembers that this account wants reminders here, to register again if the subscription is lost. */
const wantedKey = (userId: string) => `mis-planes:reminders:${userId}`;

function setWanted(userId: string, wanted: boolean) {
  try {
    if (wanted) localStorage.setItem(wantedKey(userId), '1');
    else localStorage.removeItem(wantedKey(userId));
  } catch {
    // Without storage it is only not restored by itself.
  }
}

function isWanted(userId: string) {
  try {
    return localStorage.getItem(wantedKey(userId)) !== null;
  } catch {
    return false;
  }
}

/**
 * The account this device's subscription was last given to. Another account can arrive without
 * a sign out (another tab, an email link), and must not keep the previous one's reminders.
 */
const OWNER_KEY = 'mis-planes:reminders-device';

function setOwner(userId: string | null) {
  try {
    if (userId) localStorage.setItem(OWNER_KEY, userId);
    else localStorage.removeItem(OWNER_KEY);
  } catch {
    // Without storage an account change is only noticed by the server's list.
  }
}

function owner() {
  try {
    return localStorage.getItem(OWNER_KEY);
  } catch {
    return null;
  }
}

/**
 * Shared by every tab. LEFT changes when an account leaves, TAKEN when one starts registering, so
 * that work begun before either of them can tell. RETIRED is an address given up on signing out,
 * whose late removal must not reach a new registration.
 */
const LEFT_KEY = 'mis-planes:reminders-left';
const TAKEN_KEY = 'mis-planes:reminders-taken';
const RETIRED_KEY = 'mis-planes:reminders-retired';
/** The account the stored device id was written for; empty once it has left. */
const ID_ACCOUNT_KEY = 'mis-planes:reminders-id-account';

function stored(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Only other tabs and later visits miss it.
  }
}

const stamp = (key: string) => store(key, `${Date.now()}-${Math.random()}`);

/** From here on no reminder shows anything of the plan, until an account registers again. */
export function leaveDevice(): Promise<void> {
  stamp(LEFT_KEY);
  store(ID_ACCOUNT_KEY, '');
  return clearDeviceId();
}

/** For every session the app learns of: another tab or an email link can change the account. */
export function noteAccount(userId: string | undefined) {
  const idFor = stored(ID_ACCOUNT_KEY);
  if (!userId || [owner(), idFor].some((known) => known && known !== userId)) void leaveDevice();
  // An id that nobody is known to have written is not trusted; opening the app stores it again.
  else if (idFor !== userId) void clearDeviceId();
}

/** Told when reminders here may have changed, so the screen reads the real state again. */
const listeners = new Set<() => void>();

export function onDeviceChange(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

const changed = () => listeners.forEach((listener) => listener());

/** A registration sent to the server and not yet answered. */
let inFlight: { endpoint: string; done: Promise<unknown> } | null = null;

/** Grows when the device is turned off or signed out, which cancels any registration under way. */
let generation = 0;
let queue: Promise<unknown> = Promise.resolve();

/** Sign-out cleanups under way: nothing registers by itself meanwhile. */
let forgetting = 0;

/** One operation on the subscription at a time. */
function serial<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work);
  queue = next.catch(() => {});
  return next;
}

class Cancelled extends Error {}

async function register(api: Api, userId: string, own: number) {
  const left = stored(LEFT_KEY);
  const cancelled = () => own !== generation || stored(LEFT_KEY) !== left;
  const stillWanted = () => {
    if (cancelled()) throw new Cancelled();
  };
  stillWanted();
  stamp(TAKEN_KEY);
  const taken = stored(TAKEN_KEY);
  // False once another tab or account has registered: the subscription is then theirs.
  const stillOurs = () => stored(TAKEN_KEY) === taken;
  const publicKey = await api.publicKey();
  stillWanted();
  // A subscription the server does not list may be one it dropped because its address
  // stopped working, so a new one is asked for.
  const old = await currentSubscription();
  if (old && (old.endpoint === stored(RETIRED_KEY) || !(await api.deviceRegistered(old.endpoint)))) {
    await old.unsubscribe();
  }
  let { subscription, created } = await subscribe(publicKey);

  async function send() {
    stillWanted();
    const { endpoint, keys } = subscription.toJSON();
    if (!endpoint || !keys?.p256dh || !keys.auth) throw new Error('incomplete subscription');
    setOwner(userId);
    const done = api.registerDevice(endpoint, keys.p256dh, keys.auth);
    const sent = { endpoint, done };
    inFlight = sent;
    let id: string;
    try {
      id = await done;
    } finally {
      if (inFlight === sent) inFlight = null;
    }
    stillWanted();
    store(ID_ACCOUNT_KEY, userId);
    await saveDeviceId(id);
    if (cancelled()) {
      if (stillOurs()) await clearDeviceId(id);
      throw new Cancelled();
    }
  }

  try {
    try {
      await send();
    } catch (error) {
      // The address is listed for another account with other keys: a new one is needed.
      if ((error as { message?: string }).message !== 'invalid_device') throw error;
      await subscription.unsubscribe();
      ({ subscription, created } = await subscribe(publicKey));
      await send();
    }
  } catch (error) {
    if ((created || cancelled()) && stillOurs()) await subscription.unsubscribe().catch(() => {});
    throw error;
  }
}

/** Listed for this account but without its stored id, reminders would stay generic: stores it first. */
export function deviceState(api: Api, userId: string): Promise<DeviceState> {
  if (!pushSupported()) return Promise.resolve('unsupported');
  const own = generation;
  return serial(async () => {
    if (Notification.permission === 'denied') return 'denied';
    try {
      const subscription = await currentSubscription();
      if (!subscription || Notification.permission !== 'granted') return 'off';
      if (!(await api.deviceRegistered(subscription.endpoint))) return 'off';
      if (!forgetting && (await readDeviceId()) === null) {
        // If it fails, the next look or opening tries again.
        await register(api, userId, own).then(
          () => setWanted(userId, true),
          () => {},
        );
        return (await currentSubscription()) ? 'on' : 'off';
      }
      return 'on';
    } catch {
      return 'unknown';
    }
  });
}

/** Must be called straight from a tap: it is where permission is asked. */
export async function enableDevice(api: Api, userId: string): Promise<DeviceResult> {
  if (!pushSupported()) return { ok: false, message: NOT_ENABLED };
  const own = generation;
  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') return { ok: false, message: NOT_ALLOWED };
    await serial(() => register(api, userId, own));
    setWanted(userId, true);
    return { ok: true };
  } catch (error) {
    if (error instanceof NotReady) return { ok: false, message: NOT_READY };
    if (isConnectionError(error)) return { ok: false, message: NEEDS_CONNECTION };
    const known = (error as { message?: string }).message === 'device_limit';
    return { ok: false, message: known ? errorMessage(error) : NOT_ENABLED };
  } finally {
    changed();
  }
}

type Remover = Pick<Api, 'removeDevice'>;

/**
 * Removes it from the server and cancels the subscription; either one is enough to stop.
 * `stillOurs` says whether what the browser has now is still this account's.
 */
async function remove(api: Remover, stillOurs: () => boolean = () => true) {
  // A registration on its way could land after the removal, so it is removed again once answered.
  const pending = inFlight;
  const found = await currentSubscription();
  const subscription = stillOurs() ? found : null;
  const endpoint = subscription?.endpoint ?? pending?.endpoint;
  if (!endpoint) return;
  store(RETIRED_KEY, endpoint);
  const removeAgain = async () => {
    await pending?.done.catch(() => {});
    if (pending) await api.removeDevice(pending.endpoint);
  };
  const [server, browser] = await Promise.allSettled([
    api.removeDevice(endpoint),
    subscription?.unsubscribe() ?? true,
    removeAgain(),
  ]);
  const cancelled = browser.status === 'fulfilled' && browser.value;
  if (cancelled && stillOurs()) setOwner(null);
  if (server.status === 'rejected' && !cancelled) throw server.reason;
}

export async function disableDevice(api: Api, userId: string): Promise<DeviceResult> {
  generation += 1;
  try {
    await serial(() => remove(api));
    setWanted(userId, false);
    return { ok: true };
  } catch (error) {
    return { ok: false, message: isConnectionError(error) ? NEEDS_CONNECTION : NOT_DISABLED };
  } finally {
    changed();
  }
}

/** For signing out. It never fails and never takes long, and it does not wait in line. */
export async function forgetDevice(api: Remover, userId: string | undefined): Promise<void> {
  generation += 1;
  // First of all: whatever fails or hangs below, nothing of the plan is shown from here on.
  const cleared = leaveDevice();
  if (userId) setWanted(userId, false);
  if (!pushSupported()) return;
  const taken = stored(TAKEN_KEY);
  let timer = 0;
  forgetting += 1;
  await Promise.race([
    cleared.then(() => remove(api, () => stored(TAKEN_KEY) === taken)).catch(() => {}),
    new Promise<void>((resolve) => {
      timer = window.setTimeout(resolve, FORGET_WAIT);
    }),
  ]);
  window.clearTimeout(timer);
  forgetting -= 1;
  changed();
}

/**
 * When an account loads: drops a subscription left by another one, then registers again what was
 * on for this one, which also stores which record this browser is. Never asks for anything.
 */
export function restoreDevice(api: Api, userId: string): Promise<void> {
  if (!pushSupported()) return Promise.resolve();
  const own = generation;
  return serial(async () => {
    const previous = owner();
    if (previous !== userId) {
      // Whatever id is stored was not written for this account.
      await clearDeviceId();
      if (previous) {
        await (await currentSubscription())?.unsubscribe();
        setOwner(null);
      }
    }
    const granted = Notification.permission === 'granted';
    if (isWanted(userId)) {
      if (granted) await register(api, userId, own);
      return;
    }
    if (forgetting) return;
    // Unknown owner, or a registration that stopped halfway: the server says whether it is this account's.
    const subscription = await currentSubscription();
    if (!subscription || subscription.endpoint === stored(RETIRED_KEY)) return;
    if (!(await api.deviceRegistered(subscription.endpoint))) {
      if (!previous) await subscription.unsubscribe();
    } else if (granted) {
      await register(api, userId, own);
      setWanted(userId, true);
    }
  })
    .catch(() => {
      // The switch in Ajustes shows how it ended; the next opening tries again.
    })
    .finally(changed);
}
