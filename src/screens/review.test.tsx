import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { createPlanApi } from '@/plan/api';
import { barRatio, percent } from '@/plan/logic';
import { createFakeAuth, session } from '@/test/fakeAuth';
import { createFakeDb, type FakeDb, type FakeProgress, seedPlan } from '@/test/fakeDb';

const config = { ok: true, url: 'https://example.supabase.co', key: 'test-key' } as const;

function activeDb() {
  return createFakeDb({
    ...seedPlan({ status: 'active', timezone: 'UTC', starts_on: '2027-01-01' }),
    habit_logs: [],
  });
}

function open(path: string, db: FakeDb = activeDb()) {
  window.history.replaceState(null, '', path);
  const fake = createFakeAuth(session, db);
  render(<App config={config} client={fake.client} />);
  return { db, client: fake.client, user: userEvent.setup() };
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const findButton = (name: string | RegExp) => screen.findByRole('button', { name });
const sheet = () => within(screen.getByRole('dialog'));
const noSheet = () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
const reads = (client: { rpc: unknown }) =>
  (client.rpc as ReturnType<typeof vi.fn>).mock.calls.filter(([name]) => name === 'plan_progress').length;
const comeBack = () => act(() => void document.dispatchEvent(new Event('visibilitychange')));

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

it('falls back to what the server accepted when a later tap and the reading fail', async () => {
  const { db, user } = open('/');
  const run = await findButton(/^Correr/);
  db.fail('select', 'year_plans', { code: '', message: 'timeout' });
  await user.click(run);
  expect(await screen.findByText(/datos antiguos/)).toBeInTheDocument();
  db.fail('rpc', 'sync_mark', { code: 'P0001', message: 'habit_paused' });
  db.fail('select', 'year_plans', { code: '', message: 'timeout' });
  await user.click(run);
  await screen.findByRole('alert');
  expect(db.rows('habit_logs')).toHaveLength(1);
  expect(run).toHaveAttribute('aria-pressed', 'true');
});

it('reads again when a reading crossed midnight', async () => {
  vi.setSystemTime(new Date('2027-03-10T23:59:59Z'));
  const { db, client } = open('/');
  await findButton(/^Correr/);
  // setInterval is faked here, so waitFor cannot poll for what leaves the screen as it was.
  const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
  const before = reads(client);
  db.hold('year_plans');
  comeBack();
  await act(async () => {});
  vi.setSystemTime(new Date('2027-03-11T00:00:05Z'));
  await act(async () => db.release());
  await settle();
  expect(reads(client)).toBe(before + 1);
  act(() => void vi.advanceTimersByTime(30_000));
  await settle();
  expect(reads(client)).toBe(before + 2);
  // The new reading belongs to the new day, so it does not go on.
  act(() => void vi.advanceTimersByTime(60_000));
  await settle();
  expect(reads(client)).toBe(before + 2);
});

const week = (title: string) => ({
  week_start: '2027-03-08',
  total: 10,
  items: [{ kind: 'habit', action_id: 'run', title, icon: 'zapatilla', marks: 1, points: 10, bonus: 0 }],
});

it('asks the points history again when the plan is read again, keeping the list meanwhile', async () => {
  const db = activeDb();
  db.settings.history = [week('Antes')];
  db.settings.adjust = (p) => (p.points.earned = 10);
  const { user } = open('/', db);
  await user.click(await findButton(/punto/));
  expect(await sheet().findByText('Antes')).toBeInTheDocument();
  db.hold('points_history');
  comeBack();
  await act(async () => {});
  expect(sheet().getByText('Antes')).toBeInTheDocument();
  db.settings.history = [week('Después')];
  await act(async () => db.release());
  expect(await sheet().findByText('Después')).toBeInTheDocument();
});

it('ignores an older history that answers late', async () => {
  const db = activeDb();
  db.settings.adjust = (p) => (p.points.earned = 10);
  const { user, client } = open('/', db);
  await findButton(/punto/);
  const rpc = client.rpc as unknown as ReturnType<typeof vi.fn>;
  const real = rpc.getMockImplementation() as (name: string, args: unknown) => Promise<unknown>;
  let answerOld!: () => void;
  let first = true;
  rpc.mockImplementation((name: string, args: unknown) => {
    if (name !== 'points_history' || !first) return real(name, args);
    first = false;
    return new Promise((resolve) => (answerOld = () => resolve({ data: [week('Vieja')], error: null })));
  });
  await user.click(button(/punto/));
  db.settings.history = [week('Nueva')];
  comeBack();
  expect(await sheet().findByText('Nueva')).toBeInTheDocument();
  await act(async () => answerOld());
  expect(sheet().getByText('Nueva')).toBeInTheDocument();
  expect(sheet().queryByText('Vieja')).not.toBeInTheDocument();
});

describe('tables and progress that disagree', () => {
  const load = async (times: number, adjust: (progress: FakeProgress) => void) => {
    const db = activeDb();
    let calls = 0;
    db.settings.adjust = (progress) => {
      calls += 1;
      if (calls <= times) adjust(progress);
    };
    const data = await createPlanApi(db.client).load(2027);
    return { data, calls };
  };

  it.each([
    ['points already given', (p: FakeProgress) => (p.objectives[0]!.points = 150)],
    ['archived in one only', (p: FakeProgress) => (p.habits[0]!.archived = true)],
    ['an action missing from progress', (p: FakeProgress) => p.habits.splice(0)],
    ['an action missing from the tables', (p: FakeProgress) => p.objectives.push({ ...p.objectives[0]!, action_id: 'new' })],
  ])('are read once more: %s', async (_, adjust) => {
    const { calls, data } = await load(1, adjust);
    expect(calls).toBe(2);
    expect(data.progress!.objectives).toHaveLength(1);
  });

  it('fail after one more read, so nothing contradictory is shown', async () => {
    const db = activeDb();
    let calls = 0;
    db.settings.adjust = (p) => {
      calls += 1;
      p.objectives[0]!.points = 150;
    };
    await expect(createPlanApi(db.client).load(2027)).rejects.toMatchObject({ message: 'inconsistent_read' });
    expect(calls).toBe(2);
  });

  it('are read once more when the points spent and the redemptions differ', async () => {
    const { calls } = await load(1, (p) => (p.points.spent = 300));
    expect(calls).toBe(2);
  });

  it('offer a retry on the first load', async () => {
    const db = activeDb();
    db.settings.adjust = (p) => (p.objectives[0]!.points = 150);
    const { user } = open('/', db);
    expect(await screen.findByText(/No se pudo cargar tu plan/)).toBeInTheDocument();
    db.settings.adjust = null;
    await user.click(button('Volver a intentar'));
    expect(await findButton(/^Correr/)).toBeInTheDocument();
  });

  it('keep the last view and an accepted mark, with the notice', async () => {
    const db = activeDb();
    const { user } = open('/', db);
    const run = await findButton(/^Correr/);
    db.settings.adjust = (p) => (p.objectives[0]!.points = 150);
    await user.click(run);
    expect(await screen.findByText(/No se pudo actualizar/)).toBeInTheDocument();
    expect(run).toHaveAttribute('aria-pressed', 'true');
    expect(db.rows('habit_logs')).toHaveLength(1);
  });

  // Data the server can legitimately hold must never read as a contradiction.
  it.each([
    [
      'archived items',
      (db: FakeDb) => {
        for (const id of ['run', 'paint']) db.rows('actions').find((a) => a.id === id)!.archived_at = 'then';
        db.rows('areas')[0]!.archived_at = 'then';
      },
    ],
    [
      'a completed objective, also archived',
      (db: FakeDb) =>
        Object.assign(db.rows('actions')[1]!, { completed_on: '2027-02-01', points_awarded: 150, archived_at: 'then' }),
    ],
    [
      'empty and archived mandalas',
      (db: FakeDb) => {
        const meta = db.rows('mandalas')[0]!;
        db.rows('mandalas').push(
          { ...meta, id: 'empty', position: 2 },
          { ...meta, id: 'old', position: 3, archived_at: 'then' },
        );
      },
    ],
    ['a year not started', (db: FakeDb) => Object.assign(db.rows('year_plans')[0]!, { starts_on: '2027-06-01' })],
    ['a year in preparation', (db: FakeDb) => Object.assign(db.rows('year_plans')[0]!, { status: 'preparation' })],
    [
      'redemptions of an archived reward',
      (db: FakeDb) => {
        db.rows('rewards')[0]!.archived_at = 'then';
        db.rows('redemptions').push({ plan_id: 'plan', id: 'r1', reward_id: 'cafe', cost: 300 });
      },
    ],
  ])('accept %s at the first read', async (_, arrange) => {
    const db = activeDb();
    arrange(db);
    let calls = 0;
    db.settings.adjust = () => (calls += 1);
    await createPlanApi(db.client).load(2027);
    expect(calls).toBe(1);
  });

  it('are read once when they agree', async () => {
    expect((await load(0, () => {})).calls).toBe(1);
  });
});

it('confirms again when the size of an objective changed', async () => {
  const { db, user } = open('/');
  await user.click(await findButton('Dar por cumplido: Pintar la sala'));
  db.rows('actions')[1]!.size = 'large';
  await user.click(sheet().getByRole('button', { name: 'Sí, lo cumplí' }));
  expect(await sheet().findByRole('alert')).toHaveTextContent('El tamaño de este objetivo cambió.');
  expect(await sheet().findByText('Sumarás 400 puntos.')).toBeInTheDocument();
  await user.click(sheet().getByRole('button', { name: 'Sí, lo cumplí' }));
  await noSheet();
  expect(db.writes.filter((w) => w.target === 'complete_objective').map((w) => w.payload)).toEqual([
    { p_action: 'paint', p_expected: 150 },
    { p_action: 'paint', p_expected: 400 },
  ]);
});

it('offers no pause once December 31 is marked', async () => {
  vi.setSystemTime(new Date('2027-12-31T12:00:00Z'));
  const db = activeDb();
  db.rows('habit_logs').push({ plan_id: 'plan', action_id: 'run', day: '2027-12-31' });
  const { user } = open('/mandala/1', db);
  await user.click(await findButton('Correr'));
  expect(button('Editar')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Pausar' })).not.toBeInTheDocument();
});

it('still offers a pause on December 31 while it is unmarked', async () => {
  vi.setSystemTime(new Date('2027-12-31T12:00:00Z'));
  const { user } = open('/mandala/1');
  await user.click(await findButton('Correr'));
  expect(button('Pausar')).toBeInTheDocument();
});

it('never reads or draws full below the goal', () => {
  expect([percent(0.996), percent(1), percent(0.31)]).toEqual(['99 %', '100 %', '31 %']);
  expect([barRatio(0.996), barRatio(1), barRatio(0.31)]).toEqual([0.95, 1, 0.31]);
});

it('says the progress in the name of every tile that has some', async () => {
  const db = activeDb();
  db.settings.adjust = (p) => {
    p.habits[0]!.progress = 0.999;
    p.areas[0]!.progress = 0.4;
    p.center = 0.2;
    p.mandalas[0]!.progress = 0.2;
  };
  const { user } = open('/mandala/1', db);
  const run = await findButton('Correr, 99 %');
  expect(run.querySelector('.ink')).toHaveStyle({ transform: 'scaleY(0.95)' });
  expect(button('Área Salud, avance 40 %')).toBeInTheDocument();
  await user.click(button('Volver al mandala'));
  await user.click(await screen.findByRole('link', { name: 'Ver la meta y las áreas' }));
  expect(button('Meta de 2027: Estar en forma, avance 20 %')).toBeInTheDocument();
});

it('explains the points as the rules do', async () => {
  const db = activeDb();
  db.settings.adjust = (p) => (p.points.earned = 10);
  const { user } = open('/', db);
  await user.click(await findButton(/punto/));
  expect(sheet().getByText(/Cada marca que cuenta para tu meta de la semana da 10 puntos/)).toHaveTextContent(
    'Cumplir la semana completa da 20 más, si tuvo al menos 4 días.',
  );
});
