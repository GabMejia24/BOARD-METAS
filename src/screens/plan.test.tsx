import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { createFakeAuth, session, sessionFor } from '@/test/fakeAuth';
import { createFakeDb, type FakeDb, seedPlan } from '@/test/fakeDb';

const config = { ok: true, url: 'https://example.supabase.co', key: 'test-key' } as const;
const NEEDS_CONNECTION = 'Necesitas conexión para guardar cambios.';

function open(path: string, db: FakeDb = createFakeDb(seedPlan())) {
  window.history.replaceState(null, '', path);
  const fake = createFakeAuth(session, db);
  render(<App config={config} client={fake.client} />);
  return { ...fake, user: userEvent.setup() };
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const findButton = (name: string | RegExp) => screen.findByRole('button', { name });
const sheet = () => within(screen.getByRole('dialog'));
const noSheet = () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
const calls = (db: FakeDb, target: string) => db.writes.filter((w) => w.target === target);

function screenWidth(wide: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: wide && query === '(min-width: 900px)',
    addEventListener() {},
    removeEventListener() {},
  }));
}

beforeEach(() => {
  localStorage.clear();
  // Only the clock is fixed; timers stay real.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-26T12:00:00Z'));
  screenWidth(false);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('loading', () => {
  it('never takes a failed load for a missing plan, and can retry', async () => {
    const db = createFakeDb(seedPlan({ status: 'active' }));
    db.fail('select', 'year_plans');
    const { user } = open('/', db);
    expect(await screen.findByText(/No se pudo cargar tu plan/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /la guía/ })).not.toBeInTheDocument();
    await user.click(button('Volver a intentar'));
    expect(await screen.findByText('Correr')).toBeInTheDocument();
  });

  it('keeps what was shown when a refresh fails, and says so', async () => {
    const { db } = open('/', createFakeDb(seedPlan({ status: 'active' })));
    await screen.findByText('Correr');
    db.fail('select', 'actions');
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect(await screen.findByText(/Sin conexión\. Datos del/)).toBeInTheDocument();
    expect(screen.getByText('Correr')).toBeInTheDocument();
  });

  it('does not let a slow old answer replace a newer one', async () => {
    const db = createFakeDb(seedPlan({ status: 'active' }));
    const { client } = open('/', db);
    await screen.findByText('Correr');
    let answerOld!: () => void;
    const real = client.from as ReturnType<typeof vi.fn>;
    type Reply = (value: unknown) => unknown;
    const original = real.getMockImplementation() as (table: string) => { then: (resolve: Reply) => unknown };
    real.mockImplementationOnce((table: string) => {
      const builder = original(table);
      const then = builder.then.bind(builder);
      builder.then = (resolve: Reply) =>
        new Promise<void>((release) => (answerOld = release)).then(() =>
          then(() => resolve({ data: [{ body: 'vieja' }], error: null })),
        );
      return builder;
    });
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    db.rows('actions')[0]!.title = 'Nadar';
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect(await screen.findByText('Nadar')).toBeInTheDocument();
    db.rows('actions')[0]!.title = 'Correr';
    await act(async () => answerOld());
    expect(screen.getByText('Nadar')).toBeInTheDocument();
  });

  it('stops a change of several writes when the account changes', async () => {
    const db = createFakeDb();
    db.hold('start_plan');
    const { user, emit } = open('/guia?paso=2', db);
    await user.type(await screen.findByLabelText('Tu meta de 2027'), 'Leer más');
    await user.click(button('Seguir'));
    act(() => emit('SIGNED_IN', sessionFor('user-other')));
    await act(async () => db.release());
    expect(calls(db, 'start_plan')).toHaveLength(1);
    expect(calls(db, 'year_plans')).toHaveLength(0);
  });

  it('still saves under StrictMode', async () => {
    const db = createFakeDb();
    window.history.replaceState(null, '', '/guia?paso=2');
    const fake = createFakeAuth(session, db);
    render(
      <StrictMode>
        <App config={config} client={fake.client} />
      </StrictMode>,
    );
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Tu meta de 2027'), 'Leer más');
    await user.click(button('Seguir'));
    await findButton('Otra área');
    expect(calls(db, 'year_plans')).toHaveLength(1);
  });

  it('keeps nothing of the previous account', async () => {
    const db = createFakeDb(seedPlan({ status: 'active' }));
    const { emit } = open('/', db);
    await screen.findByText('Correr');
    db.hold('year_plans');
    act(() => emit('SIGNED_IN', sessionFor('user-other')));
    expect(screen.queryByText('Correr')).not.toBeInTheDocument();
    expect(screen.getByText('Cargando tu plan')).toBeInTheDocument();
    db.release();
  });
});

describe('Hoy', () => {
  it('lists the habits of an active year and announces marking', async () => {
    open('/', createFakeDb(seedPlan({ status: 'active' })));
    expect(await screen.findByText('Correr')).toBeInTheDocument();
    expect(screen.getByText('Lunes, miércoles y viernes')).toBeInTheDocument();
    expect(screen.getByText('Tu año empieza el viernes 1 de enero.')).toBeInTheDocument();
    expect(screen.queryByText('Pintar la sala')).not.toBeInTheDocument();
  });

  it('invites to continue while the year is not active', async () => {
    open('/');
    expect(await screen.findByRole('link', { name: 'Continuar la guía' })).toBeInTheDocument();
  });
});

describe('guide', () => {
  it('goes from empty to active', async () => {
    const db = createFakeDb();
    const { user } = open('/guia', db);

    await user.type(await screen.findByLabelText(/final de 2031/), 'Vivir tranquilo');
    await user.click(button('Seguir'));
    await user.type(await screen.findByLabelText('Tu meta de 2027'), 'Estar en forma');
    await user.click(button('Seguir'));

    await user.click(await findButton('Salud'));
    await waitFor(() => expect(button('Salud')).toHaveAttribute('aria-pressed', 'true'));
    await user.click(button('Seguir'));

    await user.click(await findButton(/Caminar 30 minutos/));
    expect(await screen.findByText('Llevas 1 hábito.')).toBeInTheDocument();
    await user.click(button(/Correr 5 kilómetros/));
    await screen.findByRole('button', { name: /Correr 5 kilómetros.*Añadido/ });
    await user.click(button('Seguir'));

    await user.click(await findButton(/Un café favorito/));
    await screen.findByRole('button', { name: 'Quitar Un café favorito' });
    await user.click(button('Seguir'));

    expect(await screen.findByText('Tu año contará desde el 1 de enero de 2027.')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    await user.click(button('Activar mi año'));
    await waitFor(() => expect(window.location.pathname).toBe('/mandala'));
    expect(db.rows('year_plans')[0]).toMatchObject({ status: 'active', central_goal: 'Estar en forma' });
    expect(db.rows('actions')).toHaveLength(2);
    expect(db.rows('vision')[0]).toMatchObject({ body: 'Vivir tranquilo' });
  });

  it('lets the vision be skipped', async () => {
    const { user, db } = open('/guia', createFakeDb());
    await user.click(await findButton('Saltar este paso'));
    expect(await screen.findByLabelText('Tu meta de 2027')).toBeInTheDocument();
    expect(db.writes.map((w) => w.target)).toEqual(['start_plan']);
  });

  it('resumes at step 2 after the vision was skipped', async () => {
    const db = createFakeDb();
    const { user } = open('/guia', db);
    await user.click(await findButton('Saltar este paso'));
    await screen.findByLabelText('Tu meta de 2027');
    await user.click(screen.getByRole('link', { name: 'Hoy' }));
    await user.click(await screen.findByRole('link', { name: 'Continuar la guía' }));
    expect(await screen.findByLabelText('Tu meta de 2027')).toBeInTheDocument();
  });

  it('takes a blank goal as missing', async () => {
    const db = createFakeDb(seedPlan({ central_goal: '   ' }));
    const { user } = open('/guia', db);
    await screen.findByLabelText('Tu meta de 2027');
    expect(window.location.search).toBe('?paso=2');
    await user.click(screen.getByRole('link', { name: 'Hoy' }));
    window.history.pushState(null, '', '/guia?paso=6');
    act(() => void window.dispatchEvent(new PopStateEvent('popstate')));
    expect(await findButton('Activar mi año')).toBeDisabled();
    expect(screen.getByRole('link', { name: 'Escribir tu meta central' })).toBeInTheDocument();
  });

  it.each([
    [3, 'Mente', 'areas', 'insert'],
    [4, /Cocinar en casa/, 'create_habit', 'rpc'],
    [5, /Un libro nuevo/, 'rewards', 'insert'],
  ] as const)('holds Seguir and Atrás while step %i is saving, so a failure is seen', async (step, name, target, verb) => {
    const db = createFakeDb(seedPlan());
    db.fail(verb, target);
    db.hold(target);
    if (verb === 'insert') db.release();
    const { user } = open(`/guia?paso=${step}`, db);
    const chip = await findButton(name);
    db.hold(target);
    await user.click(chip);
    expect(button('Guardando')).toBeDisabled();
    expect(button('Atrás')).toBeDisabled();
    await act(async () => db.release());
    expect(await screen.findByRole('alert')).toHaveTextContent(NEEDS_CONNECTION);
    expect(button('Atrás')).toBeEnabled();
  });

  it('matches an example by title and kind', async () => {
    const db = createFakeDb(seedPlan());
    Object.assign(db.rows('actions')[0]!, { title: 'Correr 5 kilómetros' });
    const { user } = open('/guia?paso=4', db);
    expect(await findButton(/Correr 5 kilómetros.*Objetivo/)).toHaveAttribute('aria-pressed', 'false');
    // The habit with that name is the person's own: removing it asks first.
    await user.click(button('Quitar Correr 5 kilómetros'));
    expect(sheet().getByRole('button', { name: 'Archivar' })).toBeInTheDocument();
    expect(calls(db, 'delete_unused_action')).toHaveLength(0);
  });

  it.each([
    ['frequency', /Caminar 30 minutos/, { kind: 'habit', title: 'Caminar 30 minutos', icon: 'zapatilla' }],
    ['date or steps', /Correr 5 kilómetros/, { kind: 'objective', title: 'Correr 5 kilómetros', icon: 'zapatilla', due_on: '2027-06-01', size: 'medium' }],
  ])('asks before removing a chosen example whose %s was edited', async (_, name, changes) => {
    const db = createFakeDb(seedPlan());
    Object.assign(db.rows('actions')[0]!, { due_on: null, size: null }, changes);
    Object.assign(db.rows('habit_schedules')[0]!, { mode: 'times', weekdays: null, times: 4 });
    const { user } = open('/guia?paso=4', db);
    await user.click(await findButton(name));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(calls(db, 'delete_unused_action')).toHaveLength(0);
  });

  it('reopens at the first incomplete step', async () => {
    open('/guia');
    await screen.findByRole('button', { name: 'Activar mi año' });
    expect(window.location.search).toBe('?paso=6');
  });

  it('adds nothing twice when an example is tapped quickly', async () => {
    const db = createFakeDb(seedPlan());
    const { user } = open('/guia?paso=4', db);
    const example = await findButton(/Caminar 30 minutos/);
    db.hold('create_habit');
    await user.dblClick(example);
    await user.click(button(/Cocinar en casa/));
    await act(async () => db.release());
    await screen.findByRole('button', { name: /Caminar 30 minutos.*Añadido/ });
    expect(calls(db, 'create_habit')).toHaveLength(1);
    expect(calls(db, 'delete_unused_action')).toHaveLength(0);
    // A later, single tap takes it out again.
    await user.click(button(/Caminar 30 minutos.*Añadido/));
    await waitFor(() => expect(button(/Caminar 30 minutos/)).toHaveAttribute('aria-pressed', 'false'));
  });

  it('adds one area even when tapped twice', async () => {
    const db = createFakeDb(seedPlan());
    const { user } = open('/guia?paso=3', db);
    await user.dblClick(await findButton('Mente'));
    await waitFor(() => expect(button('Mente')).toHaveAttribute('aria-pressed', 'true'));
    expect(db.rows('areas').filter((a) => a.name === 'Mente')).toHaveLength(1);
  });

  it('asks before removing an area with actions', async () => {
    const db = createFakeDb(seedPlan());
    const { user } = open('/guia?paso=3', db);
    await user.click(await findButton('Salud'));
    expect(sheet().getByText(/Se archiva junto con 1 acción/)).toBeInTheDocument();
    expect(calls(db, 'remove_area')).toHaveLength(0);
    await user.click(sheet().getByRole('button', { name: 'Quitar área' }));
    await noSheet();
    expect(button('Salud')).toHaveAttribute('aria-pressed', 'false');
  });

  it('removes an empty area at once and adds an own one', async () => {
    const db = createFakeDb(seedPlan());
    db.rows('actions').splice(0);
    const { user } = open('/guia?paso=3', db);
    await user.click(await findButton('Salud'));
    await waitFor(() => expect(button('Salud')).toHaveAttribute('aria-pressed', 'false'));
    await user.click(button('Otra área'));
    await user.type(sheet().getByLabelText('Nombre del área'), 'Huerto');
    await user.click(sheet().getByRole('button', { name: 'Guardar' }));
    await noSheet();
    expect(button('Huerto')).toHaveAttribute('aria-pressed', 'true');
  });

  it('keeps the form and what was typed when saving fails', async () => {
    const db = createFakeDb();
    db.fail('rpc', 'start_plan');
    const { user } = open('/guia?paso=2', db);
    await user.type(await screen.findByLabelText('Tu meta de 2027'), 'Leer más');
    await user.click(button('Seguir'));
    expect(await screen.findByRole('alert')).toHaveTextContent(NEEDS_CONNECTION);
    expect(screen.getByLabelText('Tu meta de 2027')).toHaveValue('Leer más');
    await user.click(button('Seguir'));
    expect(await screen.findByRole('button', { name: 'Otra área' })).toBeInTheDocument();
  });

  it('cannot be sent twice while saving', async () => {
    const db = createFakeDb();
    db.hold('start_plan');
    const { user } = open('/guia?paso=2', db);
    await user.type(await screen.findByLabelText('Tu meta de 2027'), 'Leer más');
    await user.click(button('Seguir'));
    expect(button('Guardando')).toBeDisabled();
    await act(async () => db.release());
    await screen.findByRole('button', { name: 'Otra área' });
    expect(calls(db, 'start_plan')).toHaveLength(1);
  });

  it('adds an own reward, and removes it by archiving', async () => {
    const db = createFakeDb(seedPlan());
    const { user } = open('/guia?paso=5', db);
    await user.click(await findButton('Crear mi premio'));
    await user.type(sheet().getByLabelText('¿Qué premio quieres?'), 'Helado');
    await user.click(sheet().getByRole('button', { name: 'Guardar' }));
    await noSheet();
    await user.click(await findButton('Quitar Helado'));
    await waitFor(() => expect(screen.queryByText('Helado')).not.toBeInTheDocument());
    expect(db.rows('rewards').at(-1)).toMatchObject({ name: 'Helado', archived_at: expect.any(String) });
  });

  it('does not repeat a change decided on old data', async () => {
    const db = createFakeDb(seedPlan());
    const { user } = open('/guia?paso=5', db);
    await findButton(/Un libro nuevo/);
    db.fail('select', 'rewards');
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await screen.findByText(/Sin conexión\. Datos del/);
    await user.click(button(/Un libro nuevo/));
    expect(await screen.findByRole('alert')).toHaveTextContent('Actualizamos tu plan. Revísalo y vuelve a guardar.');
    expect(calls(db, 'rewards')).toHaveLength(0);
    await user.click(button(/Un libro nuevo/));
    await findButton('Quitar Un libro nuevo');
    expect(calls(db, 'rewards')).toHaveLength(1);
  });

  it('lists what is missing with a link to its step', async () => {
    const db = createFakeDb(seedPlan());
    db.rows('rewards').splice(0);
    const { user } = open('/guia?paso=6', db);
    expect(await findButton('Activar mi año')).toBeDisabled();
    await user.click(screen.getByRole('link', { name: 'Crear al menos un premio' }));
    expect(await findButton('Crear mi premio')).toBeInTheDocument();
  });

  it('offers counting from January 1 only during January', async () => {
    vi.setSystemTime(new Date('2027-01-10T12:00:00Z'));
    const db = createFakeDb(seedPlan());
    const { user } = open('/guia?paso=6', db);
    expect(await screen.findByText('Tu año contará desde el 10 de enero de 2027.')).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Contar desde el 1 de enero' }));
    expect(screen.getByText('Tu año contará desde el 1 de enero de 2027.')).toBeInTheDocument();
    await user.click(button('Activar mi año'));
    await waitFor(() => expect(calls(db, 'activate_year')[0]?.payload).toMatchObject({ p_from_day_one: true }));
  });

  it('says why the year could not be activated', async () => {
    const db = createFakeDb(seedPlan());
    db.fail('rpc', 'activate_year', { code: 'P0001', message: 'plan_incomplete' });
    const { user } = open('/guia?paso=6', db);
    await user.click(await findButton('Activar mi año'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Faltan cosas');
  });
});

describe('mandala on a phone', () => {
  it('shows nine blocks and zooms into one', async () => {
    const { user } = open('/mandala');
    await user.click(await screen.findByRole('link', { name: 'Ampliar Salud' }));
    expect(window.location.pathname).toBe('/mandala/1');
    expect(button('Correr')).toBeInTheDocument();
    await user.click(button('Volver al mandala'));
    expect(await screen.findByRole('link', { name: 'Ampliar Salud' })).toBeInTheDocument();
  });

  it('returns with the Back button', async () => {
    const { user } = open('/mandala');
    await user.click(await screen.findByRole('link', { name: 'Ampliar Salud' }));
    act(() => window.history.back());
    expect(await screen.findByRole('link', { name: 'Ampliar Salud' })).toBeInTheDocument();
  });

  it('adds a habit from an empty square, suggesting the icon', async () => {
    const db = createFakeDb(seedPlan());
    const { user } = open('/mandala/1', db);
    await user.click(await findButton('Añadir en Salud: arriba'));
    await user.click(sheet().getByRole('button', { name: /Hábito/ }));
    expect(sheet().getByText('Icono: Cruz médica')).toBeInTheDocument();
    await user.type(sheet().getByLabelText('Nombre'), 'Leer');
    expect(sheet().getByText('Icono: Libro')).toBeInTheDocument();
    await user.click(sheet().getByRole('button', { name: /Icono/ }));
    await user.click(sheet().getByRole('button', { name: 'Café' }));
    await user.type(sheet().getByLabelText('Nombre'), ' y correr');
    expect(sheet().getByText('Icono: Café')).toBeInTheDocument();
    await user.click(sheet().getByRole('button', { name: 'Guardar' }));
    await noSheet();
    expect(button('Leer y correr')).toBeInTheDocument();
    expect(db.rows('actions').at(-1)).toMatchObject({ position: 2, icon: 'cafe' });
  });

  it('adds an objective with steps and limits the date to the year', async () => {
    const db = createFakeDb(seedPlan());
    const { user } = open('/mandala/1', db);
    await user.click(await findButton('Añadir en Salud: arriba'));
    await user.click(sheet().getByRole('button', { name: /Objetivo/ }));
    const date = sheet().getByLabelText('Fecha límite');
    expect(date).toHaveAttribute('min', '2027-01-01');
    expect(date).toHaveAttribute('max', '2027-12-31');
    await user.type(sheet().getByLabelText('Nombre'), 'Carrera');
    await user.click(sheet().getByRole('button', { name: 'Guardar' }));
    expect(sheet().getByRole('alert')).toHaveTextContent('Elige la fecha límite.');
    await user.type(date, '2027-06-01');
    await user.click(sheet().getByRole('button', { name: 'Añadir un paso' }));
    await user.type(sheet().getByLabelText('Paso 1'), 'Inscribirme');
    await user.click(sheet().getByRole('button', { name: 'Guardar' }));
    await noSheet();
    expect(calls(db, 'create_objective')[0]?.payload).toMatchObject({ p_due_on: '2027-06-01', p_steps: ['Inscribirme'] });
  });

  it('closes a sheet with Escape and with Back, and returns focus', async () => {
    const { user } = open('/mandala/1');
    const empty = await findButton('Añadir en Salud: arriba');
    await user.click(empty);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await noSheet();
    expect(window.location.pathname).toBe('/mandala/1');
    await waitFor(() => expect(empty).toHaveFocus());
    await user.click(empty);
    act(() => window.history.back());
    await noSheet();
    expect(window.location.pathname).toBe('/mandala/1');
  });

  it('renames a habit, keeping the sheet open if it fails', async () => {
    const db = createFakeDb(seedPlan());
    const { user } = open('/mandala/1', db);
    await user.click(await findButton('Correr'));
    await user.click(button('Editar'));
    await user.clear(sheet().getByLabelText('Nombre'));
    await user.type(sheet().getByLabelText('Nombre'), 'Trotar');
    db.fail('update', 'actions');
    await user.click(sheet().getByRole('button', { name: 'Guardar' }));
    expect(await sheet().findByRole('alert')).toHaveTextContent(NEEDS_CONNECTION);
    expect(sheet().getByLabelText('Nombre')).toHaveValue('Trotar');
    await user.click(sheet().getByRole('button', { name: 'Guardar' }));
    await noSheet();
    expect(button('Trotar')).toBeInTheDocument();
  });

  it('returns to the whole mandala after opening an area from the centre', async () => {
    const { user } = open('/mandala');
    await user.click(await screen.findByRole('link', { name: 'Ver la meta y las áreas' }));
    await user.click(button('Área Salud'));
    expect(window.location.pathname).toBe('/mandala/1');
    act(() => window.history.back());
    expect(await screen.findByRole('link', { name: 'Ampliar Salud' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/mandala');
  });

  it('asks for the date again when it changed before confirming', async () => {
    const db = createFakeDb(seedPlan({ status: 'active' }));
    const { user } = open('/mandala/1', db);
    await user.click(await findButton('Correr'));
    await user.click(button('Cambiar frecuencia'));
    await sheet().findByText(/4 de enero/);
    db.settings.nextMonday = '2027-01-11';
    await user.click(sheet().getByRole('button', { name: 'Cambiar' }));
    expect(await sheet().findByRole('alert')).toHaveTextContent('cambió');
    expect(await sheet().findByText(/11 de enero/)).toBeInTheDocument();
    expect(db.rows('habit_schedules')).toHaveLength(1);
    await user.click(sheet().getByRole('button', { name: 'Cambiar' }));
    await noSheet();
    expect(calls(db, 'set_habit_frequency')[1]?.payload).toMatchObject({ p_from: '2027-01-11' });
  });

  it('does not move onto someone it did not show', async () => {
    const db = createFakeDb(seedPlan());
    const { user } = open('/mandala/1', db);
    await user.click(await findButton('Correr'));
    await user.click(button('Mover'));
    await user.selectOptions(sheet().getByLabelText('Casilla'), '2');
    db.rows('actions').push({ ...db.rows('actions')[1]!, id: 'other', area_id: 'salud', position: 2, title: 'Otra' });
    await user.click(sheet().getByRole('button', { name: 'Mover' }));
    expect(await sheet().findByRole('alert')).toHaveTextContent('cambió mientras tanto');
    expect(sheet().getByText('Se intercambia con «Otra».')).toBeInTheDocument();
    await user.click(sheet().getByRole('button', { name: 'Mover' }));
    await noSheet();
    expect(calls(db, 'move_action')[1]?.payload).toMatchObject({ p_expected: 'other' });
  });

  it('recovers an archived area with the actions archived with it', async () => {
    const db = createFakeDb(seedPlan());
    db.rows('actions').push({ ...db.rows('actions')[0]!, id: 'old', position: 4, title: 'Vieja', archived_at: '2026-01-01' });
    const { user } = open('/mandala/1', db);
    await user.click(await findButton('Editar área'));
    await user.click(sheet().getByRole('button', { name: 'Quitar esta área' }));
    expect(sheet().getByText(/Podrás recuperar el área y la acción desde Archivadas/)).toBeInTheDocument();
    await user.click(sheet().getByRole('button', { name: 'Quitar área' }));
    await noSheet();
    await user.click(button('Volver al mandala'));
    await user.click(await findButton('Archivadas'));
    expect(sheet().getByText('Vuelve con 1 acción')).toBeInTheDocument();
    await user.click(sheet().getByRole('button', { name: 'Recuperar el área Salud' }));
    expect(sheet().getByRole('listitem')).toHaveTextContent('Correr');
    await user.selectOptions(sheet().getByLabelText('Lugar en el mandala'), '3');
    await user.click(sheet().getByRole('button', { name: 'Recuperar' }));
    await noSheet();
    expect(db.rows('areas')[0]).toMatchObject({ position: 3, archived_at: null });
    expect(db.rows('actions').map((a) => [a.id, a.archived_at !== null])).toEqual([
      ['run', false],
      ['paint', false],
      ['old', true],
    ]);
  });

  it('saves the step left in the box, and keeps what is typed while adding', async () => {
    const db = createFakeDb(seedPlan());
    const { user } = open('/mandala/2', db);
    await user.click(await findButton('Pintar la sala'));
    await user.click(button('Editar'));
    const box = () => sheet().getByLabelText('Paso nuevo');
    await user.type(box(), 'Lijar');
    db.hold('objective_steps');
    await user.click(sheet().getByRole('button', { name: 'Añadir' }));
    await user.clear(box());
    await user.type(box(), 'Pintar');
    await act(async () => db.release());
    await waitFor(() => expect(sheet().getByDisplayValue('Lijar')).toBeInTheDocument());
    expect(box()).toHaveValue('Pintar');
    await user.click(sheet().getByRole('button', { name: 'Guardar' }));
    await noSheet();
    expect(db.rows('objective_steps').map((s) => s.title)).toContain('Pintar');
  });

  it('sends only what was changed in an old form', async () => {
    const db = createFakeDb(seedPlan());
    const { user } = open('/mandala/2', db);
    await user.click(await findButton('Pintar la sala'));
    await user.click(button('Editar'));
    // Changed on another device while the form is open.
    Object.assign(db.rows('actions')[1]!, { due_on: '2027-05-05', icon: 'casa' });
    await user.type(sheet().getByLabelText('Nombre'), ' grande');
    await user.click(sheet().getByRole('button', { name: 'Guardar' }));
    await noSheet();
    expect(calls(db, 'actions')[0]?.payload).toEqual({ title: 'Pintar la sala grande' });
    expect(db.rows('actions')[1]).toMatchObject({ due_on: '2027-05-05', icon: 'casa' });
  });

  it('does not overwrite the goal when only the vision was changed', async () => {
    const db = createFakeDb(seedPlan());
    const { user } = open('/mandala/0', db);
    await user.click(await findButton('Editar meta y visión'));
    db.rows('year_plans')[0]!.central_goal = 'Cambiada en otro lado';
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await user.type(sheet().getByLabelText(/final de 2031/), ' siempre');
    await user.click(sheet().getByRole('button', { name: 'Guardar' }));
    await noSheet();
    expect(calls(db, 'year_plans')).toHaveLength(0);
    expect(db.rows('vision')[0]).toMatchObject({ body: 'Vivir con calma siempre' });
  });

  it('never fills a square before the objective is completed', async () => {
    const db = createFakeDb(seedPlan({ status: 'active' }));
    for (const step of db.rows('objective_steps')) step.done = true;
    open('/mandala/2', db);
    expect((await findButton('Pintar la sala, 95 %')).querySelector('.ink')).toHaveStyle({ transform: 'scaleY(0.95)' });
  });

  it('shows from when a new frequency applies, and then the pending change', async () => {
    vi.setSystemTime(new Date('2027-03-04T12:00:00Z'));
    const db = createFakeDb(seedPlan({ status: 'active', timezone: 'UTC', starts_on: '2027-01-01' }));
    db.settings.nextMonday = '2027-03-08';
    const { user } = open('/mandala/1', db);
    await user.click(await findButton('Correr'));
    await user.click(button('Cambiar frecuencia'));
    expect(await sheet().findByText(/vale desde el lunes 8 de marzo/)).toBeInTheDocument();
    await user.click(sheet().getByRole('button', { name: 'Veces por semana' }));
    await user.click(sheet().getByRole('button', { name: '4' }));
    await user.click(sheet().getByRole('button', { name: 'Cambiar' }));
    await noSheet();
    expect(screen.getByText('Desde el lunes 8 de marzo: 4 veces por semana')).toBeInTheDocument();
    expect(screen.getByText('Lunes, miércoles y viernes')).toBeInTheDocument();
  });

  it('does not offer a change when no Monday is left', async () => {
    const db = createFakeDb(seedPlan({ status: 'active' }));
    db.settings.nextMonday = null;
    const { user } = open('/mandala/1', db);
    await user.click(await findButton('Correr'));
    await user.click(button('Cambiar frecuencia'));
    expect(await sheet().findByText(/no queda ningún lunes/)).toBeInTheDocument();
    expect(sheet().queryByRole('button', { name: 'Cambiar' })).not.toBeInTheDocument();
  });

  it('moves onto an occupied square by swapping, and says with what', async () => {
    const db = createFakeDb(seedPlan());
    const { user } = open('/mandala/1', db);
    await user.click(await findButton('Correr'));
    await user.click(button('Mover'));
    await user.selectOptions(sheet().getByLabelText('Área'), 'Hogar');
    await user.selectOptions(sheet().getByLabelText('Casilla'), '1');
    expect(sheet().getByText('Se intercambia con «Pintar la sala».')).toBeInTheDocument();
    await user.click(sheet().getByRole('button', { name: 'Mover' }));
    await noSheet();
    expect(db.rows('actions').map((a) => [a.id, a.area_id])).toEqual([
      ['run', 'hogar'],
      ['paint', 'salud'],
    ]);
    expect(button('Pintar la sala')).toBeInTheDocument();
  });

  it.each([
    ['archive_action', ['Correr'], 'Quitar', 'Archivar'],
    ['pause_habit', ['Correr'], 'Pausar', 'Pausar'],
    ['remove_area', ['Editar área'], 'Quitar esta área', 'Quitar área'],
  ])('leaves everything as it was when %s would take back spent points', async (rpc, first, open_, confirm) => {
    const db = createFakeDb(seedPlan({ status: 'active', timezone: 'UTC', starts_on: '2027-01-01' }));
    db.fail('rpc', rpc, { code: 'P0001', message: 'points_spent' });
    const { user } = open('/mandala/1', db);
    for (const name of first) await user.click(await findButton(name));
    await user.click(await findButton(open_));
    if (rpc === 'pause_habit') await user.click(sheet().getByText('Sin fecha'));
    await user.click(sheet().getByRole('button', { name: confirm }));
    expect(await sheet().findByRole('alert')).toHaveTextContent(
      'Este cambio te quitaría puntos que ya gastaste. Si es de esta semana, inténtalo desde el lunes.',
    );
    expect(db.rows('actions')[0]).toMatchObject({ area_id: 'salud' });
    expect(db.rows('actions')[0]!.archived_at ?? null).toBeNull();
    expect(db.rows('areas').find((a) => a.id === 'salud')!.archived_at ?? null).toBeNull();
  });

  it('archives and restores to a free square', async () => {
    const db = createFakeDb(seedPlan());
    const { user } = open('/mandala/1', db);
    await user.click(await findButton('Correr'));
    await user.click(button('Quitar'));
    await user.click(sheet().getByRole('button', { name: 'Archivar' }));
    await noSheet();
    expect(screen.queryByRole('button', { name: 'Correr' })).not.toBeInTheDocument();
    await user.click(button('Área Salud'));
    await user.click(screen.getByRole('button', { name: 'Archivadas (1)' }));
    await user.click(sheet().getByRole('button', { name: 'Recuperar Correr' }));
    await user.selectOptions(sheet().getByLabelText('Casilla'), '3');
    await user.click(sheet().getByRole('button', { name: 'Recuperar' }));
    await noSheet();
    expect(button('Correr')).toBeInTheDocument();
    expect(db.rows('actions')[0]).toMatchObject({ position: 3, archived_at: null });
  });

  it('deletes an action without records and closes the sheet', async () => {
    const db = createFakeDb(seedPlan());
    const { user } = open('/mandala/1', db);
    await user.click(await findButton('Correr'));
    await user.click(button('Quitar'));
    await user.click(sheet().getByRole('button', { name: 'Borrar' }));
    await noSheet();
    expect(window.location.pathname).toBe('/mandala/1');
    expect(db.rows('actions')).toHaveLength(1);
  });

  it('only archives an action with records', async () => {
    const db = createFakeDb({ ...seedPlan(), habit_logs: [{ plan_id: 'plan', action_id: 'run', day: '2027-01-01' }] });
    const { user } = open('/mandala/1', db);
    await user.click(await findButton('Correr'));
    await user.click(button('Quitar'));
    expect(sheet().getByRole('button', { name: 'Archivar' })).toBeInTheDocument();
    expect(sheet().queryByRole('button', { name: 'Borrar' })).not.toBeInTheDocument();
  });

  it('deletes an archived action only after confirming', async () => {
    const db = createFakeDb(seedPlan());
    db.rows('actions')[0]!.archived_at = '2026-12-01T00:00:00Z';
    const { user } = open('/mandala', db);
    await user.click(await findButton('Archivadas'));
    await user.click(sheet().getByRole('button', { name: 'Borrar Correr' }));
    expect(calls(db, 'delete_unused_action')).toHaveLength(0);
    await user.click(sheet().getByRole('button', { name: 'Sí, borrar Correr' }));
    expect(await sheet().findByText('No tienes acciones archivadas.')).toBeInTheDocument();
  });

  it('edits and reorders the steps of an objective', async () => {
    const db = createFakeDb(seedPlan());
    const { user } = open('/mandala/2', db);
    await user.click(await findButton('Pintar la sala'));
    expect(screen.getByRole('checkbox', { name: 'Comprar pintura' })).toBeDisabled();
    await user.click(button('Editar'));
    await user.click(sheet().getByRole('button', { name: 'Bajar Comprar pintura' }));
    await waitFor(() => expect(db.rows('objective_steps')[0]).toMatchObject({ position: 2 }));
    await user.type(sheet().getByLabelText('Paso nuevo'), 'Pintar');
    await user.click(sheet().getByRole('button', { name: 'Añadir' }));
    await waitFor(() => expect(sheet().getByLabelText('Paso nuevo')).toHaveValue(''));
    await user.click(sheet().getByRole('button', { name: 'Borrar Cubrir muebles' }));
    await waitFor(() => expect(db.rows('objective_steps')).toHaveLength(2));
    await user.clear(sheet().getByLabelText('Paso 1'));
    await user.type(sheet().getByLabelText('Paso 1'), 'Comprar rodillo');
    await user.click(sheet().getByRole('button', { name: 'Guardar' }));
    await noSheet();
    expect(screen.getByRole('checkbox', { name: 'Comprar rodillo' })).toBeInTheDocument();
  });

  it('marks steps when the year is active and inks the square', async () => {
    const db = createFakeDb(seedPlan({ status: 'active' }));
    const { user } = open('/mandala/2', db);
    await user.click(await findButton('Pintar la sala'));
    await user.click(screen.getByRole('checkbox', { name: 'Comprar pintura' }));
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Comprar pintura' })).toBeChecked());
    expect(button('Pintar la sala, 50 %').querySelector('.ink')).toHaveStyle({ transform: 'scaleY(0.5)' });
  });

  it('renames, moves and removes an area', async () => {
    const db = createFakeDb(seedPlan());
    const { user } = open('/mandala/1', db);
    await user.click(await findButton('Editar área'));
    await user.clear(sheet().getByLabelText('Nombre del área'));
    await user.type(sheet().getByLabelText('Nombre del área'), 'Cuerpo');
    await user.selectOptions(sheet().getByLabelText('Lugar en el mandala'), '2');
    await user.click(sheet().getByRole('button', { name: 'Guardar' }));
    await noSheet();
    expect(db.rows('areas').map((a) => [a.name, a.position])).toEqual([
      ['Cuerpo', 2],
      ['Hogar', 1],
    ]);
    await user.click(button('Editar área'));
    await user.click(sheet().getByRole('button', { name: 'Quitar esta área' }));
    await user.click(sheet().getByRole('button', { name: 'Quitar área' }));
    await noSheet();
    expect(window.location.pathname).toBe('/mandala/1');
  });

  it('edits the goal and vision from the centre', async () => {
    const db = createFakeDb(seedPlan());
    const { user } = open('/mandala/0', db);
    await user.click(await findButton('Editar meta y visión'));
    await user.clear(sheet().getByLabelText('Tu meta de 2027'));
    await user.type(sheet().getByLabelText('Tu meta de 2027'), 'Dormir bien');
    await user.click(sheet().getByRole('button', { name: 'Guardar' }));
    await noSheet();
    expect(button('Meta de 2027: Dormir bien')).toBeInTheDocument();
  });

  it('offers no editing when the year is closed, except the vision', async () => {
    const db = createFakeDb(seedPlan({ status: 'closed' }));
    const { user } = open('/mandala/1', db);
    await user.click(await findButton('Correr'));
    for (const name of ['Editar', 'Cambiar frecuencia', 'Mover', 'Quitar', /Añadir/]) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    await user.click(button('Volver al mandala'));
    await user.click(await screen.findByRole('link', { name: 'Ver la meta y las áreas' }));
    expect(button('Editar visión')).toBeInTheDocument();
  });

  it('falls back to the mandala for an unknown block', async () => {
    open('/mandala/12');
    await screen.findByRole('link', { name: 'Ampliar Salud' });
    expect(window.location.pathname).toBe('/mandala');
  });
});

describe('mandala on a wide screen', () => {
  it.each([
    [false, 'smooth'],
    [true, 'auto'],
  ])('brings the detail under the mandala into view (reduced motion: %s)', async (reduced, behavior) => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(min-width: 900px)' || (reduced && query.includes('reduced-motion')),
      addEventListener() {},
      removeEventListener() {},
    }));
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const { user } = open('/mandala');
    await screen.findByRole('button', { name: 'Correr' });
    expect(scroll).not.toHaveBeenCalled();
    await user.click(button('Correr'));
    expect(scroll).toHaveBeenCalledWith({ behavior, block: 'nearest' });
  });

  it('shows the 81 squares with the detail beside them', async () => {
    screenWidth(true);
    const { user } = open('/mandala');
    await user.click(await findButton('Correr'));
    expect(document.querySelectorAll('.cell')).toHaveLength(81);
    expect(within(screen.getByRole('region', { name: 'Correr' })).getByText('Lunes, miércoles y viernes')).toBeInTheDocument();
    expect(button('Pintar la sala')).toBeInTheDocument();
  });
});
