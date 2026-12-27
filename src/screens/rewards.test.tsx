import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { createPlanApi } from '@/plan/api';
import { createFakeAuth, session } from '@/test/fakeAuth';
import { createFakeDb, type FakeDb, seedPlan } from '@/test/fakeDb';

const config = { ok: true, url: 'https://example.supabase.co', key: 'test-key' } as const;

/** 40 marks, so 400 points: enough for one coffee (300) and not for the trip. */
function activeDb(plan: Record<string, unknown> = {}) {
  const seed = seedPlan({ status: 'active', timezone: 'UTC', starts_on: '2027-01-01', ...plan });
  seed.rewards!.push({ ...seed.rewards![0]!, id: 'trip', name: 'Un viaje', icon: 'maleta', cost: 1500 });
  return createFakeDb({
    ...seed,
    habit_logs: Array.from({ length: 40 }, (_, i) => ({ plan_id: 'plan', action_id: 'run', day: `old-${i}` })),
  });
}

function open(db: FakeDb = activeDb(), path = '/premios') {
  window.history.replaceState(null, '', path);
  const fake = createFakeAuth(session, db);
  render(<App config={config} client={fake.client} />);
  return { db, user: userEvent.setup() };
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const findButton = (name: string | RegExp) => screen.findByRole('button', { name });
const sheet = () => within(screen.getByRole('dialog'));
const noSheet = () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
/** Every request sent, the failed ones included. */
const redeems = (db: FakeDb) =>
  vi.mocked(db.client.rpc as unknown as (name: string, args: { p_request: string }) => unknown)
    .mock.calls.filter(([name]) => name === 'redeem_reward')
    .map(([, args]) => args);
const redeemedList = () => screen.queryByRole('heading', { name: 'Ya canjeaste' });
const balance = () => button(/punto/).getAttribute('aria-label');

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(new Date('2027-03-10T12:00:00Z'));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('reads redemptions newest first, so a long history never hides today', async () => {
  const db = activeDb();
  const row = (id: string, redeemed_at: string) => ({ id, plan_id: 'plan', reward_id: 'trip', reward_name: 'x', cost: 1, redeemed_at });
  db.rows('redemptions').push(
    row('a', '2027-03-09T10:00:00Z'),
    row('b', '2027-03-10T10:00:00Z'),
    row('c', '2027-03-10T10:00:00Z'),
  );
  const { redemptions } = await createPlanApi(db.client).load(2027);
  expect(redemptions.map((r) => r.id)).toEqual(['c', 'b', 'a']);
});

describe('vouchers', () => {
  it('shows the balance, what is missing and the weeks, cheapest first', async () => {
    open();
    expect(await findButton('400 puntos')).toBeInTheDocument();
    const vouchers = screen.getAllByRole('listitem');
    expect(vouchers[0]).toHaveTextContent('Un café favorito');
    expect(vouchers[1]).toHaveTextContent('Un viaje');
    expect(await screen.findByText('Te faltan 1.100 puntos, unas 11 semanas')).toBeInTheDocument();
    expect(button('Canjear Un café favorito')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Canjear Un viaje' })).not.toBeInTheDocument();
  });

  it('says when the weeks assume everything is done, and says none without a pace', async () => {
    const db = activeDb();
    db.settings.pace = { weekly: 1100, basis: 'planned' };
    open(db);
    expect(await screen.findByText('Te faltan 1.100 puntos, más o menos 1 semana si cumples todo')).toBeInTheDocument();
  });

  it('calculates no weeks with an average of zero', async () => {
    const db = activeDb();
    db.settings.pace = { weekly: 0, basis: 'recent' };
    open(db);
    expect(await screen.findByText('Te faltan 1.100 puntos')).toBeInTheDocument();
  });

  it('opens the points history from the balance', async () => {
    const { user } = open();
    await user.click(await findButton('400 puntos'));
    expect(sheet().getByRole('heading', { name: 'Tus puntos' })).toBeInTheDocument();
  });
});

describe('redeeming', () => {
  it('confirms with what will be left and is not done until the server answers', async () => {
    const { db, user } = open();
    await user.click(await findButton('Canjear Un café favorito'));
    expect(sheet().getByText('Te quedarán 100 puntos.')).toBeInTheDocument();
    db.hold('redeem_reward');
    await user.click(sheet().getByRole('button', { name: 'Canjear' }));
    expect(sheet().getByRole('button', { name: 'Canjeando' })).toBeDisabled();
    expect(redeemedList()).not.toBeInTheDocument();
    await act(async () => db.release());
    await noSheet();
    expect(await screen.findByText('Un café favorito es tuyo. Disfrútalo.')).toBeInTheDocument();
    expect(redeemedList()).toBeInTheDocument();
    expect(document.querySelector('.voucher.redeemed .stamping')).not.toBeNull();
    await waitFor(() => expect(balance()).toBe('100 puntos'));
    expect(db.rows('redemptions')).toHaveLength(1);
  });

  it('retries with the same request after an unclear failure, also after closing', async () => {
    const { db, user } = open();
    await user.click(await findButton('Canjear Un café favorito'));
    db.fail('rpc', 'redeem_reward');
    await user.click(sheet().getByRole('button', { name: 'Canjear' }));
    expect(await sheet().findByRole('alert')).toHaveTextContent('no se cobrará dos veces');
    await user.click(sheet().getByRole('button', { name: 'Ahora no' }));
    await noSheet();
    await user.click(button('Canjear Un café favorito'));
    await user.click(sheet().getByRole('button', { name: 'Canjear' }));
    await noSheet();
    const [first, second] = redeems(db);
    expect(second!.p_request).toBe(first!.p_request);
    expect(db.rows('redemptions')).toHaveLength(1);
  });

  it('shows it done when the answer was lost but the redemption is there', async () => {
    const { db, user } = open();
    await user.click(await findButton('Canjear Un café favorito'));
    const rpc = db.client.rpc as unknown as ReturnType<typeof vi.fn>;
    const real = rpc.getMockImplementation() as (name: string, args: unknown) => Promise<unknown>;
    rpc.mockImplementation(async (name: string, args: unknown) => {
      const answer = await real(name, args);
      return name === 'redeem_reward' ? { data: null, error: { code: '', message: 'TypeError: Failed to fetch' } } : answer;
    });
    await user.click(sheet().getByRole('button', { name: 'Canjear' }));
    await noSheet();
    expect(db.rows('redemptions')).toHaveLength(1);
    expect(redeemedList()).toBeInTheDocument();
  });

  it('uses a new request for the next confirmation', async () => {
    const db = activeDb();
    db.rows('habit_logs').push(...Array.from({ length: 30 }, (_, i) => ({ plan_id: 'plan', action_id: 'run', day: `more-${i}` })));
    const { user } = open(db);
    for (let i = 0; i < 2; i++) {
      await user.click(await findButton('Canjear Un café favorito'));
      await user.click(sheet().getByRole('button', { name: 'Canjear' }));
      await noSheet();
    }
    const [first, second] = redeems(db);
    expect(second!.p_request).not.toBe(first!.p_request);
    expect(db.rows('redemptions')).toHaveLength(2);
  });

  it('shows the confirmed result when reading again fails', async () => {
    const { db, user } = open();
    await user.click(await findButton('Canjear Un café favorito'));
    db.fail('rpc', 'plan_progress');
    await user.click(sheet().getByRole('button', { name: 'Canjear' }));
    await noSheet();
    expect(await screen.findByText(/Sin conexión\. Datos del/)).toBeInTheDocument();
    await waitFor(() => expect(balance()).toBe('100 puntos'));
    expect(redeemedList()).toBeInTheDocument();
  });

  it('asks again when the cost changed on another device', async () => {
    const { db, user } = open();
    await user.click(await findButton('Canjear Un café favorito'));
    db.rows('rewards')[0]!.cost = 350;
    await user.click(sheet().getByRole('button', { name: 'Canjear' }));
    expect(await sheet().findByRole('alert')).toHaveTextContent('El costo de este premio cambió');
    expect(sheet().getByText('Te quedarán 50 puntos.')).toBeInTheDocument();
    await user.click(sheet().getByRole('button', { name: 'Canjear' }));
    await noSheet();
    expect(db.rows('redemptions')[0]!.cost).toBe(350);
  });

  it.each([
    ['there are no longer enough points', (db: FakeDb) => db.rows('habit_logs').splice(0, 20), 'Ya no te alcanzan'],
    ['it was archived meanwhile', (db: FakeDb) => (db.rows('rewards')[0]!.archived_at = 'then'), 'está archivado'],
  ])('refuses and explains when %s', async (_, arrange, words) => {
    const { db, user } = open();
    await user.click(await findButton('Canjear Un café favorito'));
    arrange(db);
    await user.click(sheet().getByRole('button', { name: 'Canjear' }));
    expect(await sheet().findByRole('alert')).toHaveTextContent(words);
    expect(sheet().getByRole('button', { name: 'Canjear' })).toBeDisabled();
    expect(db.rows('redemptions')).toHaveLength(0);
  });

  it('needs a connection', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    open();
    expect(await screen.findByText(/para canjear o cambiarlos necesitas conexión/)).toBeInTheDocument();
    expect(button('Canjear Un café favorito')).toBeDisabled();
    online.mockRestore();
  });
});

describe('undoing', () => {
  const redeemed = (at: string) => {
    const db = activeDb();
    db.rows('redemptions').push({
      plan_id: 'plan', id: 'r1', reward_id: 'cafe', reward_name: 'Un café favorito', cost: 300, redeemed_at: at,
    });
    return db;
  };

  it('returns the points the same day', async () => {
    const { db, user } = open(redeemed('2027-03-10T00:10:00Z'));
    await user.click(await findButton('Deshacer el canje de Un café favorito'));
    await waitFor(() => expect(redeemedList()).not.toBeInTheDocument());
    await waitFor(() => expect(balance()).toBe('400 puntos'));
    expect(db.rows('redemptions')).toHaveLength(0);
  });

  it('is not offered once the day of the plan is over', async () => {
    // Still the 9th in Santo Domingo, already the 10th in UTC.
    open(activeDbWithZone('2027-03-10T02:00:00Z'));
    expect(await screen.findByText(/9 de marzo/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Deshacer/ })).not.toBeInTheDocument();
  });

  function activeDbWithZone(at: string) {
    const db = activeDb({ timezone: 'America/Santo_Domingo' });
    db.rows('redemptions').push({
      plan_id: 'plan', id: 'r1', reward_id: 'cafe', reward_name: 'Un café favorito', cost: 300, redeemed_at: at,
    });
    return db;
  }

  it('shows the confirmed result when reading again fails', async () => {
    const { db, user } = open(redeemed('2027-03-10T00:10:00Z'));
    const undo = await findButton('Deshacer el canje de Un café favorito');
    db.fail('rpc', 'plan_progress');
    await user.click(undo);
    await waitFor(() => expect(redeemedList()).not.toBeInTheDocument());
    await waitFor(() => expect(balance()).toBe('400 puntos'));
  });
});

describe('managing', () => {
  it('adds, edits, archives, restores and deletes', async () => {
    const { db, user } = open();
    await user.click(await findButton('Añadir un premio'));
    await user.type(sheet().getByLabelText('¿Qué premio quieres?'), 'Helado');
    await user.click(sheet().getByRole('button', { name: 'Guardar' }));
    await noSheet();
    await user.click(await findButton('Editar Helado'));
    const cost = sheet().getByLabelText('Puntos que cuesta');
    await user.clear(cost);
    await user.type(cost, '120');
    await user.click(sheet().getByRole('button', { name: 'Guardar' }));
    await noSheet();
    expect(await findButton('Canjear Helado')).toBeInTheDocument();
    await user.click(button('Editar Helado'));
    await user.click(sheet().getByRole('button', { name: 'Archivar' }));
    await noSheet();
    await user.click(await findButton('Archivados'));
    await user.click(sheet().getByRole('button', { name: 'Recuperar Helado' }));
    await waitFor(() => expect(sheet().queryByText('Helado')).not.toBeInTheDocument());
    await user.click(sheet().getByRole('button', { name: 'Cerrar' }));
    await noSheet();
    await user.click(button('Editar Helado'));
    await user.click(sheet().getByRole('button', { name: 'Borrar' }));
    await user.click(sheet().getByRole('button', { name: 'Sí, borrar' }));
    await noSheet();
    expect(db.rows('rewards').map((r) => r.name)).not.toContain('Helado');
  });

  it('offers no delete for a redeemed reward', async () => {
    const db = activeDb();
    db.rows('redemptions').push({
      plan_id: 'plan', id: 'r1', reward_id: 'cafe', reward_name: 'Un café favorito', cost: 300, redeemed_at: '2027-02-01T12:00:00Z',
    });
    const { user } = open(db);
    await user.click(await findButton('Editar Un café favorito'));
    expect(sheet().getByRole('button', { name: 'Archivar' })).toBeInTheDocument();
    expect(sheet().queryByRole('button', { name: 'Borrar' })).not.toBeInTheDocument();
  });

  it('works before the year starts, without redeeming', async () => {
    open(activeDb({ status: 'preparation', timezone: null, starts_on: null }));
    expect(await screen.findByText(/Tu año todavía no empieza/)).toBeInTheDocument();
    expect(button('Añadir un premio')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Canjear/ })).not.toBeInTheDocument();
  });

  it('says from when with an activated year not started', async () => {
    vi.setSystemTime(new Date('2026-12-28T12:00:00Z'));
    open();
    expect(await screen.findByText(/Podrás canjear desde el viernes 1 de enero/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Canjear/ })).not.toBeInTheDocument();
  });

  it('keeps redeeming after December 31', async () => {
    vi.setSystemTime(new Date('2028-01-03T12:00:00Z'));
    open();
    expect(await screen.findByText(/2027 terminó/)).toBeInTheDocument();
    expect(button('Canjear Un café favorito')).toBeInTheDocument();
  });

  it('only reads a closed year', async () => {
    open(activeDb({ status: 'closed' }));
    expect(await screen.findByText(/2027 está cerrado/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(Canjear|Editar|Añadir)/ })).not.toBeInTheDocument();
  });

  it('has its own empty message', async () => {
    const db = activeDb();
    db.rows('rewards').splice(0);
    open(db);
    expect(await screen.findByText(/Todavía no tienes premios/)).toBeInTheDocument();
  });
});
