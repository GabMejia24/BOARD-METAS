import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { createMarkQueue } from '@/offline/queue';
import { createFakeAuth, session, sessionFor } from '@/test/fakeAuth';
import { createFakeDb, type FakeDb, seedPlan } from '@/test/fakeDb';

const SENT = 'Copia enviada a descargar. Comprueba que está en tus descargas.';
const config = { ok: true, url: 'https://example.supabase.co', key: 'test-key' } as const;

const activeDb = (plan = {}) =>
  createFakeDb({ ...seedPlan({ status: 'active', timezone: 'UTC', starts_on: '2027-01-01', ...plan }), habit_logs: [] });

let online = true;
function setOnline(value: boolean, db?: FakeDb) {
  online = value;
  if (db && !value) for (const table of ['vision', 'year_plans'] as const) db.fail('select', table);
  act(() => void window.dispatchEvent(new Event(value ? 'online' : 'offline')));
}

function open(db: FakeDb, path = '/', as = session) {
  window.history.replaceState(null, '', path);
  const fake = createFakeAuth(as, db);
  render(<App config={config} client={fake.client} />);
  return { ...fake, user: userEvent.setup() };
}

const habit = (name = 'Correr') => screen.findByRole('button', { name: new RegExp(`^${name}`) });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const sheet = () => within(screen.getByRole('dialog'));
const indicator = () => document.querySelector('.sync')!;
const sent = (db: FakeDb) => db.writes.filter((w) => w.target === 'sync_mark');
const read = () => waitFor(() => expect(localStorage.getItem('mis-planes:plan:user-a')).not.toBeNull());

beforeEach(() => {
  online = true;
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  // A Wednesday.
  vi.setSystemTime(new Date('2027-03-10T12:00:00Z'));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('marking without a connection', () => {
  it('keeps the mark across closing the app and sends it once when the network is back', async () => {
    const db = activeDb();
    const first = open(db);
    await habit();
    await read();
    setOnline(false);
    await first.user.click(await habit());
    expect(await habit()).toHaveAttribute('aria-pressed', 'true');
    expect(indicator()).toHaveTextContent('1 pendiente');
    expect(screen.getByRole('button', { name: '10 puntos, estimado' })).toBeInTheDocument();
    expect(sent(db)).toHaveLength(0);

    cleanup();
    db.fail('select', 'vision');
    db.fail('select', 'year_plans');
    open(db);
    expect(await habit()).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/Sin conexión\. Datos del 10 de marzo/)).toBeInTheDocument();
    expect(indicator()).toHaveTextContent('1 pendiente');

    vi.setSystemTime(new Date('2027-03-10T13:00:00Z'));
    setOnline(true);
    await waitFor(() => expect(indicator()).toHaveTextContent('Guardado'));
    expect(sent(db)).toHaveLength(1);
    expect(sent(db)[0]!.payload).toMatchObject({ p_date: '2027-03-10', p_marked: true, p_seconds_ago: 3600, p_after: null });
    expect(db.rows('habit_logs')).toHaveLength(1);
    expect(await screen.findByRole('button', { name: '10 puntos' })).toBeInTheDocument();
    expect(screen.queryByText(/Datos del/)).not.toBeInTheDocument();
  });

  it('opens the next day from the last reading, with that day to mark', async () => {
    const db = activeDb();
    open(db);
    await habit();
    await read();
    cleanup();
    setOnline(false);
    db.fail('select', 'vision');
    db.fail('select', 'year_plans');
    // Friday, a day of the habit.
    vi.setSystemTime(new Date('2027-03-12T08:00:00Z'));
    open(db);
    expect(await screen.findByRole('heading', { level: 1, name: /12 de marzo/ })).toBeInTheDocument();
    await userEvent.click(await habit());
    expect(indicator()).toHaveTextContent('1 pendiente');
    setOnline(true);
    await waitFor(() => expect(sent(db)).toHaveLength(1));
    expect(sent(db)[0]!.payload).toMatchObject({ p_date: '2027-03-12' });
  });

  it('keeps a refused mark in sight, with the reason, until "Entendido"', async () => {
    const db = activeDb();
    const { user } = open(db);
    await habit();
    db.fail('rpc', 'sync_mark', { code: 'P0001', message: 'habit_paused' });
    await user.click(await habit());
    await waitFor(() => expect(indicator()).toHaveTextContent('Requiere atención'));
    // Closing goes back to the indicator, not to the heading of the screen behind.
    await user.click(button('Requiere atención'));
    await user.click(sheet().getByRole('button', { name: 'Cerrar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    // Focus changes nothing in the page, which is all that waiting looks at here.
    await act(async () => {});
    expect(button('Requiere atención')).toHaveFocus();
    await user.click(screen.getByRole('link', { name: 'Ajustes' }));
    await user.click(button('Requiere atención'));
    expect(sheet().getByText(/No se guardó\. Este hábito está en pausa/)).toBeInTheDocument();
    expect(sheet().getByText('Marcar · Miércoles 10 de marzo')).toBeInTheDocument();
    await user.click(sheet().getByRole('button', { name: /^Entendido/ }));
    expect(sheet().getByText('Todo está guardado.')).toBeInTheDocument();
    await user.click(sheet().getByRole('button', { name: 'Cerrar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(indicator()).toBeEmptyDOMElement();
  });

  it('shows what the server says when another device touched it later', async () => {
    const db = activeDb();
    const { user } = open(db);
    await habit();
    db.fail('rpc', 'sync_mark', { code: '', message: 'timeout' });
    await user.click(await habit());
    // The first try has left and failed.
    await waitFor(() => expect(db.client.rpc).toHaveBeenCalledWith('sync_mark', expect.anything()));
    await act(async () => {});
    expect(indicator()).toHaveTextContent('1 pendiente');
    // Another device unmarks afterwards.
    vi.setSystemTime(new Date('2027-03-10T12:05:00Z'));
    await db.client.rpc('unmark_habit', { p_action: 'run', p_date: '2027-03-10' });
    vi.setSystemTime(new Date('2027-03-10T12:10:00Z'));
    // Sent with its real age, the tap is older than that.
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    await waitFor(() => expect(sent(db)).toHaveLength(1));
    // Its age when sent, not zero.
    expect((sent(db)[0]!.payload as { p_seconds_ago: number }).p_seconds_ago).toBeGreaterThanOrEqual(600);
    await waitFor(async () => expect(await habit()).toHaveAttribute('aria-pressed', 'false'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps the other changes waiting for a connection, without losing what was typed', async () => {
    const db = activeDb();
    const { user } = open(db, '/vision');
    const box = await screen.findByRole('textbox');
    await read();
    setOnline(false);
    await user.type(box, ' y salud');
    expect(box).toHaveValue('Vivir con calma y salud');
    expect(screen.getByText(/para guardarla necesitas conexión/)).toBeInTheDocument();
  });

  it('ignores a damaged or older copy on the device', async () => {
    for (const copy of ['{', JSON.stringify({ version: 0, savedAt: 1, data: {} }), JSON.stringify({ version: 1, savedAt: 1, data: {} })]) {
      localStorage.setItem('mis-planes:plan:user-a', copy);
      const db = activeDb();
      db.fail('select', 'vision');
      open(db);
      expect(await screen.findByText(/No se pudo cargar tu plan/)).toBeInTheDocument();
      cleanup();
    }
  });
});

describe('another tab', () => {
  it('reads again when the other one sent what this one showed, without going back meanwhile', async () => {
    const db = activeDb();
    open(db);
    await habit();
    await read();
    const other = createMarkQueue('user-a');
    const tell = () => act(() => void window.dispatchEvent(new StorageEvent('storage')));
    const { op } = other.add({ actionId: 'run', date: '2027-03-10', marked: true, title: 'Correr' });
    tell();
    expect(await habit()).toHaveAttribute('aria-pressed', 'true');

    // The other tab sends it, reads the plan and forgets it.
    await db.client.rpc('sync_mark', { p_op: op.op, p_action: 'run', p_date: '2027-03-10', p_marked: true, p_seconds_ago: 0, p_after: null });
    other.remove([op.op]);
    db.hold('year_plans');
    const reads = () => vi.mocked(db.client.from).mock.calls.filter(([table]) => table === 'year_plans').length;
    const before = reads();
    tell();
    // Nothing changes on screen while the read is out, so there is nothing to wait for but time.
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
    expect(reads()).toBeGreaterThan(before);
    expect(await habit()).toHaveAttribute('aria-pressed', 'true');
    await act(async () => db.release());
    await waitFor(() => expect(screen.getByRole('button', { name: '10 puntos' })).toBeInTheDocument());
    expect(await habit()).toHaveAttribute('aria-pressed', 'true');
    // Telling again changes nothing and reads nothing.
    const after = reads();
    tell();
    await act(async () => {});
    expect(reads()).toBe(after);
  });
});

describe('accounts and signing out', () => {
  async function withOnePending() {
    const db = activeDb();
    const app = open(db);
    await habit();
    await read();
    setOnline(false);
    await app.user.click(await habit());
    return app;
  }

  it('never shows nor sends what another account left', async () => {
    const { db } = await withOnePending();
    cleanup();
    setOnline(true);
    const other = activeDb();
    other.fail('select', 'vision');
    open(other, '/', sessionFor('user-b'));
    expect(await screen.findByText(/No se pudo cargar tu plan/)).toBeInTheDocument();
    expect(indicator()).toBeEmptyDOMElement();
    expect(sent(other)).toHaveLength(0);
    expect(sent(db)).toHaveLength(0);
  });

  it('asks before losing marks, and then leaves nothing of the account on the device', async () => {
    const { db, user, emit } = await withOnePending();
    await user.click(screen.getByRole('link', { name: 'Ajustes' }));
    await user.click(button('Salir de la sesión'));
    expect(await screen.findByRole('dialog')).toHaveTextContent('1 marca no se pudo enviar');
    await user.click(sheet().getByRole('button', { name: 'Quedarme' }));
    expect(Object.keys(localStorage).some((key) => key.startsWith('mis-planes:mark:user-a:'))).toBe(true);
    await user.click(button('Salir de la sesión'));
    await user.click(await screen.findByRole('button', { name: 'Salir y perderlas' }));
    await screen.findByLabelText('Contraseña');
    expect(Object.keys(localStorage).filter((key) => key.includes('user-a'))).toEqual([]);
    setOnline(true);
    await act(async () => emit('SIGNED_IN', session));
    await screen.findByRole('navigation');
    expect(sent(db)).toHaveLength(0);
  });

  it('sends them first when it can, and leaves without asking', async () => {
    const db = activeDb();
    const { user } = open(db);
    await habit();
    db.fail('rpc', 'sync_mark', { code: '', message: 'timeout' });
    await user.click(await habit());
    await user.click(screen.getByRole('link', { name: 'Ajustes' }));
    await user.click(button('Salir de la sesión'));
    await screen.findByLabelText('Contraseña');
    expect(db.rows('habit_logs')).toHaveLength(1);
  });
});

describe('the backup', () => {
  const download = () => {
    const files: { name: string; blob: Blob }[] = [];
    let blob: Blob;
    URL.createObjectURL = vi.fn((made: Blob) => ((blob = made), 'blob:copy'));
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      if (this.download) files.push({ name: this.download, blob });
    });
    return files;
  };

  it('downloads it from Ajustes and shows its date', async () => {
    const files = download();
    const db = activeDb();
    const { user } = open(db, '/ajustes');
    expect(await screen.findByText('Todavía no has hecho ninguna.')).toBeInTheDocument();
    expect(screen.getByText(/Contiene tus metas/)).toBeInTheDocument();
    await user.click(button('Descargar copia'));
    expect(await screen.findByText('Última copia: 10 de marzo de 2027.')).toBeInTheDocument();
    expect(files.map((f) => f.name)).toEqual(['mi-plan-2027-03-10.json']);
    expect(screen.getByText(SENT)).toBeInTheDocument();
    expect(JSON.parse(await files[0]!.blob.text())).toMatchObject({ format: 'mi-plan', version: 1 });
  });

  it('reminds after more than 30 days, and "Ahora no" quiets it for 7', async () => {
    const db = activeDb();
    const { user } = open(db);
    expect(await screen.findByText('Todavía no tienes una copia de seguridad.')).toBeInTheDocument();
    await user.click(button('Ahora no'));
    expect(screen.queryByText(/copia de seguridad\./)).not.toBeInTheDocument();
    cleanup();
    vi.setSystemTime(new Date('2027-03-16T12:00:00Z'));
    open(db);
    await habit('Correr').catch(() => {});
    expect(screen.queryByText(/copia de seguridad\./)).not.toBeInTheDocument();
  });

  it.each([
    ['2027-03-11', null, false],
    ['2027-01-31', null, false],
    ['2027-02-01', null, true],
    ['2027-03-10', '2027-02-08T12:00:00Z', false],
    ['2027-03-10', '2027-02-07T12:00:00Z', true],
  ])('on %s with the last copy at %s reminds: %s', async (today, last, reminds) => {
    vi.setSystemTime(new Date(`${today}T12:00:00Z`));
    const db = activeDb(today === '2027-03-11' ? { starts_on: '2027-03-01' } : {});
    db.settings.lastBackup = last;
    open(db);
    await screen.findByRole('heading', { level: 1 });
    await read();
    await act(async () => {});
    expect(screen.queryByRole('button', { name: 'Descargar' }) !== null).toBe(reminds);
  });
});

describe('closing the year', () => {
  it('waits for the marks of this device and offers the copy', async () => {
    vi.setSystemTime(new Date('2027-01-05T12:00:00Z'));
    const db = activeDb();
    localStorage.setItem(
      'mis-planes:mark:user-a:x',
      JSON.stringify({ op: 'x', actionId: 'run', date: '2027-01-05', marked: true, at: Date.now(), after: null, title: 'Correr', status: 'rejected', reason: 'day_not_open' }),
    );
    vi.setSystemTime(new Date('2028-01-03T12:00:00Z'));
    const { user } = open(db, '/anos');
    await user.click(await screen.findByRole('button', { name: /Cerrar 2027/ }));
    expect(await screen.findByText(/1 marca que no se guardó/)).toBeInTheDocument();
    expect(sheet().getByRole('button', { name: 'Descargar copia' })).toBeInTheDocument();
    expect(sheet().getByRole('button', { name: /para siempre/ })).toBeDisabled();
  });

  it.each([
    ['pending', /1 marca sin enviar/],
    ['rejected', /1 marca que no se guardó/],
  ])('looks at the device again before closing, with a %s mark the screen has not seen', async (status, words) => {
    vi.setSystemTime(new Date('2028-01-03T12:00:00Z'));
    const db = activeDb();
    const { user } = open(db, '/anos');
    await user.click(await screen.findByRole('button', { name: /Cerrar 2027/ }));
    const confirm = await waitFor(() => {
      const found = sheet().getByRole('button', { name: /para siempre/ });
      expect(found).toBeEnabled();
      return found;
    });
    db.fail('rpc', 'sync_mark', { code: '', message: 'timeout' }, 5);
    // Another tab's, with no event yet: the button still looks usable.
    localStorage.setItem(
      'mis-planes:mark:user-a:x',
      JSON.stringify({ op: 'x', actionId: 'run', date: '2027-12-31', marked: true, at: Date.now(), after: null, title: 'Correr', status }),
    );
    await user.click(confirm);
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(db.writes.filter((w) => w.target === 'close_year')).toEqual([]);
    expect(confirm).toBeDisabled();
  });

  it('says the copy was sent to download, not that it is there', async () => {
    vi.setSystemTime(new Date('2028-01-03T12:00:00Z'));
    URL.createObjectURL = vi.fn(() => 'blob:copy');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const { user } = open(activeDb(), '/anos');
    await user.click(await screen.findByRole('button', { name: /Cerrar 2027/ }));
    await user.click(sheet().getByRole('button', { name: 'Descargar copia' }));
    expect(await screen.findByText(SENT)).toBeInTheDocument();
  });
});

describe('a completed area', () => {
  it('lights its seals up once, and not where less motion is asked', async () => {
    Element.prototype.animate ??= (() => {}) as unknown as typeof Element.prototype.animate;
    const complete = () => {
      const db = activeDb();
      db.settings.adjust = (p) => (p.areas[0]!.complete = true);
      return db;
    };
    open(complete(), '/mandala/1');
    await screen.findAllByRole('button', { name: 'Área Salud, completa' });
    await waitFor(() => expect(document.querySelector('.block.lighting')).not.toBeNull());
    cleanup();
    open(complete(), '/mandala/1');
    await screen.findAllByRole('button', { name: 'Área Salud, completa' });
    await act(async () => {});
    expect(document.querySelector('.block.lighting')).toBeNull();
    cleanup();
    localStorage.clear();
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    open(complete(), '/mandala/1');
    await screen.findAllByRole('button', { name: 'Área Salud, completa' });
    await act(async () => {});
    expect(document.querySelector('.block.lighting')).toBeNull();
  });
});
