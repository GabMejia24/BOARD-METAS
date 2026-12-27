import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { createFakeAuth, session } from '@/test/fakeAuth';
import { createFakeDb, type FakeDb, seedPlan } from '@/test/fakeDb';

const config = { ok: true, url: 'https://example.supabase.co', key: 'test-key' } as const;

/** A Mon-Wed-Fri habit done once the week of March 1, and a 3 times a week one done in full. */
function activeDb(plan: Record<string, unknown> = {}) {
  const seed = seedPlan({ status: 'active', timezone: 'UTC', starts_on: '2027-01-01', ...plan });
  seed.actions!.push({ ...seed.actions![0]!, id: 'read', position: 2, title: 'Leer', icon: 'libro' });
  seed.habit_schedules!.push({
    ...seed.habit_schedules![0]!, id: 's2', action_id: 'read', mode: 'times', weekdays: null, times: 3,
  });
  const log = (action_id: string, day: string) => ({ plan_id: 'plan', action_id, day });
  return createFakeDb({
    ...seed,
    habit_logs: [log('run', '2027-03-01'), ...['02', '04', '06'].map((d) => log('read', `2027-03-${d}`))],
  });
}

function open(db: FakeDb = activeDb(), path = '/revision') {
  window.history.replaceState(null, '', path);
  const fake = createFakeAuth(session, db);
  render(<App config={config} client={fake.client} />);
  return { db, client: fake.client, auth: fake.auth, emit: fake.emit, user: userEvent.setup() };
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const findButton = (name: string | RegExp) => screen.findByRole('button', { name });
const sheet = () => within(screen.getByRole('dialog'));
const week = (name: string) => screen.findByRole('heading', { name });
const box = (name: string) => screen.getByRole('textbox', { name });
const findBox = (name: string) => screen.findByRole('textbox', { name });
const link = (name: string | RegExp) => screen.getByRole('link', { name });
const saves = (db: FakeDb) => db.writes.filter((w) => w.target === 'save_review').map((w) => w.payload);
const comeBack = () => act(() => void document.dispatchEvent(new Event('visibilitychange')));
const saveButton = () => button('Guardar revisión');

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  // A Wednesday: the last finished week starts March 1.
  vi.setSystemTime(new Date('2027-03-10T12:00:00Z'));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the week', () => {
  it('shows the last finished week with its figures and every day in words', async () => {
    open();
    expect(await week('1 a 7 de marzo')).toBeInTheDocument();
    expect(await screen.findByText('1 de 2 completos')).toBeInTheDocument();
    expect(screen.getByText('40')).toBeInTheDocument();
    expect(screen.getByText('1 de 3')).toBeInTheDocument();
    const days = within(screen.getByRole('list', { name: 'Días de Correr' })).getAllByRole('listitem');
    expect(days.map((d) => d.textContent)).toEqual([
      'Lunes: hecho', 'Martes: no tocaba', 'Miércoles: sin marcar', 'Jueves: no tocaba',
      'Viernes: sin marcar', 'Sábado: no tocaba', 'Domingo: no tocaba',
    ]);
    expect(screen.getByRole('list', { name: 'Días de Leer' })).toHaveTextContent('Lunes: sin marca');
    expect(screen.queryByText(/todavía no termina/)).not.toBeInTheDocument();
  });

  it('moves between weeks up to both ends', async () => {
    const { user } = open();
    await week('1 a 7 de marzo');
    await user.click(await findButton('Semana siguiente'));
    expect(await week('8 a 14 de marzo')).toBeInTheDocument();
    expect(await screen.findByText('Esta semana todavía no termina.')).toBeInTheDocument();
    expect(button('Semana siguiente')).toBeDisabled();
  });

  it('starts at the week of the start date and crosses months and years', async () => {
    open(activeDb(), '/revision?semana=2026-12-28');
    expect(await week('28 de diciembre a 3 de enero')).toBeInTheDocument();
    expect(button('Semana anterior')).toBeDisabled();
  });

  it('falls back to the usual week for one that cannot be seen', async () => {
    open(activeDb(), '/revision?semana=2030-01-07');
    expect(await week('1 a 7 de marzo')).toBeInTheDocument();
  });

  it('says on Monday that Sunday can still be corrected', async () => {
    vi.setSystemTime(new Date('2027-03-08T12:00:00Z'));
    open();
    expect(await screen.findByText(/Todavía puedes corregir el domingo/)).toBeInTheDocument();
  });

  it('names the mandala of each habit when there are several', async () => {
    const db = activeDb();
    db.rows('mandalas').push({ ...db.rows('mandalas')[0]!, id: 'money', position: 2, name: 'Finanzas' });
    open(db);
    await week('1 a 7 de marzo');
    expect((await screen.findAllByText('Estar en forma')).length).toBeGreaterThan(0);
  });

  it('does not let a late answer replace the week chosen', async () => {
    const { db, user } = open();
    await screen.findByText('1 de 2 completos');
    db.holdReply('rpc', 'week_review');
    await user.click(button('Semana anterior'));
    expect(screen.getByText('Cargando la semana')).toBeInTheDocument();
    await user.click(button('Semana siguiente'));
    expect(await screen.findByText('1 de 2 completos')).toBeInTheDocument();
    await act(async () => db.release());
    expect(screen.getByRole('heading', { name: '1 a 7 de marzo' })).toBeInTheDocument();
    expect(screen.getByText('1 de 2 completos')).toBeInTheDocument();
  });

  it('offers to try again when the week cannot be read', async () => {
    const db = activeDb();
    db.fail('rpc', 'week_review');
    const { user } = open(db);
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo cargar la semana');
    await user.click(button('Volver a intentar'));
    expect(await screen.findByText('1 de 2 completos')).toBeInTheDocument();
  });
});

describe('states', () => {
  it('invites to start without a plan', async () => {
    open(createFakeDb({}));
    expect(await screen.findByText(/Aquí repasarás cada semana/)).toBeInTheDocument();
  });

  it('waits while the year is being prepared', async () => {
    const { client } = open(activeDb({ status: 'preparation', timezone: null, starts_on: null }));
    expect(await screen.findByText(/cuando lo actives/)).toBeInTheDocument();
    expect(client.rpc).not.toHaveBeenCalledWith('week_review', expect.anything());
  });

  it('says when the first week will be', async () => {
    vi.setSystemTime(new Date('2026-12-28T12:00:00Z'));
    open();
    expect(await screen.findByText(/Tu año empieza el viernes 1 de enero/)).toBeInTheDocument();
  });

  it('only shows a closed year', async () => {
    const db = activeDb({ status: 'closed' });
    db.rows('week_reviews').push({ plan_id: 'plan', week_start: '2027-03-08', worked: 'Madrugar', hindered: '', adjust: '' });
    open(db);
    expect(await screen.findByText(/El año está cerrado/)).toBeInTheDocument();
    await act(async () => {});
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Lo que más costó' })).not.toBeInTheDocument();
  });

  it('cannot save without a connection', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    open();
    expect(await screen.findByText(/Sin conexión\. Para/)).toBeInTheDocument();
    await findBox('¿Qué funcionó?');
    expect(saveButton()).toBeDisabled();
    online.mockRestore();
  });
});

describe('the three questions', () => {
  const saved = (db: FakeDb) => {
    db.rows('week_reviews').push({
      plan_id: 'plan', week_start: '2027-03-01', worked: 'Madrugar', hindered: 'El móvil', adjust: '',
    });
    return db;
  };

  it('sends only what changed', async () => {
    const { db, user } = open(saved(activeDb()));
    await user.type(await findBox('¿Qué ajusto?'), 'Dormir antes');
    // Written on another device meanwhile.
    db.rows('week_reviews')[0]!.hindered = 'Las reuniones';
    await user.click(saveButton());
    expect(await screen.findByText('Revisión guardada.')).toBeInTheDocument();
    expect(saves(db)).toEqual([
      { p_plan: 'plan', p_week: '2027-03-01', p_worked: null, p_hindered: null, p_adjust: 'Dormir antes' },
    ]);
    await waitFor(() => expect(box('¿Qué estorbó?')).toHaveValue('Las reuniones'));
    expect(box('¿Qué ajusto?')).toHaveValue('Dormir antes');
  });

  it('sends nothing when nothing changed', async () => {
    const { db, user } = open(saved(activeDb()));
    expect(await findBox('¿Qué funcionó?')).toHaveValue('Madrugar');
    await user.type(box('¿Qué funcionó?'), ' ');
    await user.click(saveButton());
    expect(screen.getByText('No hay cambios por guardar.')).toBeInTheDocument();
    expect(saves(db)).toEqual([]);
  });

  it('can erase an answer', async () => {
    const { db, user } = open(saved(activeDb()));
    await user.clear(await findBox('¿Qué estorbó?'));
    await user.click(saveButton());
    await screen.findByText('Revisión guardada.');
    expect(db.rows('week_reviews')[0]).toMatchObject({ worked: 'Madrugar', hindered: '' });
    expect(box('¿Qué estorbó?')).toHaveValue('');
  });

  it('keeps what was written across weeks, screens and reloads of the plan', async () => {
    const { user } = open();
    await user.type(await findBox('¿Qué funcionó?'), 'Caminar');
    await user.click(button('Semana anterior'));
    expect(await findBox('¿Qué funcionó?')).toHaveValue('');
    await user.click(button('Semana siguiente'));
    expect(await findBox('¿Qué funcionó?')).toHaveValue('Caminar');
    await comeBack();
    expect(box('¿Qué funcionó?')).toHaveValue('Caminar');
    await user.click(link('Premios'));
    await screen.findByRole('heading', { level: 1, name: 'Premios' });
    await user.click(link('Revisión'));
    expect(await findBox('¿Qué funcionó?')).toHaveValue('Caminar');
  });

  it('keeps what was written when saving fails, and saves it on the next try', async () => {
    const { db, user } = open();
    await user.type(await findBox('¿Qué funcionó?'), 'Caminar');
    db.fail('rpc', 'save_review');
    await user.click(saveButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('Necesitas conexión');
    expect(box('¿Qué funcionó?')).toHaveValue('Caminar');
    await user.click(saveButton());
    expect(await screen.findByText('Revisión guardada.')).toBeInTheDocument();
    expect(db.rows('week_reviews')[0]).toMatchObject({ worked: 'Caminar', hindered: '' });
  });

  it('keeps what is typed while saving', async () => {
    const { db, user } = open();
    await user.type(await findBox('¿Qué funcionó?'), 'Caminar');
    db.hold('save_review');
    await user.click(saveButton());
    expect(button('Guardando')).toBeDisabled();
    await user.type(box('¿Qué funcionó?'), ' mucho');
    await act(async () => db.release());
    await screen.findByRole('button', { name: 'Guardar revisión' });
    expect(box('¿Qué funcionó?')).toHaveValue('Caminar mucho');
    expect(db.rows('week_reviews')[0]).toMatchObject({ worked: 'Caminar' });
  });

  it('shows what was saved even if reading again fails', async () => {
    const { db, user } = open();
    await user.type(await findBox('¿Qué funcionó?'), 'Caminar');
    db.fail('rpc', 'plan_progress');
    await user.click(saveButton());
    expect(await screen.findByText(/Sin conexión\. Datos del/)).toBeInTheDocument();
    expect(box('¿Qué funcionó?')).toHaveValue('Caminar');
  });

  it('forgets it on signing out', async () => {
    const { emit, user } = open();
    await user.type(await findBox('¿Qué funcionó?'), 'Caminar');
    await user.click(link('Ajustes'));
    await user.click(await findButton('Salir de la sesión'));
    await screen.findByLabelText('Contraseña');
    await act(async () => emit('SIGNED_IN', { ...session, access_token: 'second' }));
    await user.click(await screen.findByRole('link', { name: 'Revisión' }));
    expect(await findBox('¿Qué funcionó?')).toHaveValue('');
  });
});

describe('what cost the most', () => {
  const heading = () => screen.queryByRole('heading', { name: 'Lo que más costó' });

  it('proposes dropping the last day missed, and the proposal can be changed', async () => {
    const { db, user } = open();
    await user.click(await findButton('Más fácil'));
    const day = (name: string) => sheet().getByRole('button', { name });
    expect(day('Lunes')).toHaveAttribute('aria-pressed', 'true');
    expect(day('Miércoles')).toHaveAttribute('aria-pressed', 'true');
    expect(day('Viernes')).toHaveAttribute('aria-pressed', 'false');
    await user.click(day('Sábado'));
    await user.click(await sheet().findByRole('button', { name: 'Cambiar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(db.rows('habit_schedules').at(-1)).toMatchObject({ weekdays: [1, 3, 6], effective_from: '2027-01-04' });
  });

  it('proposes one time less for a weekly habit', async () => {
    const db = activeDb();
    db.settings.adjustWeek = (answer) => (answer.hardest = 'read');
    const { user } = open(db);
    await user.click(await findButton('Más fácil'));
    expect(sheet().getByRole('button', { name: '2' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('offers nothing easier for a single day', async () => {
    const db = activeDb();
    db.rows('habit_schedules')[0]!.weekdays = [5];
    db.settings.adjustWeek = (answer) => (answer.hardest = 'run');
    open(db);
    expect(await findButton('Mantener')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Más fácil' })).not.toBeInTheDocument();
  });

  it('opens the habit in the mandala to change it', async () => {
    const { user } = open();
    await week('1 a 7 de marzo');
    await user.click(await screen.findByRole('link', { name: 'Cambiar' }));
    expect(await screen.findByRole('region', { name: 'Correr' })).toBeInTheDocument();
  });

  it('stays hidden for that week once kept', async () => {
    const { user } = open();
    await user.click(await findButton('Mantener'));
    expect(heading()).not.toBeInTheDocument();
    await user.click(link('Premios'));
    await screen.findByRole('heading', { level: 1, name: 'Premios' });
    await user.click(link('Revisión'));
    await screen.findByText('1 de 2 completos');
    expect(heading()).not.toBeInTheDocument();
  });

  it('is not there when the server says none', async () => {
    const db = activeDb();
    db.settings.adjustWeek = (answer) => (answer.hardest = null);
    open(db);
    await screen.findByText('1 de 2 completos');
    expect(heading()).not.toBeInTheDocument();
  });
});
