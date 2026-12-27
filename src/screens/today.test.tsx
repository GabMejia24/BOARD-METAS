import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { createFakeAuth, session } from '@/test/fakeAuth';
import { createFakeDb, type FakeDb, seedPlan } from '@/test/fakeDb';

const config = { ok: true, url: 'https://example.supabase.co', key: 'test-key' } as const;

/** An active year, a Mon-Wed-Fri habit, a 3 times a week habit and an objective due on March 1. */
function activeDb() {
  const seed = seedPlan({ status: 'active', timezone: 'UTC', starts_on: '2027-01-01' });
  seed.actions!.push({ ...seed.actions![0]!, id: 'read', position: 2, title: 'Leer', icon: 'libro' });
  seed.habit_schedules!.push({
    ...seed.habit_schedules![0]!,
    id: 's2',
    action_id: 'read',
    mode: 'times',
    weekdays: null,
    times: 3,
  });
  return createFakeDb({ ...seed, habit_logs: [] });
}

function open(path: string, db: FakeDb = activeDb()) {
  window.history.replaceState(null, '', path);
  const fake = createFakeAuth(session, db);
  render(<App config={config} client={fake.client} />);
  return { db, user: userEvent.setup() };
}

const habit = (name: string) => screen.findByRole('button', { name: new RegExp(`^${name}`) });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const sheet = () => within(screen.getByRole('dialog'));
const noSheet = () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
const calls = (db: FakeDb, target: string) => db.writes.filter((w) => w.target === target);
const marked = (db: FakeDb) => db.rows('habit_logs').map((l) => `${l.action_id} ${l.day}`);

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  // A Wednesday.
  vi.setSystemTime(new Date('2027-03-10T12:00:00Z'));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('marking', () => {
  it('changes at once, confirms behind and takes points from the server', async () => {
    const db = activeDb();
    const { user } = open('/', db);
    const run = await habit('Correr');
    expect(button(/puntos/)).toHaveTextContent('0 puntos');
    db.hold('sync_mark');
    await user.click(run);
    expect(run).toHaveAttribute('aria-pressed', 'true');
    expect(run.querySelector('.stamping')).not.toBeNull();
    expect(button(/puntos/)).toHaveTextContent('0 puntos');
    await act(async () => db.release());
    await waitFor(() => expect(button(/puntos/)).toHaveTextContent('10 puntos'));
    expect(calls(db, 'sync_mark')[0]?.payload).toEqual({
      p_op: expect.any(String),
      p_action: 'run',
      p_date: '2027-03-10',
      p_marked: true,
      p_seconds_ago: expect.any(Number),
      p_after: null,
    });
    expect(run).toHaveAttribute('aria-pressed', 'true');
  });

  it('sends quick taps in order, and the last one wins', async () => {
    const db = activeDb();
    const { user } = open('/', db);
    const run = await habit('Correr');
    db.hold('sync_mark');
    await user.click(run);
    await user.click(run);
    expect(run).toHaveAttribute('aria-pressed', 'false');
    // The second call waits for the first one.
    await waitFor(() => expect(calls(db, 'sync_mark')).toHaveLength(0));
    await act(async () => db.release());
    await waitFor(() => expect(calls(db, 'sync_mark')).toHaveLength(2));
    const [first, second] = calls(db, 'sync_mark').map((w) => w.payload as Record<string, unknown>);
    expect([first!.p_marked, second!.p_marked]).toEqual([true, false]);
    expect(second!.p_after).toBe(first!.p_op);
    expect(run).toHaveAttribute('aria-pressed', 'false');
    expect(marked(db)).toEqual([]);
  });

  it('goes back and says why when the server refuses it', async () => {
    const db = activeDb();
    const { user } = open('/', db);
    const run = await habit('Correr');
    db.fail('rpc', 'sync_mark', { code: 'P0001', message: 'habit_paused' });
    await user.click(run);
    expect(await screen.findByRole('alert')).toHaveTextContent('en pausa ese día');
    expect(run).toHaveAttribute('aria-pressed', 'false');
    await user.click(button('Cerrar aviso'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('forgets a failure that a later tap replaced', async () => {
    const db = activeDb();
    const { user } = open('/', db);
    const run = await habit('Correr');
    db.hold('sync_mark');
    db.fail('rpc', 'sync_mark', { code: 'P0001', message: 'habit_paused' });
    await user.click(run);
    await user.click(run);
    await act(async () => db.release());
    await waitFor(() => expect(calls(db, 'sync_mark')).toHaveLength(1));
    expect(run).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each([
    ['points_spent', 'Este cambio te quitaría puntos que ya gastaste'],
    ['habit_paused', 'en pausa ese día'],
    ['day_not_scheduled', 'no toca este hábito'],
    ['day_not_open', 'ya no se puede marcar'],
  ])('explains %s', async (code, words) => {
    const db = activeDb();
    const { user } = open('/', db);
    const run = await habit('Correr');
    db.fail('rpc', 'sync_mark', { code: 'P0001', message: code });
    await user.click(run);
    expect(await screen.findByRole('alert')).toHaveTextContent(words);
  });

  it('marks yesterday from the selector', async () => {
    const db = activeDb();
    const { user } = open('/', db);
    await habit('Correr');
    await user.click(button('Ayer'));
    // Tuesday: the Mon-Wed-Fri habit did not fall on it.
    expect(screen.queryByRole('button', { name: /^Correr/ })).not.toBeInTheDocument();
    await user.click(await habit('Leer'));
    await waitFor(() => expect(marked(db)).toEqual(['read 2027-03-09']));
    await user.click(button('Hoy'));
    expect(await habit('Leer')).toHaveAttribute('aria-pressed', 'false');
  });

  it('lists every open day during the first load of January', async () => {
    const db = activeDb();
    db.settings.adjust = (p) => {
      p.open_dates = ['2027-03-10', '2027-03-09', '2027-03-08'];
      for (const h of p.habits) h.days.push({ ...h.days[0]!, date: '2027-03-08', due: h.action_id === 'run', marked: false });
    };
    const { user } = open('/', db);
    await habit('Correr');
    await user.selectOptions(screen.getByLabelText('Día que marcas'), 'Lunes 8 de marzo');
    expect(screen.getByRole('heading', { name: 'Tocaba ese día' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Esta semana' })).toBeInTheDocument();
    await user.click(await habit('Correr'));
    await waitFor(() => expect(marked(db)).toEqual(['run 2027-03-08']));
  });

  it('reaches the server before a change tapped after it', async () => {
    const db = activeDb();
    const { user } = open('/mandala/1', db);
    await screen.findByRole('button', { name: 'Correr' });
    await user.click(screen.getByRole('link', { name: 'Hoy' }));
    db.hold('sync_mark');
    await user.click(await habit('Correr'));
    await user.click(screen.getByRole('link', { name: 'Mandala' }));
    await user.click(await screen.findByRole('link', { name: 'Ampliar Salud' }));
    await user.click(button('Correr'));
    await user.click(button('Pausar'));
    await user.click(sheet().getByRole('button', { name: 'Sin fecha' }));
    await user.click(sheet().getByRole('button', { name: 'Pausar' }));
    expect(calls(db, 'pause_habit')).toHaveLength(0);
    await act(async () => db.release());
    await noSheet();
    expect(db.writes.map((w) => w.target)).toEqual(['sync_mark', 'pause_habit']);
  });
});

describe('what Today shows', () => {
  it('tells the streak, the week and a complete day', async () => {
    const db = activeDb();
    db.settings.adjust = (p) => {
      p.habits[0]!.streak = { count: 12, unit: 'days' };
      p.habits[1]!.streak = { count: 1, unit: 'weeks' };
      p.habits[1]!.days[0]!.week = { done: 2, expected: 3, days_left: 4 };
    };
    const { user } = open('/', db);
    expect(await habit('Correr')).toHaveTextContent('12 días seguidos');
    expect(await habit('Leer')).toHaveTextContent('2 de 3 · quedan 4 días');
    expect(await habit('Leer')).not.toHaveTextContent('seguida');
    expect((await habit('Leer')).querySelectorAll('.dots i.on')).toHaveLength(2);
    expect(screen.queryByText(/Día completo/)).not.toBeInTheDocument();
    await user.click(await habit('Correr'));
    expect(screen.getByText('Día completo. Bien hecho.')).toHaveAttribute('role', 'status');
  });

  it('says a fulfilled week gives no more points, and still lets it be marked', async () => {
    const db = activeDb();
    db.settings.adjust = (p) => {
      p.habits[1]!.days[0]!.week = { done: 3, expected: 3, days_left: 4 };
      p.habits[1]!.streak = { count: 3, unit: 'weeks' };
    };
    const { user } = open('/', db);
    const read = await habit('Leer');
    expect(read).toHaveTextContent('Semana cumplida · ya no suma más puntos · 3 semanas seguidas');
    await user.click(read);
    await waitFor(() => expect(marked(db)).toEqual(['read 2027-03-10']));
  });

  it('shows the objectives that are due, and completes one telling the points', async () => {
    const db = activeDb();
    const paint = db.rows('actions')[1]!;
    db.rows('actions').push(
      { ...paint, id: 'soon', position: 3, title: 'Chequeo', due_on: '2027-03-24', size: 'small' },
      { ...paint, id: 'later', position: 4, title: 'Lejano', due_on: '2027-03-25' },
    );
    db.rows('objective_steps')[0]!.done = true;
    const { user } = open('/', db);
    expect(await screen.findByText('Venció el 1 de marzo')).toBeInTheDocument();
    expect(screen.getByText('Para el 24 de marzo, en 14 días')).toBeInTheDocument();
    expect(screen.queryByText('Lejano')).not.toBeInTheDocument();
    await user.click(button('Dar por cumplido: Pintar la sala'));
    expect(sheet().getByText('Sumarás 150 puntos.')).toBeInTheDocument();
    expect(sheet().getByText(/Te queda 1 paso sin marcar/)).toBeInTheDocument();
    await user.click(sheet().getByRole('button', { name: 'Sí, lo cumplí' }));
    await noSheet();
    expect(screen.queryByText('Pintar la sala')).not.toBeInTheDocument();
    expect(screen.getByText('Cumpliste «Pintar la sala».')).toHaveAttribute('role', 'status');
    expect(button(/puntos/)).toHaveTextContent('150 puntos');
  });

  it('keeps the confirmation open with the reason when completing fails', async () => {
    const db = activeDb();
    const { user } = open('/', db);
    await user.click(await screen.findByRole('button', { name: 'Dar por cumplido: Pintar la sala' }));
    db.fail('rpc', 'complete_objective', { code: 'P0001', message: 'year_not_started' });
    await user.click(sheet().getByRole('button', { name: 'Sí, lo cumplí' }));
    expect(await sheet().findByRole('alert')).toHaveTextContent('todavía no empieza');
  });

  it('opens the points and where they come from', async () => {
    const db = activeDb();
    db.rows('redemptions').push({ plan_id: 'plan', id: 'used', reward_id: 'cafe', cost: 300 });
    db.settings.adjust = (p) => (p.points = { balance: 1340, earned: 1640, spent: 300 });
    db.settings.history = [
      {
        week_start: '2027-03-08',
        total: -100,
        items: [
          { kind: 'habit', action_id: 'run', title: 'Correr', icon: 'zapatilla', marks: 3, points: 50, bonus: 20 },
          { kind: 'objective', action_id: 'paint', title: 'Pintar', icon: 'rodillo', points: 150, date: '2027-03-09' },
          { kind: 'redemption', title: 'Cine', points: -300, date: '2027-03-10' },
        ],
      },
    ];
    const { user } = open('/', db);
    await habit('Correr');
    await user.click(button(/1\.340 puntos/));
    expect(await sheet().findByText('Semana del 8 de marzo')).toBeInTheDocument();
    expect(sheet().getByText('3 marcas y 20 de extra')).toBeInTheDocument();
    expect(sheet().getByText('Objetivo cumplido el 9 de marzo')).toBeInTheDocument();
    expect(sheet().getByText('-300')).toBeInTheDocument();
    expect(sheet().getByText('Ganados: 1.640 · Gastados: 300')).toBeInTheDocument();
  });

  it('lets a failed history be asked again', async () => {
    const db = activeDb();
    db.settings.adjust = (p) => (p.points.earned = 10);
    db.fail('rpc', 'points_history');
    const { user } = open('/', db);
    await habit('Correr');
    await user.click(button(/puntos/));
    await user.click(await sheet().findByRole('button', { name: 'Volver a intentar' }));
    expect(await sheet().findByText('Aquí verás lo que ganes cada semana.')).toBeInTheDocument();
  });

  it('has no buttons before the year starts', async () => {
    vi.setSystemTime(new Date('2026-12-26T12:00:00Z'));
    open('/');
    expect(await screen.findByText('Tu año empieza el viernes 1 de enero.')).toBeInTheDocument();
    expect(screen.getByText('Correr')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Correr|punto/ })).not.toBeInTheDocument();
  });

  it('has no buttons once the year is over', async () => {
    vi.setSystemTime(new Date('2028-01-03T12:00:00Z'));
    open('/');
    expect(await screen.findByText(/2027 terminó/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Correr/ })).not.toBeInTheDocument();
  });

  it('still marks December 31 on January 1', async () => {
    vi.setSystemTime(new Date('2028-01-01T12:00:00Z'));
    const { user, db } = open('/');
    expect(await screen.findByText('Estás marcando el viernes 31 de diciembre.')).toBeInTheDocument();
    await user.click(await habit('Correr'));
    await waitFor(() => expect(marked(db)).toEqual(['run 2027-12-31']));
  });

  it('points to the mandala when nothing falls today', async () => {
    const db = activeDb();
    db.rows('actions').splice(0);
    open('/', db);
    expect(await screen.findByText('Todavía no tienes hábitos.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ir al mandala' })).toBeInTheDocument();
  });

  it('reads again after midnight', async () => {
    const db = activeDb();
    open('/', db);
    await habit('Correr');
    vi.setSystemTime(new Date('2027-03-11T00:00:10Z'));
    act(() => void vi.advanceTimersByTime(30_000));
    expect(await screen.findByText(/11 de marzo/)).toBeInTheDocument();
  });
});

describe('movement', () => {
  it('keeps the animated elements when the plan is read again', async () => {
    const { user, db } = open('/');
    await habit('Correr');
    await user.click(button('Ayer'));
    await user.click(button('Hoy'));
    const page = document.querySelector('.page');
    const list = document.querySelector('.day-list.switched');
    expect(list).not.toBeNull();
    await user.click(await habit('Correr'));
    await waitFor(() => expect(button(/puntos/)).toHaveTextContent('10 puntos'));
    expect(document.querySelector('.page')).toBe(page);
    expect(document.querySelector('.day-list.switched')).toBe(list);
    expect(marked(db)).toHaveLength(1);
  });

  it('does not fade the list before a day is picked', async () => {
    open('/');
    await habit('Correr');
    expect(document.querySelector('.day-list.switched')).toBeNull();
  });

  it('zooms from the tapped block and back to it, keeping the place', async () => {
    const { user } = open('/mandala');
    await user.click(await screen.findByRole('link', { name: 'Ampliar Salud' }));
    expect(document.querySelector<HTMLElement>('.zoom-in')!.style.getPropertyValue('--origin')).toBe('0% 0%');
    await user.click(button('Volver al mandala'));
    await screen.findByRole('link', { name: 'Ampliar Salud' });
    expect(document.querySelector('.whole')).toHaveClass('zoom-out');
  });
});

describe('pauses and the habit detail', () => {
  it('opens a paused habit from Today, and resumes it', async () => {
    const db = activeDb();
    db.pauses.set('run', { starts_on: '2027-03-10', ends_on: '2027-03-20' });
    const { user } = open('/', db);
    await user.click(await screen.findByRole('link', { name: 'En pausa: Correr, hasta el 20 de marzo' }));
    const detail = within(await screen.findByRole('region', { name: 'Correr' }));
    expect(detail.getByText('En pausa hasta el 20 de marzo.')).toBeInTheDocument();
    await user.click(detail.getByRole('button', { name: 'Reanudar' }));
    expect(await screen.findByRole('button', { name: 'Pausar' })).toBeInTheDocument();
    expect(db.pauses.size).toBe(0);
  });

  it('pauses until a date, starting tomorrow when today is marked', async () => {
    const db = activeDb();
    db.rows('habit_logs').push({ plan_id: 'plan', action_id: 'run', day: '2027-03-10' });
    const { user } = open('/mandala/1', db);
    await user.click(await screen.findByRole('button', { name: 'Correr' }));
    await user.click(button('Pausar'));
    expect(sheet().getByText(/no cuentan como fallo\. Empieza mañana/)).toBeInTheDocument();
    await user.click(sheet().getByRole('button', { name: 'Pausar' }));
    expect(sheet().getByRole('alert')).toHaveTextContent('Elige hasta cuándo');
    const date = sheet().getByLabelText('Último día en pausa');
    expect(date).toHaveAttribute('min', '2027-03-11');
    await user.type(date, '2027-03-27');
    await user.click(sheet().getByRole('button', { name: 'Pausar' }));
    await noSheet();
    expect(calls(db, 'pause_habit')[0]?.payload).toEqual({ p_action: 'run', p_ends_on: '2027-03-27' });
    expect(screen.getByText('En pausa desde el 11 de marzo hasta el 27 de marzo.')).toBeInTheDocument();
  });

  it('shows the ring with words, how much was done and the streak', async () => {
    const db = activeDb();
    db.settings.adjust = (p) => {
      Object.assign(p.habits[0]!, { done_to_date: 20, expected_to_date: 24, streak: { count: 1, unit: 'days' } });
      p.habits[0]!.months.splice(0, 3, 'lit', 'open', 'none');
    };
    const { user } = open('/mandala/1', db);
    await user.click(await screen.findByRole('button', { name: 'Correr' }));
    expect(screen.getByText('20 de 24 · 83 %')).toBeInTheDocument();
    expect(screen.getByText('1 día seguido')).toBeInTheDocument();
    const months = within(screen.getByRole('list', { name: 'Meses' })).getAllByRole('listitem');
    expect(months.slice(0, 3).map((li) => li.textContent)).toEqual([
      'Enero, cumplido',
      'Febrero, pendiente',
      'Marzo, sin nada previsto',
    ]);
  });

  it('shows no zeros before the year starts', async () => {
    vi.setSystemTime(new Date('2026-12-26T12:00:00Z'));
    const { user } = open('/mandala/1');
    await user.click(await screen.findByRole('button', { name: 'Correr' }));
    expect(screen.getByText('Se llenará cuando empieces a marcar.')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Meses' })).not.toBeInTheDocument();
  });

  it('inks squares, seals them and shows area progress from the server', async () => {
    const db = activeDb();
    db.settings.adjust = (p) => {
      p.habits[0]!.progress = 0.31;
      p.habits[1]!.progress = 1;
      p.habits[1]!.sealed = true;
      p.areas[0]!.progress = 0.65;
      p.areas[1]!.complete = true;
      p.areas[1]!.progress = 1;
    };
    const { user } = open('/mandala/1', db);
    expect((await screen.findByRole('button', { name: 'Correr, 31 %' })).querySelector('.ink')).toHaveStyle({ transform: 'scaleY(0.31)' });
    expect(button('Leer, sello ganado').querySelector('.seal')).not.toBeNull();
    expect(button('Área Salud, avance 65 %').querySelector('.meter span')).toHaveStyle({ transform: 'scaleX(0.65)' });
    await user.click(button('Volver al mandala'));
    await user.click(await screen.findByRole('link', { name: 'Ver la meta y las áreas' }));
    expect(button('Área Hogar, completa')).toHaveClass('complete');
  });

  it('completes an objective from its detail and can take it back', async () => {
    const db = activeDb();
    const { user } = open('/mandala/2', db);
    await user.click(await screen.findByRole('button', { name: 'Pintar la sala' }));
    await user.click(button('Dar por cumplido'));
    await user.click(sheet().getByRole('button', { name: 'Sí, lo cumplí' }));
    await noSheet();
    expect(screen.getByText('Ganaste 150 puntos.')).toBeInTheDocument();
    db.fail('rpc', 'reopen_objective', { code: 'P0001', message: 'points_spent' });
    await user.click(button('Volver a pendiente'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Este cambio te quitaría puntos');
    await user.click(button('Volver a pendiente'));
    expect(await screen.findByRole('button', { name: 'Dar por cumplido' })).toBeInTheDocument();
  });
});
