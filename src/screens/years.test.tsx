import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { createFakeAuth, session } from '@/test/fakeAuth';
import { createFakeDb, type FakeDb, seedPlan } from '@/test/fakeDb';

const config = { ok: true, url: 'https://example.supabase.co', key: 'test-key' } as const;

/** 40 marks, so 400 points. */
function activeDb(plan: Record<string, unknown> = {}) {
  return createFakeDb({
    ...seedPlan({ status: 'active', timezone: 'UTC', starts_on: '2027-01-01', ...plan }),
    habit_logs: Array.from({ length: 40 }, (_, i) => ({ plan_id: 'plan', action_id: 'run', day: `old-${i}` })),
  });
}

function open(db: FakeDb = activeDb(), path = '/anos') {
  window.history.replaceState(null, '', path);
  const fake = createFakeAuth(session, db);
  render(<App config={config} client={fake.client} />);
  return { db, user: userEvent.setup() };
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const findButton = (name: string | RegExp) => screen.findByRole('button', { name });
const sheet = () => within(screen.getByRole('dialog'));
const noSheet = () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
const closes = (db: FakeDb) => db.writes.filter((w) => w.target === 'close_year');
const forever = () => sheet().getByRole('button', { name: 'Cerrar 2027 para siempre' });
const box = () => screen.findByRole('textbox', { name: 'Tu visión' });

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(new Date('2028-01-02T12:00:00Z'));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('my years', () => {
  it('shows the summary and from when it can be closed', async () => {
    vi.setSystemTime(new Date('2028-01-01T12:00:00Z'));
    open();
    expect(await screen.findByText('Podrás cerrarlo desde el 2 de enero de 2028.')).toBeInTheDocument();
    expect(screen.getByText('Puntos ganados').nextSibling).toHaveTextContent('400');
    expect(screen.queryByRole('button', { name: 'Cerrar 2027' })).not.toBeInTheDocument();
    expect(screen.getByText('2031')).toBeInTheDocument();
  });

  it.each([
    ['before the year starts', '2026-12-28T12:00:00Z', {}],
    ['in preparation', '2027-03-10T12:00:00Z', { status: 'preparation', timezone: null, starts_on: null }],
  ])('has no summary %s', async (_, at, plan) => {
    vi.setSystemTime(new Date(at));
    open(activeDb(plan));
    expect(await screen.findByRole('link', { name: /Vivir con calma/ })).toHaveAttribute('href', '/vision');
    expect(screen.queryByRole('heading', { name: 'Tu 2027' })).not.toBeInTheDocument();
  });

  it('offers to try the summary again', async () => {
    const db = activeDb();
    db.fail('rpc', 'year_summary');
    const { user } = open(db);
    await user.click(await findButton('Volver a intentar'));
    expect(await findButton('Cerrar 2027')).toBeInTheDocument();
  });
});

describe('closing the year', () => {
  it('warns, closes and leaves the summary fixed', async () => {
    const { db, user } = open();
    await user.click(await findButton('Cerrar 2027'));
    expect(sheet().getByText(/400 puntos sin canjear/)).toBeInTheDocument();
    expect(sheet().getByRole('link', { name: 'Ir a Premios' })).toHaveAttribute('href', '/premios');
    expect(sheet().getByText(/Es definitivo/)).toBeInTheDocument();
    expect(sheet().getByText(/otro dispositivo/)).toBeInTheDocument();
    await waitFor(() => expect(forever()).toBeEnabled());
    await user.click(forever());
    await noSheet();
    expect(await screen.findByText('2028 empezará vacío cuando actualicemos la app.')).toBeInTheDocument();
    expect(screen.getByText('Año cerrado')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cerrar 2027' })).not.toBeInTheDocument();
    expect(screen.getByText('Puntos sin canjear').nextSibling).toHaveTextContent('400');
    expect(closes(db)).toHaveLength(1);
  });

  it('shows the new balance and asks again when it changed', async () => {
    const { db, user } = open();
    await user.click(await findButton('Cerrar 2027'));
    await waitFor(() => expect(forever()).toBeEnabled());
    db.rows('habit_logs').splice(0, 10);
    await user.click(forever());
    expect(await sheet().findByText(/ahora son 300\. Confirma otra vez/)).toBeInTheDocument();
    expect(db.rows('year_plans')[0]!.status).toBe('active');
    await user.click(forever());
    await noSheet();
    expect(closes(db).at(-1)!.payload).toEqual({ p_plan: 'plan', p_expected_balance: 300 });
    expect(db.rows('year_plans')[0]!.status).toBe('closed');
  });

  it('stays open and explains a failure', async () => {
    const { db, user } = open();
    await user.click(await findButton('Cerrar 2027'));
    await waitFor(() => expect(forever()).toBeEnabled());
    db.fail('rpc', 'close_year');
    await user.click(forever());
    expect(await sheet().findByRole('alert')).toHaveTextContent('Necesitas conexión');
  });

  it('goes away when the year was closed elsewhere', async () => {
    const { db, user } = open();
    await user.click(await findButton('Cerrar 2027'));
    db.rows('year_plans')[0]!.status = 'closed';
    await act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await noSheet();
    expect(screen.getByText('Año cerrado')).toBeInTheDocument();
  });
});

describe('today', () => {
  const link = () => screen.queryByRole('link', { name: 'Ya puedes cerrar 2027' });

  it('links to closing from January 2', async () => {
    open(activeDb(), '/');
    expect(await screen.findByRole('link', { name: 'Ya puedes cerrar 2027' })).toHaveAttribute('href', '/anos');
  });

  it('does not on January 1', async () => {
    vi.setSystemTime(new Date('2028-01-01T12:00:00Z'));
    open(activeDb(), '/');
    await screen.findByText(/2027 terminó|Toca|Ayer/);
    expect(link()).not.toBeInTheDocument();
  });
});

describe('vision', () => {
  const saved = (db: FakeDb) => db.rows('vision')[0]!.body;

  it('is edited with the year closed, sending only a change', async () => {
    const { db, user } = open(activeDb({ status: 'closed' }), '/vision');
    expect(await box()).toHaveValue('Vivir con calma');
    await user.click(button('Guardar visión'));
    expect(screen.getByText('No hay cambios por guardar.')).toBeInTheDocument();
    expect(db.writes).toEqual([]);
    await user.type(await box(), ' y salud');
    await user.click(button('Guardar visión'));
    expect(await screen.findByText('Visión guardada.')).toBeInTheDocument();
    expect(saved(db)).toBe('Vivir con calma y salud');
    expect(await box()).toHaveValue('Vivir con calma y salud');
  });

  it('keeps what was typed after a failure and after leaving', async () => {
    const { db, user } = open(activeDb(), '/vision');
    await user.type(await box(), ' siempre');
    db.fail('upsert', 'vision');
    await user.click(button('Guardar visión'));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Ir a Mis años' }));
    await user.click(await screen.findByRole('link', { name: /Vivir con calma/ }));
    expect(await box()).toHaveValue('Vivir con calma siempre');
  });

  it('opens from the detail of the goal', async () => {
    vi.setSystemTime(new Date('2027-03-10T12:00:00Z'));
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('min-width'),
      addEventListener() {},
      removeEventListener() {},
    }));
    const { user } = open(activeDb(), '/mandala');
    await user.click(await screen.findByRole('link', { name: 'Abrir mi visión' }));
    expect(await box()).toBeInTheDocument();
  });
});
