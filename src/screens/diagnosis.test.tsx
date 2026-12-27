import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { createFakeAuth, session } from '@/test/fakeAuth';
import { createFakeDb, type FakeDb, seedPlan } from '@/test/fakeDb';

const config = { ok: true, url: 'https://example.supabase.co', key: 'test-key' } as const;

function activeDb(habits = 3) {
  const seed = seedPlan({ status: 'active', timezone: 'UTC', starts_on: '2027-01-01' });
  const daily = { ...seed.habit_schedules![0]!, weekdays: [1, 2, 3, 4, 5, 6, 7] };
  seed.habit_schedules = [daily];
  for (let i = 2; i <= habits; i++) {
    seed.actions!.push({ ...seed.actions![0]!, id: `h${i}`, position: i + 1, title: `Hábito ${i}` });
    seed.habit_schedules.push({ ...daily, id: `s${i}`, action_id: `h${i}` });
  }
  return createFakeDb({ ...seed, habit_logs: [] });
}

function open(path: string, db: FakeDb = activeDb()) {
  window.history.replaceState(null, '', path);
  const fake = createFakeAuth(session, db);
  const view = render(<App config={config} client={fake.client} />);
  return { db, view, user: userEvent.setup() };
}

const habit = (name: string) => screen.findByRole('button', { name: new RegExp(`^${name}`) });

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

describe('the progress of the day', () => {
  it('counts the taps at once, with a dot each, until the day is complete', async () => {
    const { db, user } = open('/');
    const run = await habit('Correr');
    expect(screen.getByText('0 de 3 hábitos')).toBeInTheDocument();
    expect(screen.getByText('Te quedan 3 para completar el día')).toBeInTheDocument();
    db.hold('mark_habit');
    await user.click(run);
    expect(screen.getByText('1 de 3 hábitos')).toBeInTheDocument();
    expect(document.querySelectorAll('.day-head + .dots i.on')).toHaveLength(1);
    await user.click(await habit('Hábito 2'));
    expect(screen.getByText('Te queda 1 para completar el día')).toBeInTheDocument();
    await user.click(await habit('Hábito 3'));
    expect(screen.getByText('Día completo. Bien hecho.')).toBeInTheDocument();
    expect(screen.queryByText(/para completar/)).not.toBeInTheDocument();
  });

  it('uses only words beyond ten habits', async () => {
    open('/', activeDb(11));
    expect(await screen.findByText('0 de 11 hábitos')).toBeInTheDocument();
    expect(document.querySelector('.day-head + .dots')).toBeNull();
  });

  it('tells a past day in the past', async () => {
    const { user } = open('/');
    await habit('Correr');
    await user.click(screen.getByRole('button', { name: 'Ayer' }));
    expect(screen.getByRole('heading', { name: 'Tocaba ayer' })).toBeInTheDocument();
    expect(screen.getByText('Quedaron 3 sin marcar')).toBeInTheDocument();
  });

  it('speaks only of the mandala chosen', async () => {
    const db = activeDb(2);
    db.rows('mandalas').push({ ...db.rows('mandalas')[0]!, id: 'two', position: 2, name: 'Finanzas' });
    db.rows('areas').push({ ...db.rows('areas')[0]!, id: 'save', mandala_id: 'two' });
    db.rows('actions').push({ ...db.rows('actions')[0]!, id: 'coin', area_id: 'save', title: 'Ahorrar' });
    db.rows('habit_schedules').push({ ...db.rows('habit_schedules')[0]!, id: 'sc', action_id: 'coin' });
    const { user } = open('/', db);
    await habit('Correr');
    await user.click(within(screen.getByRole('group', { name: 'Mandala que ves' })).getByRole('button', { name: 'Finanzas' }));
    expect(screen.getByText('0 de 1 hábito')).toBeInTheDocument();
    expect(screen.getByText('En este mandala · te queda 1')).toBeInTheDocument();
    await user.click(await habit('Ahorrar'));
    expect(screen.getByText('En este mandala')).toBeInTheDocument();
    expect(screen.queryByText('Día completo. Bien hecho.')).not.toBeInTheDocument();
  });
});

describe('the hint in the mandala', () => {
  const phone = () =>
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));

  it('names the first area with actions until a block is touched, and remembers it', async () => {
    phone();
    const { user, view } = open('/mandala');
    expect(await screen.findByText('Toca Salud para ver sus acciones')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ampliar Salud' })).toHaveClass('hinted');
    await user.click(screen.getByRole('link', { name: 'Ampliar Salud' }));
    view.unmount();
    open('/mandala');
    expect(await screen.findByText('Toca un bloque para verlo de cerca.')).toBeInTheDocument();
  });

  it('is absent without areas', async () => {
    phone();
    const db = activeDb();
    db.rows('areas').splice(0);
    db.rows('actions').splice(0);
    open('/mandala', db);
    expect(await screen.findByText('Toca un bloque para verlo de cerca.')).toBeInTheDocument();
    expect(document.querySelector('.hinted')).toBeNull();
  });
});
