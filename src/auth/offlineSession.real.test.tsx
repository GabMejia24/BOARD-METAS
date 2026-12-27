import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { consumeAuthLink } from '@/auth/authLink';
import { createSessionGuard } from '@/auth/sessionGuard';
import { authStorageKey } from '@/auth/storageKey';
import { createSupabaseClient } from '@/lib/supabase';

// The real client, a fake server and a network that can be cut. Time passes on a fake clock.

const URL_ = 'http://localhost:54321';
const STORAGE_KEY = authStorageKey(URL_);
const config = { ok: true, url: URL_, key: 'test-key' } as const;
const OLD_DATA = /Sin conexión\. Datos del/;
const base64url = (value: unknown) => btoa(JSON.stringify(value)).replace(/=+$/, '').replaceAll('+', '-').replaceAll('/', '_');
const jwt = `${base64url({ alg: 'HS256', typ: 'JWT' })}.${base64url({ sub: 'user-a', session_id: 'a', exp: 4102444800 })}.c2ln`;
const session = () => ({
  access_token: jwt,
  refresh_token: 'test-refresh-a',
  token_type: 'bearer',
  expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  user: { id: 'user-a', email: 'a@example.test', aud: 'authenticated' },
});
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const network = { up: true, refreshRejected: false, calls: [] as string[] };
const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const address = String(input);
  if (!network.up) throw new TypeError('Failed to fetch');
  network.calls.push(`${init?.method ?? 'GET'} ${address}`);
  if (address.includes('grant_type=refresh_token')) {
    return network.refreshRejected
      ? json({ error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token', code: 400 }, 400)
      : json(session());
  }
  if (address.includes('/logout')) return new Response(null, { status: 204 });
  if (address.includes('/rest/v1/')) {
    // As the database does without a session.
    if (new Headers(init?.headers).get('Authorization') !== `Bearer ${jwt}`) {
      return json({ code: '42501', message: 'permission denied' }, 401);
    }
    return json(address.includes('/vision') ? [{ body: 'Vivir con calma' }] : []);
  }
  return json({}, 404);
}) as typeof fetch;

function setOnline(value: boolean) {
  network.up = value;
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(value);
  window.dispatchEvent(new Event(value ? 'online' : 'offline'));
}

const clients: ReturnType<typeof createSupabaseClient>[] = [];

function open() {
  const link = consumeAuthLink(window);
  const sessions = createSessionGuard(localStorage, STORAGE_KEY);
  sessions.finishInterruptedSignOut();
  const client = createSupabaseClient(URL_, 'test-key', { storage: localStorage, fetch: fakeFetch });
  clients.push(client);
  render(<App config={config} client={client} link={link} sessions={sessions} />);
}

async function close() {
  cleanup();
  await Promise.all(clients.splice(0).map((client) => client.auth.stopAutoRefresh()));
}

const pass = (milliseconds: number) => act(() => vi.advanceTimersByTimeAsync(milliseconds));

/** Signed in and read once; then the app is closed and two hours go by. */
async function usedAndClosed() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(session()));
  open();
  await screen.findByRole('link', { name: /la guía/ });
  await close();
  await pass(2 * 3_600_000);
}

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, '', '/');
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date('2027-03-10T12:00:00Z'));
  vi.stubGlobal('BroadcastChannel', undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  Object.assign(network, { up: true, refreshRejected: false, calls: [] });
});

afterEach(async () => {
  await close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('opening without a connection with the access expired', () => {
  it('shows the app and the last reading, also after the client gives up refreshing', async () => {
    await usedAndClosed();
    setOnline(false);
    open();
    expect(screen.getByRole('navigation')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /la guía/ })).toBeInTheDocument();
    await pass(120_000);
    expect(screen.getByRole('navigation')).toBeInTheDocument();
    expect(screen.queryByLabelText('Correo')).not.toBeInTheDocument();
    expect(screen.queryByText('Cargando')).not.toBeInTheDocument();
    expect(screen.getByText(OLD_DATA)).toBeInTheDocument();
    expect(localStorage.getItem(STORAGE_KEY)).not.toBeNull();
  });

  it('does not hang on "Cargando" when the device believes it is online', async () => {
    await usedAndClosed();
    network.up = false;
    open();
    expect(screen.getByRole('navigation')).toBeInTheDocument();
    await pass(120_000);
    expect(screen.getByRole('navigation')).toBeInTheDocument();
    expect(screen.getByText(OLD_DATA)).toBeInTheDocument();
  });

  it('refreshes and reads again when the network is back', async () => {
    await usedAndClosed();
    setOnline(false);
    open();
    await pass(120_000);
    network.calls = [];
    setOnline(true);
    await pass(120_000);
    expect(network.calls.some((call) => call.includes('grant_type=refresh_token'))).toBe(true);
    expect(screen.queryByText(OLD_DATA)).not.toBeInTheDocument();
    expect(screen.getByRole('navigation')).toBeInTheDocument();
  });

  it('leaves once the server rejects the refresh', async () => {
    await usedAndClosed();
    setOnline(false);
    open();
    await pass(120_000);
    network.refreshRejected = true;
    setOnline(true);
    await pass(120_000);
    expect(screen.getByLabelText('Correo')).toBeInTheDocument();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('forgets the reading, but not the marks to send, when the session ends without signing out', async () => {
    await usedAndClosed();
    const plan = 'mis-planes:plan:user-a';
    const mark = 'mis-planes:mark:user-a:op-1';
    expect(localStorage.getItem(plan)).not.toBeNull();
    localStorage.setItem(
      mark,
      JSON.stringify({ op: 'op-1', actionId: 'h', date: '2027-01-02', marked: true, at: Date.now(), after: null, title: 'Leer', status: 'pending' }),
    );
    network.refreshRejected = true;
    setOnline(true);
    open();
    await pass(60_000);
    expect(screen.getByRole('button', { name: 'Entrar' })).toBeInTheDocument();
    expect(localStorage.getItem(plan)).toBeNull();
    expect(localStorage.getItem(mark)).not.toBeNull();
  });

  it('does not bring back a session that was signed out', async () => {
    await usedAndClosed();
    setOnline(false);
    open();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole('link', { name: 'Ajustes' }));
    await user.click(screen.getByRole('button', { name: 'Salir de la sesión' }));
    expect(await screen.findByLabelText('Correo')).toBeInTheDocument();
    await pass(120_000);
    await close();
    open();
    await pass(120_000);
    expect(screen.getByLabelText('Correo')).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(Object.keys(localStorage).filter((key) => key.includes('user-a'))).toEqual([]);
  });
});
