/** What the browser offers for push, with nothing about accounts or the server. */

export const pushSupported = () =>
  'Notification' in window && 'PushManager' in window && Boolean(navigator.serviceWorker);

/** The service worker did not finish installing. */
export class NotReady extends Error {}

const READY_WAIT = 8000;

async function readyRegistration() {
  let timer = 0;
  const late = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => reject(new NotReady()), READY_WAIT);
  });
  try {
    return await Promise.race([navigator.serviceWorker.ready, late]);
  } finally {
    window.clearTimeout(timer);
  }
}

/** Never waits for a worker to be installed. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration();
  return (await registration?.pushManager.getSubscription()) ?? null;
}

function fromBase64Url(text: string) {
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function sameKey(current: ArrayBuffer | null | undefined, wanted: Uint8Array) {
  if (!current) return true;
  const bytes = new Uint8Array(current);
  return bytes.length === wanted.length && bytes.every((byte, i) => byte === wanted[i]);
}

/** The subscription for this sending key; one made for another key is replaced. */
export async function subscribe(publicKey: string) {
  const registration = await readyRegistration();
  const key = fromBase64Url(publicKey);
  const existing = await registration.pushManager.getSubscription();
  if (existing && sameKey(existing.options.applicationServerKey, key)) {
    return { subscription: existing, created: false };
  }
  await existing?.unsubscribe();
  const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  return { subscription, created: true };
}
