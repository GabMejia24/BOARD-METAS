import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { appRoute } from '@/push/ReminderLinks';
import { createSessionGuard } from '@/auth/sessionGuard';
import { LEVELS } from '@/push/levels';
import { deviceState, enableDevice, forgetDevice, leaveDevice, noteAccount, restoreDevice } from '@/push/device';
import { createPlanApi } from '@/plan/api';
import { createSupabaseClient } from '@/lib/supabase';
import { createFakeAuth, session, sessionFor } from '@/test/fakeAuth';
import { createFakeDb, type FakeDb, seedPlan } from '@/test/fakeDb';
import workerSource from '../../public/push-sw.js?raw';

const config = { ok: true, url: 'https://example.supabase.co', key: 'test-key' } as const;
const WANTED = 'mis-planes:reminders:user-a';

/** Cache Storage, which the app and the service worker share; jsdom has none. */
function fakeCaches() {
  const stores = new Map<string, Map<string, string>>();
  return {
    open: async (name: string) => {
      const store = stores.get(name) ?? new Map<string, string>();
      stores.set(name, store);
      return {
        match: async (key: string) => (store.has(key) ? new Response(store.get(key)) : undefined),
        put: async (key: string, value: Response) => void store.set(key, await value.text()),
        delete: async (key: string) => store.delete(key),
      };
    },
  };
}

/** The device record the service worker would compare a reminder against. */
const storedId = async () =>
  (await (await (await caches.open('mis-planes-device')).match('/mis-planes-device-id'))?.text()) ?? null;
const storeId = async (id: string) =>
  (await caches.open('mis-planes-device')).put('/mis-planes-device-id', new Response(id));

/** The parts of the browser that push uses. */
function fakeBrowser({ permission = 'default', answer = 'granted' } = {}) {
  let made = 0;
  let current: ReturnType<typeof make> | null = null;
  const listeners = new Set<(event: MessageEvent) => void>();
  const notification = {
    permission,
    requestPermission: vi.fn(async () => (notification.permission = answer)),
  };
  function make(key: Uint8Array) {
    const endpoint = `https://fcm.googleapis.com/fcm/send/${++made}`;
    const made_ = {
      endpoint,
      options: { applicationServerKey: key.buffer },
      toJSON: () => ({ endpoint, keys: { p256dh: 'device-key', auth: 'device-secret' } }),
      unsubscribe: vi.fn(async () => {
        if (current === made_) current = null;
        return true;
      }),
    };
    return made_;
  }
  const pushManager = {
    getSubscription: async () => current,
    subscribe: vi.fn(async ({ applicationServerKey }: { applicationServerKey: Uint8Array }) => {
      current = make(applicationServerKey);
      return current;
    }),
  };
  const registration = { pushManager };
  vi.stubGlobal('Notification', notification);
  vi.stubGlobal('PushManager', class {});
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      getRegistration: async () => registration,
      ready: Promise.resolve(registration),
      addEventListener: (_: string, listener: (event: MessageEvent) => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: (event: MessageEvent) => void) => listeners.delete(listener),
    },
  });
  return {
    notification,
    pushManager,
    subscription: () => current,
    /** A subscription made in an earlier visit. */
    subscribed: () => void (current = make(Uint8Array.from([4, 1, 2, 3, 4, 5]))),
    message: (data: unknown) => act(async () => listeners.forEach((l) => l({ data } as MessageEvent))),
  };
}

const newDb = () => createFakeDb(seedPlan({ status: 'active', timezone: 'UTC', starts_on: '2027-01-01' }));

function open(path = '/ajustes', db: FakeDb = newDb()) {
  window.history.replaceState(null, '', path);
  const fake = createFakeAuth(session, db);
  render(<App config={config} client={fake.client} />);
  return { db, auth: fake.auth, emit: fake.emit, removeDevice: fake.removeDevice, user: userEvent.setup() };
}

const deviceSwitch = () => screen.findByRole('switch', { name: 'Notificaciones en este dispositivo' });
const settled = async (on: boolean) => {
  const found = await deviceSwitch();
  await waitFor(() => expect(found).toBeEnabled());
  expect(found).toHaveAttribute('aria-checked', String(on));
  return found;
};
const calls = (db: FakeDb, target: string) => db.writes.filter((w) => w.target === target);
const register = (db: FakeDb, endpoint: string) =>
  db.rows('push_devices').push({ id: 'device', endpoint, p256dh: 'device-key', auth: 'device-secret' });
const endpoint = (n: number) => `https://fcm.googleapis.com/fcm/send/${n}`;

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('caches', fakeCaches());
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-03-10T12:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'serviceWorker');
});

describe('this device', () => {
  it('explains a browser that cannot receive notifications', async () => {
    open();
    expect(await screen.findByText(/no puede recibir notificaciones/)).toBeInTheDocument();
    expect(await deviceSwitch()).toBeDisabled();
  });

  it('explains how to unblock a denied permission', async () => {
    fakeBrowser({ permission: 'denied' });
    open();
    expect(await screen.findByText(/Información de la app/)).toBeInTheDocument();
    expect(await deviceSwitch()).toBeDisabled();
  });

  it('asks for permission only when the switch is tapped, then registers', async () => {
    const browser = fakeBrowser();
    const { db, user } = open();
    const toggle = await settled(false);
    expect(browser.notification.requestPermission).not.toHaveBeenCalled();
    await user.click(toggle);
    await settled(true);
    expect(browser.notification.requestPermission).toHaveBeenCalledTimes(1);
    expect(calls(db, 'register_device').at(-1)!.payload).toEqual({
      p_endpoint: endpoint(1),
      p_p256dh: 'device-key',
      p_auth: 'device-secret',
    });

    await user.click(screen.getByRole('button', { name: 'Enviar una de prueba' }));
    expect(await screen.findByText(/Enviamos una prueba/)).toBeInTheDocument();
    expect(calls(db, 'test')[0]!.payload).toEqual({ action: 'test', endpoint: endpoint(1) });
  });

  it('stays off when permission is not given', async () => {
    fakeBrowser({ answer: 'default' });
    const { db, user } = open();
    await user.click(await settled(false));
    expect(await screen.findByRole('alert')).toHaveTextContent('No diste permiso');
    await settled(false);
    expect(calls(db, 'register_device')).toHaveLength(0);
  });

  it.each([
    ['invoke', 'public_key'],
    ['rpc', 'register_device'],
  ] as const)('stays off with a message when %s %s fails halfway', async (verb, target) => {
    const browser = fakeBrowser();
    const { db, user } = open();
    const toggle = await settled(false);
    db.fail(verb, target);
    await user.click(toggle);
    expect(await screen.findByRole('alert')).toHaveTextContent('Necesitas conexión');
    await settled(false);
    expect(browser.subscription()).toBeNull();
  });

  it('is off when the server does not know this subscription', async () => {
    const browser = fakeBrowser({ permission: 'granted' });
    browser.subscribed();
    open();
    await settled(false);
  });

  it('says it cannot tell without a connection', async () => {
    const browser = fakeBrowser({ permission: 'granted' });
    browser.subscribed();
    const db = newDb();
    db.fail('select', 'push_devices', undefined, 5);
    open('/ajustes', db);
    expect(await screen.findByText(/No podemos comprobar/)).toBeInTheDocument();
    expect(await deviceSwitch()).toBeDisabled();
  });

  it('asks for a new subscription when the server dropped the old one', async () => {
    const browser = fakeBrowser({ permission: 'granted' });
    browser.subscribed();
    const { db, user } = open();
    await user.click(await settled(false));
    await settled(true);
    expect(db.rows('push_devices').map((d) => d.endpoint)).toEqual([endpoint(2)]);
  });

  it('registers again when the app opens and the subscription was lost', async () => {
    const browser = fakeBrowser({ permission: 'granted' });
    localStorage.setItem(WANTED, '1');
    const { db } = open('/');
    await waitFor(() => expect(db.rows('push_devices')).toHaveLength(1));
    expect(browser.notification.requestPermission).not.toHaveBeenCalled();
  });

  it('turns off on both sides', async () => {
    const browser = fakeBrowser();
    const { db, user } = open();
    await user.click(await settled(false));
    await user.click(await settled(true));
    await settled(false);
    expect(db.rows('push_devices')).toHaveLength(0);
    expect(browser.subscription()).toBeNull();
    expect(localStorage.getItem(WANTED)).toBeNull();
  });
});

describe('another account on this device', () => {
  const OWNER = 'mis-planes:reminders-device';

  it('cancels the subscription the previous one left', async () => {
    const browser = fakeBrowser({ permission: 'granted' });
    browser.subscribed();
    localStorage.setItem(OWNER, 'someone-else');
    localStorage.setItem('mis-planes:reminders:someone-else', '1');
    open('/');
    await waitFor(() => expect(browser.subscription()).toBeNull());
    // Their own preference is kept for when they come back.
    expect(localStorage.getItem('mis-planes:reminders:someone-else')).toBe('1');
  });

  it('then restores what this one had on', async () => {
    const browser = fakeBrowser({ permission: 'granted' });
    browser.subscribed();
    localStorage.setItem(OWNER, 'someone-else');
    localStorage.setItem(WANTED, '1');
    const { db } = open('/');
    await waitFor(() => expect(db.rows('push_devices').map((d) => d.endpoint)).toEqual([endpoint(2)]));
    expect(localStorage.getItem(OWNER)).toBe('user-a');
  });

  it('keeps the subscription of the account that stays', async () => {
    const browser = fakeBrowser({ permission: 'granted' });
    browser.subscribed();
    localStorage.setItem(OWNER, 'user-a');
    const db = newDb();
    register(db, endpoint(1));
    const { emit } = open('/ajustes', db);
    await settled(true);
    await act(async () => emit('TOKEN_REFRESHED', session));
    expect(browser.subscription()?.endpoint).toBe(endpoint(1));
  });

  it('notices an account that changes while the app is open', async () => {
    const browser = fakeBrowser({ permission: 'granted' });
    const { emit, user } = open();
    await user.click(await settled(false));
    await settled(true);
    await act(async () => emit('SIGNED_IN', sessionFor('user-b')));
    await waitFor(() => expect(browser.subscription()).toBeNull());
  });
});

describe('registration and its screen', () => {
  it('shows the switch on once a late restore succeeds', async () => {
    fakeBrowser({ permission: 'granted' });
    localStorage.setItem(WANTED, '1');
    const db = newDb();
    db.fail('invoke', 'public_key');
    open('/ajustes', db);
    await settled(false);
    await act(async () => void window.dispatchEvent(new Event('online')));
    await settled(true);
  });

  it('reads the state again after a restore started by something else', async () => {
    const browser = fakeBrowser({ permission: 'granted' });
    const { db } = open();
    await settled(false);
    localStorage.setItem(WANTED, '1');
    await act(() => restoreDevice(createPlanApi(db.client), 'user-a'));
    await settled(true);
    expect(browser.subscription()).not.toBeNull();
  });

  it('does not leave a server row when signing out overtakes a registration', async () => {
    fakeBrowser({ permission: 'granted' });
    const db = newDb();
    const api = createPlanApi(db.client);
    localStorage.setItem(WANTED, '1');
    db.hold('register_device');
    const restoring = restoreDevice(api, 'user-a');
    await waitFor(() => expect(db.client.rpc).toHaveBeenCalledWith('register_device', expect.anything()));
    const forgetting = forgetDevice(api, 'user-a');
    // The removal goes first; the registration lands afterwards.
    await waitFor(() => expect(calls(db, 'remove_device')).toHaveLength(1));
    db.release();
    await Promise.all([restoring, forgetting]);
    expect(db.rows('push_devices')).toHaveLength(0);
  });

  it('subscribes again when the address belongs to another account', async () => {
    const browser = fakeBrowser();
    const { db, user } = open();
    const toggle = await settled(false);
    db.fail('rpc', 'register_device', { code: 'P0001', message: 'invalid_device' });
    await user.click(toggle);
    await settled(true);
    expect(browser.pushManager.subscribe).toHaveBeenCalledTimes(2);
    expect(db.rows('push_devices').map((d) => d.endpoint)).toEqual([endpoint(2)]);
  });

  it('gives up after a second refusal', async () => {
    const browser = fakeBrowser();
    const { db, user } = open();
    const toggle = await settled(false);
    db.fail('rpc', 'register_device', { code: 'P0001', message: 'invalid_device' }, 2);
    await user.click(toggle);
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudieron encender');
    await settled(false);
    expect(browser.pushManager.subscribe).toHaveBeenCalledTimes(2);
    expect(browser.subscription()).toBeNull();
  });
});

describe('leaving from the new password screen', () => {
  async function leave(prepare: (db: FakeDb) => void) {
    const browser = fakeBrowser({ permission: 'granted' });
    browser.subscribed();
    localStorage.setItem('mis-planes:reminders-device', 'user-a');
    const db = newDb();
    register(db, endpoint(1));
    prepare(db);
    const fake = createFakeAuth(session, db);
    const stored = { getItem: () => null, setItem() {}, removeItem() {} };
    const sessions = { ...createSessionGuard(stored, 'key'), beginSignOut: () => 'the-token' };
    render(<App config={config} client={fake.client} sessions={sessions} />);
    await act(async () => fake.emit('PASSWORD_RECOVERY', session));
    await userEvent.setup().click(await screen.findByRole('button', { name: /Salir|Cancelar|Ahora no/ }));
    // At once, whatever the server does.
    expect(screen.getByLabelText('Correo')).toBeInTheDocument();
    await waitFor(() => expect(browser.subscription()).toBeNull());
    return { db, removeDevice: fake.removeDevice };
  }

  it('removes the device with the token of the session being left', async () => {
    const { db, removeDevice } = await leave(() => {});
    expect(removeDevice).toHaveBeenCalledWith('the-token', endpoint(1));
    await waitFor(() => expect(db.rows('push_devices')).toHaveLength(0));
  });

  it('does not wait for a server that never answers', async () => {
    await leave((db) => db.hold('remove_device'));
  });

  it('sends that token, and no stored session, to the server', async () => {
    const sent: Request[] = [];
    const fetcher: typeof fetch = async (input, init) => {
      sent.push(new Request(input, init));
      return new Response(null, { status: 204 });
    };
    const client = createSupabaseClient('https://example.supabase.co', 'sb_publishable_x', { fetch: fetcher });
    await client.removeDevice('the-token', endpoint(1));
    expect(sent[0]!.url).toBe('https://example.supabase.co/rest/v1/rpc/remove_device');
    expect(sent[0]!.headers.get('authorization')).toBe('Bearer the-token');
  });
});

describe('signing out', () => {
  async function leave(prepare: (db: FakeDb) => void) {
    const browser = fakeBrowser({ permission: 'granted' });
    browser.subscribed();
    localStorage.setItem(WANTED, '1');
    const db = newDb();
    register(db, endpoint(1));
    const opened = open('/ajustes', db);
    await settled(true);
    prepare(db);
    await opened.user.click(screen.getByRole('button', { name: 'Salir de la sesión' }));
    expect(await screen.findByLabelText('Correo', {}, { timeout: 4000 })).toBeInTheDocument();
    expect(browser.subscription()).toBeNull();
    expect(localStorage.getItem(WANTED)).toBeNull();
    return db;
  }

  it('removes this device', async () => {
    const db = await leave(() => {});
    expect(db.rows('push_devices')).toHaveLength(0);
  });

  it('cancels the subscription even without a connection', async () => {
    await leave((db) => db.fail('rpc', 'remove_device'));
  });

  it('does not wait for a server that never answers', async () => {
    await leave((db) => db.hold('remove_device'));
  }, 10_000);
});

describe('settings shared by every device', () => {
  it('starts on the hard tone and saves another', async () => {
    const { db, user } = open();
    const hard = await screen.findByRole('button', { name: /^Duro/ });
    await waitFor(() => expect(hard).toHaveAttribute('aria-pressed', 'true'));
    await user.click(screen.getByRole('button', { name: /^Sin piedad/ }));
    await waitFor(() => expect(db.rows('reminder_settings')).toEqual([{ level: 'merciless' }]));
  });

  it('switches a mandala off and changes its evening time', async () => {
    const { db, user } = open();
    const time = await screen.findByLabelText(/^Cierre de la noche/);
    expect(time).toHaveValue('21:00');
    await user.clear(time);
    await user.type(time, '22:15');
    await user.tab();
    await waitFor(() => expect(db.rows('mandalas')[0]!.reminder_time).toBe('22:15'));

    await user.click(screen.getByRole('switch', { name: /^Avisos de/ }));
    await waitFor(() => expect(db.rows('mandalas')[0]!.reminders_on).toBe(false));
    await waitFor(() => expect(screen.queryByLabelText(/^Cierre de la noche/)).not.toBeInTheDocument());
  });

  it('refuses an evening time the server would not take', async () => {
    const { db, user } = open();
    const time = await screen.findByLabelText(/^Cierre de la noche/);
    await user.clear(time);
    await user.type(time, '08:00');
    await user.tab();
    expect(await screen.findByRole('alert')).toHaveTextContent('entre las 12:00 y las 23:30');
    expect(calls(db, 'mandalas')).toHaveLength(0);
  });

  it('keeps every example sentence calm on the page', () => {
    for (const { example } of LEVELS) expect(example).not.toMatch(/[!¡]|cuerpo|peso|comida|castig/i);
  });

  // The app knows what was marked, not what was done.
  it('only says in its examples that a mark is missing', () => {
    for (const { example } of LEVELS) {
      expect(example).toMatch(/marc/i);
      expect(example).not.toMatch(/sin hacer|no lo hiciste|queda «|promesa/i);
    }
  });

  it('keeps showing what was saved when the plan cannot be read again', async () => {
    const { db, user } = open();
    const time = await screen.findByLabelText(/^Cierre de la noche/);
    db.fail('select', 'mandalas', undefined, 10);
    await user.clear(time);
    await user.type(time, '22:15');
    await user.tab();
    await waitFor(() => expect(db.rows('mandalas')[0]!.reminder_time).toBe('22:15'));
    await waitFor(() => expect(screen.getByRole('switch', { name: /^Avisos de/ })).toBeEnabled());
    expect(time).toHaveValue('22:15');
  });

  it('keeps the switch as saved when the plan cannot be read again', async () => {
    const { db, user } = open();
    const toggle = await screen.findByRole('switch', { name: /^Avisos de/ });
    db.fail('select', 'mandalas', undefined, 10);
    await user.click(toggle);
    await waitFor(() => expect(db.rows('mandalas')[0]!.reminders_on).toBe(false));
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toHaveAttribute('aria-checked', 'false');
  });
});

describe('the time of a habit', () => {
  it('is shown, changed and removed', async () => {
    const db = newDb();
    db.rows('actions')[0]!.reminder_time = '07:30:00';
    const { user } = open('/mandala/1', db);
    await user.click(await screen.findByRole('button', { name: /^Correr/ }));
    expect(await screen.findByText('Aviso a las 07:30')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Editar' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByLabelText('Avisarme a las')).toHaveValue('07:30');
    await user.click(dialog.getByRole('button', { name: 'Quitar hora' }));
    await user.click(dialog.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(db.rows('actions')[0]!.reminder_time).toBeNull());
    await waitFor(() => expect(screen.queryByText(/Aviso a las/)).not.toBeInTheDocument());
  });

  it('is sent when a habit is created', async () => {
    const db = newDb();
    const { user } = open('/mandala/1', db);
    await user.click(await screen.findByRole('button', { name: 'Añadir en Salud: arriba' }));
    const dialog = () => within(screen.getByRole('dialog'));
    await user.click(dialog().getByRole('button', { name: /Hábito/ }));
    await user.type(dialog().getByLabelText('Nombre'), 'Leer');
    await user.type(dialog().getByLabelText('Avisarme a las'), '04:00');
    await user.click(dialog().getByRole('button', { name: 'Guardar' }));
    expect(dialog().getByRole('alert')).toHaveTextContent('entre las 05:00 y las 23:30');
    await user.clear(dialog().getByLabelText('Avisarme a las'));
    await user.type(dialog().getByLabelText('Avisarme a las'), '06:45');
    await user.click(dialog().getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(calls(db, 'create_habit')[0]?.payload).toMatchObject({ p_reminder_time: '06:45' }));
  });
});

describe('a tapped notification', () => {
  it('only leads inside the app', () => {
    const origin = window.location.origin;
    expect(appRoute(`${origin}/`)).toBe('/');
    expect(appRoute('ajustes')).toBe('/ajustes');
    expect(appRoute('https://example.com/')).toBeNull();
    expect(appRoute('//example.com/x')).toBeNull();
    expect(appRoute('javascript:alert(1)')).toBeNull();
  });

  it('moves the open app to Hoy', async () => {
    const browser = fakeBrowser();
    open('/ajustes');
    await screen.findByRole('heading', { name: 'Ajustes' });
    await browser.message({ type: 'open-app', url: `${window.location.origin}/` });
    await waitFor(() => expect(window.location.pathname).toBe('/'));
  });
});

describe('the push script of the service worker', () => {
  const scope = 'https://someone.github.io/BOARD-METAS/';
  type Handler = (event: unknown) => void;

  function worker(windows: { url: string; focus: () => unknown; postMessage: (m: unknown) => void }[] = []) {
    const handlers: Record<string, Handler> = {};
    const self = {
      registration: { scope, showNotification: vi.fn(async (_: string, __: NotificationOptions) => {}) },
      clients: { matchAll: vi.fn(async () => windows), openWindow: vi.fn(async (_: string) => {}) },
      addEventListener: (type: string, handler: Handler) => (handlers[type] = handler),
    };
    new Function('self', workerSource)(self);
    async function fire(type: string, event: Record<string, unknown>) {
      let work: unknown;
      handlers[type]!({ ...event, waitUntil: (promise: unknown) => (work = promise) });
      await work;
    }
    return {
      self,
      /** A reminder for this browser, in time. */
      own: async (payload: Record<string, unknown>) => {
        await storeId('device-1');
        await fire('push', {
          data: { json: () => ({ device: 'device-1', expires_at: '2027-03-10T13:00:00Z', ...payload }) },
        });
      },
      push: (payload: unknown) => fire('push', { data: { json: () => payload } }),
      click: (url: unknown) => fire('notificationclick', { notification: { close: vi.fn(), data: { url } } }),
      fire,
    };
  }

  it('shows the notification with an address inside the base path', async () => {
    const { self, own } = worker();
    await own({ title: 'Cierre', body: 'Falta uno', tag: 't', url: './' });
    expect(self.registration.showNotification).toHaveBeenCalledWith('Cierre', {
      body: 'Falta uno',
      tag: 't',
      icon: `${scope}icon-192.png`,
      lang: 'es',
      data: { url: scope },
    });
  });

  it.each(['https://example.com/', '//example.com', '/otra-app/', 'javascript:alert(1)', 7])(
    'replaces the address %s by the app itself',
    async (url) => {
      const { self, own, click } = worker();
      await own({ title: 'x', url });
      expect(self.registration.showNotification.mock.calls[0]![1].data).toEqual({ url: scope });
      await click(url);
      expect(self.clients.openWindow).toHaveBeenCalledWith(scope);
    },
  );

  it('opens the app for the empty address the server sends', async () => {
    const { self, click } = worker();
    await click('');
    expect(self.clients.openWindow).toHaveBeenCalledWith(scope);
  });

  const generic = {
    body: 'Abre la app para verlo.',
    tag: 'reminder',
    icon: `${scope}icon-192.png`,
    lang: 'es',
    data: { url: scope },
  };
  const secret = { title: 'Salud', body: 'Falta Correr', tag: 'closing-r', url: '' };
  const inTime = { device: 'device-1', expires_at: '2027-03-10T13:00:00Z' };

  it.each([
    ['for another record', { ...inTime, device: 'device-2' }, 'device-1'],
    ['with no record in it', { expires_at: inTime.expires_at }, 'device-1'],
    ['from the previous function, which sends neither', {}, 'device-1'],
    ['when nothing is stored', inTime, null],
    ['after its deadline', { ...inTime, expires_at: '2027-03-10T11:59:59Z' }, 'device-1'],
    ['with no deadline', { device: 'device-1' }, 'device-1'],
  ])('names nothing of the plan %s', async (_, fields, stored) => {
    const { self, push } = worker();
    if (stored) await storeId(stored);
    await push({ ...secret, ...fields });
    expect(self.registration.showNotification.mock.calls).toEqual([['Tienes un recordatorio', generic]]);
  });

  it('names nothing of the plan when the storage cannot be read', async () => {
    vi.stubGlobal('caches', { open: () => Promise.reject(new Error('blocked')) });
    const { self, push } = worker();
    await push({ ...secret, ...inTime });
    expect(self.registration.showNotification.mock.calls).toEqual([['Tienes un recordatorio', generic]]);
  });

  it('still shows something for an unreadable push', async () => {
    const { self, fire } = worker();
    await fire('push', { data: null });
    expect(self.registration.showNotification).toHaveBeenCalledTimes(1);
  });

  it('focuses the open app and tells it where to go', async () => {
    const client = { url: `${scope}premios`, focus: vi.fn(), postMessage: vi.fn() };
    const other = { url: 'https://someone.github.io/otra/', focus: vi.fn(), postMessage: vi.fn() };
    const { self, click } = worker([other, client]);
    await click(scope);
    expect(client.focus).toHaveBeenCalled();
    expect(client.postMessage).toHaveBeenCalledWith({ type: 'open-app', url: scope });
    expect(other.focus).not.toHaveBeenCalled();
    expect(self.clients.openWindow).not.toHaveBeenCalled();
  });
});

describe('whose reminders reach this device', () => {
  const apiOf = (db: FakeDb) => createPlanApi(db.client);
  const rowFor = (db: FakeDb, n: number) => db.rows('push_devices').find((d) => d.endpoint === endpoint(n))?.id;
  /** A device this account turned on before. */
  function turnedOn(owner: string | null = 'user-a') {
    const browser = fakeBrowser({ permission: 'granted' });
    browser.subscribed();
    if (owner) localStorage.setItem('mis-planes:reminders-device', owner);
    localStorage.setItem(WANTED, '1');
    const db = newDb();
    register(db, endpoint(1));
    return { browser, db, api: apiOf(db) };
  }
  /** Holds one call of a fake until the returned function is called. */
  function stall<T>(mock: { mockImplementationOnce: (f: () => Promise<T>) => unknown }, then: () => Promise<T>) {
    let go = () => {};
    const gate = new Promise<void>((resolve) => (go = resolve));
    mock.mockImplementationOnce(() => gate.then(then));
    return () => go();
  }

  it('stores the record for the worker, also for one turned on before this version', async () => {
    const { db, api } = turnedOn();
    await restoreDevice(api, 'user-a');
    expect(await storedId()).toBe(rowFor(db, 1));
    await restoreDevice(api, 'user-a');
    expect(await storedId()).toBe(rowFor(db, 1));
  });

  it('cancels a subscription of unknown owner that this account does not have', async () => {
    const { browser, db, api } = turnedOn(null);
    localStorage.removeItem(WANTED);
    db.rows('push_devices').length = 0;
    await storeId('of-someone-else');
    await restoreDevice(api, 'user-b');
    expect(browser.subscription()).toBeNull();
    expect(await storedId()).toBeNull();
  });

  it('keeps one of unknown owner that this account has, and stores its record', async () => {
    const { browser, db, api } = turnedOn(null);
    localStorage.removeItem(WANTED);
    await restoreDevice(api, 'user-a');
    expect(browser.subscription()?.endpoint).toBe(endpoint(1));
    expect(await storedId()).toBe(rowFor(db, 1));
  });

  it('shows nothing private while it cannot ask who owns it', async () => {
    const { db, api } = turnedOn(null);
    await storeId('of-someone-else');
    db.fail('select', 'push_devices');
    await restoreDevice(api, 'user-b');
    expect(await storedId()).toBeNull();
  });

  it('forgets the stored record before anything is asked of the server', async () => {
    const { api } = turnedOn();
    await restoreDevice(api, 'user-a');
    let seen: string | null = 'not asked';
    await forgetDevice({ removeDevice: async () => void (seen = await storedId()) }, 'user-a');
    expect(seen).toBeNull();
    expect(await storedId()).toBeNull();
  });

  it.each(['SIGNED_OUT', 'SIGNED_IN'] as const)('forgets it when %s arrives from another tab', async (event) => {
    fakeBrowser({ permission: 'granted' });
    localStorage.setItem('mis-planes:reminders-device', 'user-a');
    const { emit } = open('/ajustes');
    await deviceSwitch();
    await storeId('of-user-a');
    await act(async () => emit(event, event === 'SIGNED_IN' ? sessionFor('user-b') : null));
    await waitFor(async () => expect(await storedId()).toBeNull());
  });

  it('does not store a record registered while another tab signed out', async () => {
    const { browser, db, api } = turnedOn();
    db.hold('register_device');
    const restoring = restoreDevice(api, 'user-a');
    await waitFor(() => expect(browser.pushManager.subscribe).not.toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    await leaveDevice();
    db.release();
    await restoring;
    expect(await storedId()).toBeNull();
    expect(browser.subscription()).toBeNull();
  });

  it('lets the same account sign in again while the old cleanup is still under way', async () => {
    const { browser, db, api } = turnedOn();
    const old = browser.subscription()!;
    const finish = stall(old.unsubscribe, async () => true);
    const forgetting = forgetDevice({ removeDevice: () => new Promise(() => {}) }, 'user-a');
    await waitFor(() => expect(old.unsubscribe).toHaveBeenCalled());
    expect(await enableDevice(api, 'user-a')).toEqual({ ok: true });
    finish();
    await forgetting;
    expect(browser.subscription()?.endpoint).toBe(endpoint(2));
    expect(await storedId()).toBe(rowFor(db, 2));
    expect(localStorage.getItem('mis-planes:reminders-device')).toBe('user-a');
  }, 10_000);

  it('leaves the next account alone when the cleanup comes late', async () => {
    const { browser, db, api } = turnedOn();
    db.rows('push_devices').length = 0;
    const old = browser.subscription()!;
    const look = vi.spyOn(browser.pushManager, 'getSubscription');
    let finish = () => {};
    look.mockImplementationOnce(
      () => new Promise((resolve) => (finish = () => resolve(browser.subscription()))),
    );
    const removeDevice = vi.fn(async () => {});
    const forgetting = forgetDevice({ removeDevice }, 'user-a');
    await waitFor(() => expect(look).toHaveBeenCalled());
    expect(await enableDevice(api, 'user-b')).toEqual({ ok: true });
    finish();
    await forgetting;
    expect(old.unsubscribe).toHaveBeenCalled();
    expect(browser.subscription()?.endpoint).toBe(endpoint(2));
    expect(await storedId()).toBe(rowFor(db, 2));
    expect(localStorage.getItem('mis-planes:reminders-device')).toBe('user-b');
    expect(removeDevice).not.toHaveBeenCalled();
  });
});

describe('a partial or shared state', () => {
  const apiOf = (db: FakeDb) => createPlanApi(db.client);
  function listed(owner: string | null) {
    const browser = fakeBrowser({ permission: 'granted' });
    browser.subscribed();
    if (owner) localStorage.setItem('mis-planes:reminders-device', owner);
    const db = newDb();
    register(db, endpoint(1));
    return { browser, db, api: apiOf(db) };
  }

  it('recovers at the next opening from a registration that failed halfway', async () => {
    const { db, api } = listed(null);
    db.fail('rpc', 'register_device');
    await restoreDevice(api, 'user-a');
    expect(await storedId()).toBeNull();
    await restoreDevice(api, 'user-a');
    expect(await storedId()).toBe('device');
    expect(localStorage.getItem(WANTED)).toBe('1');
  });

  it('heals a missing record before the switch says on', async () => {
    const { db, api } = listed('user-a');
    localStorage.setItem(WANTED, '1');
    expect(await deviceState(api, 'user-a')).toBe('on');
    expect(await storedId()).toBe('device');
    expect(calls(db, 'register_device')).toHaveLength(1);
  });

  it('does not register again while signing out', async () => {
    const { db, api } = listed('user-a');
    let answer = () => {};
    const forgetting = forgetDevice({ removeDevice: () => new Promise<void>((resolve) => (answer = resolve)) }, 'user-a');
    await restoreDevice(api, 'user-a');
    await deviceState(api, 'user-a');
    expect(calls(db, 'register_device')).toHaveLength(0);
    answer();
    await forgetting;
  });

  it('drops the record of one account when another arrives, and keeps it for the same one', async () => {
    const { api } = listed('user-a');
    localStorage.setItem(WANTED, '1');
    await restoreDevice(api, 'user-a');
    noteAccount('user-a');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await storedId()).toBe('device');
    // Nobody is known as owner, as after a registration cancelled halfway or lost storage.
    localStorage.removeItem('mis-planes:reminders-device');
    noteAccount('user-b');
    await waitFor(async () => expect(await storedId()).toBeNull());
  });

  it('keeps the subscription another tab registered when this one is cancelled', async () => {
    const browser = fakeBrowser({ permission: 'granted' });
    localStorage.setItem(WANTED, '1');
    localStorage.setItem('mis-planes:reminders-device', 'user-a');
    const db = newDb();
    db.hold('register_device');
    const restoring = restoreDevice(apiOf(db), 'user-a');
    await waitFor(() => expect(browser.subscription()).not.toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 20));
    await leaveDevice();
    localStorage.setItem('mis-planes:reminders-taken', 'another tab');
    db.release();
    await restoring;
    expect(browser.subscription()).not.toBeNull();
  });
});

describe('what was saved in Ajustes', () => {
  it('is still shown after changing screen while the plan cannot be read', async () => {
    const browser = fakeBrowser();
    const { db, user } = open();
    const toggle = await screen.findByRole('switch', { name: /^Avisos de/ });
    db.fail('select', 'mandalas', undefined, 10);
    await user.click(toggle);
    await waitFor(() => expect(toggle).toBeEnabled());
    await browser.message({ type: 'open-app', url: '' });
    await waitFor(() => expect(screen.queryByRole('switch', { name: /^Avisos de/ })).not.toBeInTheDocument());
    await browser.message({ type: 'open-app', url: 'ajustes' });
    expect(await screen.findByRole('switch', { name: /^Avisos de/ })).toHaveAttribute('aria-checked', 'false');
  });

  it('is not overwritten by a tone read before it was saved', async () => {
    const { db, user } = open();
    const soft = await screen.findByRole('button', { name: /^Suave/ });
    await waitFor(() => expect(soft).toBeEnabled());
    db.holdReply('select', 'reminder_settings');
    await act(async () => void window.dispatchEvent(new Event('online')));
    await user.click(soft);
    await waitFor(() => expect(soft).toHaveAttribute('aria-pressed', 'true'));
    await act(async () => db.release());
    expect(soft).toHaveAttribute('aria-pressed', 'true');
  });

  // Keyboards report each digit: 22:01 is on the way to 22:15.
  it('does not save a time that is still being typed on a keyboard', async () => {
    const { db } = open();
    const time = await screen.findByLabelText(/^Cierre de la noche/);
    fireEvent.keyDown(time, { key: '1' });
    fireEvent.change(time, { target: { value: '22:01' } });
    await act(() => new Promise((resolve) => setTimeout(resolve, 1200)));
    expect(calls(db, 'mandalas')).toHaveLength(0);
    fireEvent.keyDown(time, { key: '5' });
    fireEvent.change(time, { target: { value: '22:15' } });
    fireEvent.keyDown(time, { key: 'Enter' });
    await waitFor(() => expect(db.rows('mandalas')[0]!.reminder_time).toBe('22:15'));
    expect(calls(db, 'mandalas')).toHaveLength(1);
  });

  it('saves a time chosen on the phone without leaving the field', async () => {
    const { db } = open();
    const time = await screen.findByLabelText(/^Cierre de la noche/);
    fireEvent.change(time, { target: { value: '22:15' } });
    await waitFor(() => expect(db.rows('mandalas')[0]!.reminder_time).toBe('22:15'));
  });
});

it('keeps the tone buttons out of the rules of other screens', async () => {
  const style = document.createElement('style');
  // The real stylesheet: an imported one arrives empty in tests.
  const fs = await vi.importActual<{ readFileSync: (path: string, encoding: 'utf8') => string }>('node:fs');
  style.textContent = fs.readFileSync('src/styles/plan.css', 'utf8');
  document.head.append(style);
  try {
    open();
    for (const button of await screen.findAllByRole('button', { name: /^(Suave|Duro|Sin piedad)/ })) {
      const lifted = [...style.sheet!.cssRules].filter(
        (rule) => rule instanceof CSSStyleRule && rule.style.position === 'absolute' && button.matches(rule.selectorText),
      );
      expect(lifted).toEqual([]);
    }
  } finally {
    style.remove();
  }
});
