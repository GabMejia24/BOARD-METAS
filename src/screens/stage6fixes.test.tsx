import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { createFakeAuth, session } from '@/test/fakeAuth';
import { createFakeDb, type FakeDb, seedPlan } from '@/test/fakeDb';

const config = { ok: true, url: 'https://example.supabase.co', key: 'test-key' } as const;

function activeDb(plan: Record<string, unknown> = {}) {
  return createFakeDb({
    ...seedPlan({ status: 'active', timezone: 'UTC', starts_on: '2027-01-01', ...plan }),
    habit_logs: Array.from({ length: 40 }, (_, i) => ({ plan_id: 'plan', action_id: 'run', day: `old-${i}` })),
  });
}

function open(path: string, db: FakeDb = activeDb(), state: unknown = null) {
  window.history.replaceState(state, '', path);
  const fake = createFakeAuth(session, db);
  render(<App config={config} client={fake.client} />);
  return { db, user: userEvent.setup() };
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const findButton = (name: string | RegExp) => screen.findByRole('button', { name });
const sheet = () => within(screen.getByRole('dialog'));
const noSheet = () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
const link = (name: string | RegExp) => screen.getByRole('link', { name });
const findBox = (name: string) => screen.findByRole('textbox', { name });
const forever = () => sheet().getByRole('button', { name: /^(Cerrar 2027 para siempre|Cerrando)$/ });
const comeBack = () => act(() => void document.dispatchEvent(new Event('visibilitychange')));
const yearsLink = () => link('Mis años, ahora 2027');
const at = (when: string) => vi.setSystemTime(new Date(when));
const wide = () =>
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('min-width'),
    addEventListener() {},
    removeEventListener() {},
  }));

async function write(user: ReturnType<typeof userEvent.setup>, box: HTMLElement, text: string) {
  await user.clear(box);
  if (text) await user.type(box, text);
}

/** Holds the first request matched, so that a later one could overtake it. */
function delayFirst(db: FakeDb, matches: (target: string) => boolean, method: 'rpc' | 'upsert') {
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  let first = true;
  if (method === 'rpc') {
    const rpc = db.client.rpc as unknown as ReturnType<typeof vi.fn>;
    const real = rpc.getMockImplementation() as (name: string, args: unknown) => Promise<unknown>;
    rpc.mockImplementation((name: string, args: unknown) => {
      if (!matches(name) || !first) return real(name, args);
      first = false;
      return gate.then(() => real(name, args));
    });
  } else {
    const from = db.client.from as unknown as ReturnType<typeof vi.fn>;
    const real = from.getMockImplementation() as (table: string) => any;
    from.mockImplementation((table: string) => {
      const builder = real(table);
      if (!matches(table)) return builder;
      const upsert = builder.upsert;
      builder.upsert = (row: unknown) => {
        upsert(row);
        if (first) {
          first = false;
          const then = builder.then;
          builder.then = (resolve: any, reject: any) => gate.then(() => new Promise(then)).then(resolve, reject);
        }
        return builder;
      };
      return builder;
    });
  }
  return () => act(async () => release());
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  at('2028-01-02T12:00:00Z');
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('closing with answers not saved', () => {
  async function writeAndOpenSheet() {
    const opened = open('/revision');
    await opened.user.type(await findBox('¿Qué funcionó?'), 'Caminar');
    await opened.user.click(yearsLink());
    await opened.user.click(await findButton('Cerrar 2027'));
    return opened;
  }

  it('says which week, links to it and does not close until it is saved', async () => {
    const { db, user } = await writeAndOpenSheet();
    expect(await sheet().findByText(/respuestas sin guardar de la semana del 27 de diciembre/)).toBeInTheDocument();
    expect(forever()).toBeDisabled();
    const week = sheet().getByRole('link', { name: 'Ir a la semana del 27 de diciembre' });
    expect(week).toHaveAttribute('href', '/revision?semana=2027-12-27');
    await user.click(week);
    expect(await findBox('¿Qué funcionó?')).toHaveValue('Caminar');
    await user.click(button('Guardar revisión'));
    await screen.findByText('Revisión guardada.');
    await user.click(yearsLink());
    await user.click(await findButton('Cerrar 2027'));
    await waitFor(() => expect(forever()).toBeEnabled());
    expect(sheet().queryByText(/sin guardar de la semana/)).not.toBeInTheDocument();
    expect(db.rows('week_reviews')[0]).toMatchObject({ worked: 'Caminar' });
  });

  it('is enough to erase them', async () => {
    const { user } = await writeAndOpenSheet();
    await user.click(await sheet().findByRole('link', { name: /Ir a la semana/ }));
    await user.clear(await findBox('¿Qué funcionó?'));
    await user.click(yearsLink());
    await user.click(await findButton('Cerrar 2027'));
    await waitFor(() => expect(forever()).toBeEnabled());
  });
});

describe('confirming the close', () => {
  async function openSheet() {
    const opened = open('/anos');
    await opened.user.click(await findButton('Cerrar 2027'));
    await waitFor(() => expect(forever()).toBeEnabled());
    return opened;
  }

  it('waits for the figures of the last reading', async () => {
    const { db } = await openSheet();
    db.hold('year_summary');
    await comeBack();
    await waitFor(() => expect(forever()).toBeDisabled());
    await act(async () => db.release());
    await waitFor(() => expect(forever()).toBeEnabled());
  });

  it('is not offered when the figures failed', async () => {
    const { db, user } = await openSheet();
    db.fail('rpc', 'year_summary', { code: '', message: 'Failed to fetch' }, 2);
    await comeBack();
    await waitFor(() => expect(forever()).toBeDisabled());
    await user.click(sheet().getByRole('button', { name: 'Volver a intentar' }));
    await waitFor(() => expect(forever()).toBeEnabled());
  });

  it('shows and confirms one balance', async () => {
    const db = activeDb();
    db.settings.adjustYear = (summary) => (summary.balance = 390);
    const { user } = open('/anos', db);
    await user.click(await findButton('Cerrar 2027'));
    expect(await sheet().findByText(/390 puntos sin canjear/)).toBeInTheDocument();
    expect(sheet().queryByText(/400 puntos sin canjear/)).not.toBeInTheDocument();
    await user.click(forever());
    await waitFor(() =>
      expect(db.writes.find((w) => w.target === 'close_year')?.payload).toEqual({
        p_plan: 'plan',
        p_expected_balance: 390,
      }),
    );
  });

  it('stops offering it once accepted, even if reading again fails', async () => {
    const { db, user } = await openSheet();
    db.fail('rpc', 'plan_progress');
    await user.click(forever());
    await noSheet();
    expect(await screen.findByText('Año cerrado')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cerrar 2027' })).not.toBeInTheDocument();
  });
});

describe.each([
  ['Revisión', '/revision', '¿Qué funcionó?', 'Guardar revisión', 'Revisión guardada.'],
  ['Visión', '/vision', 'Tu visión', 'Guardar visión', 'Visión guardada.'],
])('writing while saving in %s', (name, path, label, saveName, done) => {
  const vision = name === 'Visión';
  const savedText = (db: FakeDb) => (vision ? db.rows('vision')[0]!.body : db.rows('week_reviews')[0]?.worked);
  function db(text: string) {
    const made = activeDb();
    made.rows('vision')[0]!.body = text;
    made.rows('week_reviews').push({ plan_id: 'plan', week_start: '2027-12-27', worked: text, hindered: '', adjust: '' });
    return made;
  }

  it.each([
    ['the text there was', 'Caminar', 'Caminar'],
    ['nothing', '', ''],
  ])('keeps as pending %s', async (_, before, back) => {
    const made = db(before);
    const { user } = open(path, made);
    await write(user, await findBox(label), 'Correr');
    made.hold(vision ? 'vision' : 'save_review');
    await user.click(button(saveName));
    await write(user, await findBox(label), back);
    await act(async () => made.release());
    await screen.findByText(done);
    await findButton(saveName);
    expect(savedText(made)).toBe('Correr');
    expect(await findBox(label)).toHaveValue(back);
    await user.click(button(saveName));
    await waitFor(() => expect(savedText(made)).toBe(back));
  });

  it('sends two saves of different visits in the order asked', async () => {
    const made = db('');
    const release = delayFirst(made, (t) => t === (vision ? 'vision' : 'save_review'), vision ? 'upsert' : 'rpc');
    const { user } = open(path, made);
    await user.type(await findBox(label), 'Uno');
    await user.click(button(saveName));
    await user.click(link('Premios'));
    await screen.findByRole('heading', { level: 1, name: 'Premios' });
    if (vision) {
      await user.click(yearsLink());
      await user.click(await screen.findByRole('link', { name: /Leer y editar|Escribirla/ }));
    } else await user.click(link('Revisión'));
    await user.type(await findBox(label), ' Dos');
    await user.click(button(saveName));
    await release();
    await waitFor(() => expect(savedText(made)).toBe('Uno Dos'));
    await findButton(saveName);
    expect(await findBox(label)).toHaveValue('Uno Dos');
    await user.click(button(saveName));
    expect(await screen.findByText('No hay cambios por guardar.')).toBeInTheDocument();
    expect(savedText(made)).toBe('Uno Dos');
  });
});

describe('a refresh that fails', () => {
  it('says so over the week on screen and keeps what was written', async () => {
    const { db, user } = open('/revision');
    await user.type(await findBox('¿Qué funcionó?'), 'Caminar');
    db.fail('rpc', 'week_review');
    await comeBack();
    expect(await screen.findByText(/No se pudo actualizar esta semana/)).toBeInTheDocument();
    expect(await findBox('¿Qué funcionó?')).toHaveValue('Caminar');
    await user.click(button('Volver a intentar'));
    await waitFor(() => expect(screen.queryByText(/No se pudo actualizar esta semana/)).not.toBeInTheDocument());
    expect(await findBox('¿Qué funcionó?')).toHaveValue('Caminar');
  });

  it('says so over the summary of the year', async () => {
    const { db, user } = open('/anos');
    await findButton('Cerrar 2027');
    db.fail('rpc', 'year_summary');
    await comeBack();
    expect(await screen.findByText(/No se pudo actualizar el resumen/)).toBeInTheDocument();
    expect(screen.getByText('Puntos ganados')).toBeInTheDocument();
    await user.click(button('Volver a intentar'));
    await waitFor(() => expect(screen.queryByText(/No se pudo actualizar el resumen/)).not.toBeInTheDocument());
  });
});

describe('the vision saved elsewhere', () => {
  it('drops the older draft of its page when saved from the goal', async () => {
    at('2027-03-10T12:00:00Z');
    wide();
    const { db, user } = open('/vision');
    await user.type(await findBox('Tu visión'), ' borrador');
    await user.click(link('Mandala'));
    await user.click(await findButton('Editar meta y visión'));
    const box = sheet().getByRole('textbox', { name: /Dónde quieres estar/ });
    await write(user, box, 'La nueva');
    await user.click(sheet().getByRole('button', { name: 'Guardar' }));
    await noSheet();
    await user.click(await screen.findByRole('link', { name: 'Abrir mi visión' }));
    expect(await findBox('Tu visión')).toHaveValue('La nueva');
    expect(db.rows('vision')[0]!.body).toBe('La nueva');
  });
});

describe('easier', () => {
  const hard = () => {
    const db = activeDb();
    db.settings.adjustWeek = (week) => (week.hardest = 'run');
    return db;
  };

  it('is not offered when no Monday is left for it', async () => {
    at('2027-12-29T12:00:00Z');
    open('/revision', hard());
    expect(await findButton('Mantener')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Más fácil' })).not.toBeInTheDocument();
  });

  it('drops the last day of the week missed, however the days are saved', async () => {
    at('2027-03-10T12:00:00Z');
    const db = hard();
    db.rows('habit_schedules')[0]!.weekdays = [5, 3, 1];
    const { user } = open('/revision', db);
    await user.click(await findButton('Más fácil'));
    const pressed = (name: string) => sheet().getByRole('button', { name }).getAttribute('aria-pressed');
    expect([pressed('Lunes'), pressed('Miércoles'), pressed('Viernes')]).toEqual(['true', 'true', 'false']);
  });
});

describe('a closing sheet left in the history', () => {
  const left = { usr: { sheet: { type: 'closeYear' } }, key: 'left', idx: 0 };

  it.each([
    ['without a plan', () => createFakeDb({})],
    ['with a plan in preparation', () => activeDb({ status: 'preparation', timezone: null, starts_on: null })],
    ['with the year closed', () => activeDb({ status: 'closed' })],
  ])('is not opened %s', async (_, db) => {
    const back = vi.spyOn(window.history, 'go');
    open('/anos', db(), left);
    expect(await screen.findByRole('link', { name: /Leer y editar|Escribirla/ })).toBeInTheDocument();
    await act(async () => {});
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(back).not.toHaveBeenCalled();
    back.mockRestore();
  });
});
