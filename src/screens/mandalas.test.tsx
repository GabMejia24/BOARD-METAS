import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { createFakeAuth, session } from '@/test/fakeAuth';
import { createFakeDb, type FakeDb, seedPlan } from '@/test/fakeDb';

const config = { ok: true, url: 'https://example.supabase.co', key: 'test-key' } as const;

/** An active year on a Wednesday with two mandalas; the second saves money and goes out to eat. */
function twoDb() {
  const seed = seedPlan({ status: 'active', timezone: 'UTC', starts_on: '2027-01-01' });
  const run = seed.actions![0]!;
  const schedule = seed.habit_schedules![0]!;
  seed.mandalas!.push({ ...seed.mandalas![0]!, id: 'money', position: 2, name: 'Finanzas', icon: 'moneda', goal: 'Juntar un fondo' });
  seed.areas!.push({ ...seed.areas![0]!, id: 'save', mandala_id: 'money', position: 1, name: 'Ahorro', icon: 'cartera' });
  seed.actions!.push({ ...run, id: 'keep', area_id: 'save', position: 1, title: 'Ahorrar' });
  seed.habit_schedules!.push({ ...schedule, id: 's2', action_id: 'keep', weekdays: [1, 2, 3, 4, 5, 6, 7] });
  return createFakeDb({ ...seed, habit_logs: [] });
}

function open(path: string, db: FakeDb = twoDb()) {
  window.history.replaceState(null, '', path);
  const fake = createFakeAuth(session, db);
  render(<App config={config} client={fake.client} />);
  return { db, user: userEvent.setup() };
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const findButton = (name: string | RegExp) => screen.findByRole('button', { name });
const link = (name: string | RegExp) => screen.getByRole('link', { name });
const sheet = () => within(screen.getByRole('dialog'));
const noSheet = () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
const calls = (db: FakeDb, target: string) => db.writes.filter((w) => w.target === target);
const address = () => window.location.pathname + window.location.search;
const back = () => act(async () => window.history.back());

function screenWidth(wide: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: wide && query === '(min-width: 900px)',
    addEventListener() {},
    removeEventListener() {},
  }));
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-03-10T12:00:00Z'));
  screenWidth(false);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('choosing a mandala', () => {
  it('shows only a discreet way to add one while there is just one', async () => {
    open('/mandala', createFakeDb(seedPlan()));
    expect(await findButton('Nuevo mandala')).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Tus mandalas' })).not.toBeInTheDocument();
  });

  it('keeps the choice in the address through links, sheets and Back', async () => {
    const { user } = open('/mandala');
    expect(await screen.findByRole('link', { name: 'Ampliar Salud' })).toBeInTheDocument();
    await user.click(link('Finanzas'));
    expect(address()).toBe('/mandala?m=money');
    expect(link('Finanzas')).toHaveAttribute('aria-current', 'true');
    expect(screen.queryByRole('link', { name: 'Ampliar Salud' })).not.toBeInTheDocument();

    await user.click(link('Ampliar Ahorro'));
    expect(address()).toBe('/mandala/1?m=money');
    await user.click(button(/^Añadir en Ahorro: arriba$/));
    expect(sheet().getByRole('heading', { name: 'Añadir en Ahorro' })).toBeInTheDocument();
    expect(address()).toBe('/mandala/1?m=money');
    await back();
    await noSheet();
    expect(address()).toBe('/mandala/1?m=money');
    await back();
    expect(await screen.findByRole('link', { name: 'Ampliar Ahorro' })).toBeInTheDocument();
    expect(address()).toBe('/mandala?m=money');
  });

  it('falls back to the first one for an unknown address', async () => {
    open('/mandala?m=gone');
    expect(await screen.findByRole('link', { name: 'Ampliar Salud' })).toBeInTheDocument();
  });
});

describe('a new mandala', () => {
  it('opens once saved, invites to add an area, and Back returns', async () => {
    const { user, db } = open('/mandala');
    await user.click(await findButton('Nuevo mandala'));
    await user.click(sheet().getByRole('button', { name: 'Crear' }));
    expect(sheet().getByRole('alert')).toHaveTextContent('Ponle un nombre');
    await user.type(sheet().getByLabelText('Nombre del mandala'), 'Estudios');
    await user.type(sheet().getByLabelText('Tu meta de 2027'), 'Aprender inglés');
    await user.click(sheet().getByRole('button', { name: 'Crear' }));
    await noSheet();
    const created = db.rows('mandalas').at(-1)!;
    expect(created).toMatchObject({ name: 'Estudios', goal: 'Aprender inglés', position: 3 });
    expect(address()).toBe(`/mandala?m=${created.id}`);
    await user.click(button('Añadir la primera área'));
    await user.type(sheet().getByLabelText('Nombre del área'), 'Idiomas');
    await user.click(sheet().getByRole('button', { name: 'Guardar' }));
    await noSheet();
    expect(db.rows('areas').at(-1)).toMatchObject({ name: 'Idiomas', mandala_id: created.id });
    await back();
    expect(await screen.findByRole('link', { name: 'Ampliar Salud' })).toBeInTheDocument();
  });

  it('explains the limit of four', async () => {
    const db = twoDb();
    const base = db.rows('mandalas')[0]!;
    db.rows('mandalas').push({ ...base, id: 'c', position: 3, name: 'C' }, { ...base, id: 'd', position: 4, name: 'D' });
    const { user } = open('/mandala', db);
    await user.click(await findButton('Nuevo mandala'));
    expect(sheet().getByText(/hasta 4 mandalas/)).toBeInTheDocument();
    expect(sheet().queryByRole('button', { name: 'Crear' })).not.toBeInTheDocument();
  });
});

describe('archiving a mandala', () => {
  it('says what goes, and brings back exactly that', async () => {
    const { user, db } = open('/mandala/0?m=money');
    await user.click(await findButton('Editar meta y visión'));
    await user.click(sheet().getByRole('button', { name: 'Archivar este mandala' }));
    expect(sheet().getByText(/Se archiva con 1 área y 1 acción/)).toBeInTheDocument();
    await user.click(sheet().getByRole('button', { name: 'Archivar' }));
    await noSheet();
    expect(address()).toBe('/mandala');
    expect(screen.queryByRole('link', { name: 'Finanzas' })).not.toBeInTheDocument();

    await user.click(await findButton('Archivadas'));
    expect(sheet().getByText('Vuelve con 1 área y 1 acción')).toBeInTheDocument();
    expect(sheet().queryByText('Ahorro')).not.toBeInTheDocument();
    await user.click(sheet().getByRole('button', { name: 'Recuperar el mandala Finanzas' }));
    await waitFor(() => expect(db.rows('actions').find((a) => a.id === 'keep')).toMatchObject({ archived_at: null }));
    expect(db.rows('areas').find((a) => a.id === 'save')).toMatchObject({ archived_at: null });
  });

  it('says why it cannot come back yet when that would take back spent points', async () => {
    const { user, db } = open('/mandala/0?m=money');
    await user.click(await findButton('Editar meta y visión'));
    await user.click(sheet().getByRole('button', { name: 'Archivar este mandala' }));
    await user.click(sheet().getByRole('button', { name: 'Archivar' }));
    await noSheet();
    await user.click(await findButton('Archivadas'));
    db.fail('rpc', 'restore_mandala', { code: 'P0001', message: 'points_spent' });
    await user.click(sheet().getByRole('button', { name: 'Recuperar el mandala Finanzas' }));
    expect(await sheet().findByRole('alert')).toHaveTextContent(
      'Este cambio te quitaría puntos que ya gastaste. Si es de esta semana, inténtalo desde el lunes.',
    );
  });

  it('is not offered for the only one', async () => {
    const { user } = open('/mandala/0', createFakeDb(seedPlan()));
    await user.click(await findButton('Editar meta y visión'));
    expect(sheet().queryByRole('button', { name: 'Archivar este mandala' })).not.toBeInTheDocument();
  });
});

describe('moving across mandalas', () => {
  it('takes an action to an area of the other one', async () => {
    const { user, db } = open('/mandala/1');
    await user.click(await findButton('Correr'));
    await user.click(button('Mover'));
    await user.selectOptions(sheet().getByLabelText('Mandala'), 'money');
    expect(sheet().getByLabelText('Área')).toHaveValue('save');
    await user.click(sheet().getByRole('button', { name: 'Mover' }));
    await noSheet();
    expect(db.rows('actions')[0]).toMatchObject({ area_id: 'save' });
  });

  it('takes an area to the other one, without swapping unasked', async () => {
    const { user, db } = open('/mandala/1');
    await user.click(await findButton('Editar área'));
    await user.selectOptions(sheet().getByLabelText('Mandala'), 'money');
    await user.click(sheet().getByRole('button', { name: 'Guardar' }));
    await noSheet();
    expect(calls(db, 'move_area_to')[0]?.payload).toEqual({
      p_area: 'salud',
      p_mandala: 'money',
      p_position: 2,
      p_expected: null,
    });
  });
});

describe('clash warnings', () => {
  async function addHabit(user: ReturnType<typeof userEvent.setup>, title: string) {
    await user.click(await findButton(/^Añadir en Salud: arriba$/));
    await user.click(sheet().getByRole('button', { name: /Hábito/ }));
    await user.type(sheet().getByLabelText('Nombre'), title);
    await user.click(sheet().getByRole('button', { name: 'Guardar' }));
  }

  it('warns before saving, goes back with what was typed, and lets it through', async () => {
    const { user, db } = open('/mandala/1');
    await addHabit(user, 'Salir a comer');
    expect(sheet().getByText('«Salir a comer» choca con «Ahorrar» (Finanzas)')).toBeInTheDocument();
    expect(calls(db, 'create_habit')).toHaveLength(0);
    await user.click(sheet().getByRole('button', { name: 'Volver' }));
    expect(sheet().getByLabelText('Nombre')).toHaveValue('Salir a comer');
    await user.click(sheet().getByRole('button', { name: 'Guardar' }));
    await user.click(sheet().getByRole('button', { name: 'Guardar igual' }));
    await noSheet();
    expect(calls(db, 'create_habit')).toHaveLength(1);
  });

  it('offers to keep the habit already there', async () => {
    const { user, db } = open('/mandala/1');
    await addHabit(user, 'Ahorrar 100 pesos');
    await user.click(sheet().getByRole('button', { name: 'Usar el que ya tengo' }));
    await noSheet();
    expect(calls(db, 'create_habit')).toHaveLength(0);
  });

  it('returns to the form when saving from the warning fails', async () => {
    const { user, db } = open('/mandala/1');
    db.fail('rpc', 'create_habit');
    await addHabit(user, 'Salir a comer');
    await user.click(sheet().getByRole('button', { name: 'Guardar igual' }));
    expect(await sheet().findByRole('alert')).toHaveTextContent('Necesitas conexión');
    expect(sheet().getByLabelText('Nombre')).toHaveValue('Salir a comer');
  });

  it('sends the minutes, and warns about a day that does not fit', async () => {
    const { user, db } = open('/mandala/1');
    await user.click(await findButton('Correr'));
    await user.click(button('Editar'));
    const minutes = sheet().getByLabelText('¿Cuánto te toma?');
    await user.type(minutes, '900');
    await user.click(sheet().getByRole('button', { name: 'Guardar' }));
    expect(sheet().getByRole('alert')).toHaveTextContent('entre 1 y 600');
    await user.clear(minutes);
    await user.type(minutes, '200');
    await user.click(sheet().getByRole('button', { name: 'Guardar' }));
    expect(sheet().getByText(/juntan más de 3 horas/)).toBeInTheDocument();
    await user.click(sheet().getByRole('button', { name: 'Guardar igual' }));
    await noSheet();
    expect(db.rows('actions')[0]).toMatchObject({ minutes: 200 });
  });

  it('can be marked by hand, listed and dismissed', async () => {
    const { user, db } = open('/mandala/1');
    await user.click(await findButton('Correr'));
    expect(screen.queryByRole('heading', { name: 'Choca con…' })).not.toBeInTheDocument();
    await user.click(button('Marcar un choque'));
    await user.selectOptions(sheet().getByLabelText('Choca con'), 'keep');
    await user.click(sheet().getByRole('button', { name: 'Guardar' }));
    await noSheet();
    expect(await screen.findByText('Tú marcaste que chocan.')).toBeInTheDocument();
    await user.click(button('No chocan: «Ahorrar» (Finanzas)'));
    await waitFor(() => expect(screen.queryByText('Tú marcaste que chocan.')).not.toBeInTheDocument());
    expect(db.rows('action_links')).toEqual([expect.objectContaining({ action_a: 'keep', action_b: 'run', kind: 'ok' })]);
  });

  it('gathers them all from the goal, and says when there are none', async () => {
    const { user } = open('/mandala/0');
    await user.click(await findButton('Revisar choques'));
    expect(sheet().getByText('No encontramos choques entre tus acciones.')).toBeInTheDocument();
  });
});

describe('Hoy with two mandalas', () => {
  it('names each one, filters, and counts the day as complete only with all', async () => {
    const { user, db } = open('/');
    const run = await findButton(/^Correr/);
    const keep = button(/^Ahorrar/);
    expect(run).toHaveTextContent('Estar en forma · Salud');
    expect(keep).toHaveTextContent('Finanzas · Ahorro');
    const filter = within(screen.getByRole('group', { name: 'Mandala que ves' }));
    await user.click(filter.getByRole('button', { name: 'Finanzas' }));
    expect(screen.queryByRole('button', { name: /^Correr/ })).not.toBeInTheDocument();
    await user.click(button(/^Ahorrar/));
    await waitFor(() => expect(db.rows('habit_logs')).toHaveLength(1));
    expect(screen.queryByText('Día completo. Bien hecho.')).not.toBeInTheDocument();
    await user.click(filter.getByRole('button', { name: 'Todos' }));
    await user.click(button(/^Correr/));
    expect(await screen.findByText('Día completo. Bien hecho.')).toBeInTheDocument();
  });

  it('has no filter and no names with one mandala', async () => {
    open('/', createFakeDb(seedPlan({ status: 'active', timezone: 'UTC', starts_on: '2027-01-01' })));
    expect(await findButton(/^Correr/)).not.toHaveTextContent('Estar en forma');
    expect(screen.queryByRole('group', { name: 'Mandala que ves' })).not.toBeInTheDocument();
  });
});

describe('the guide with two mandalas', () => {
  /** Still in preparation, so the guide is open; the second mandala saves money. */
  function preparing() {
    const db = twoDb();
    Object.assign(db.rows('year_plans')[0]!, { status: 'preparation' });
    return db;
  }
  const example = (name: RegExp) => findButton(name);

  it('works on the first one', async () => {
    const db = preparing();
    open('/guia?paso=3', db);
    expect(await screen.findByText('Llevas 2 áreas de 8.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ahorro' })).not.toBeInTheDocument();
  });

  it('opens at the actions while the first one has none, whatever the others have', async () => {
    const db = preparing();
    db.rows('actions').splice(0, 2);
    open('/guia', db);
    await screen.findByText('Llevas 0 hábitos.');
    expect(window.location.search).toBe('?paso=4');
  });

  it.each([
    ['minutes', (db: FakeDb) => Object.assign(db.rows('actions')[0]!, { minutes: 20 })],
    ['a link', (db: FakeDb) => db.rows('action_links').push({ plan_id: 'plan', action_a: 'keep', action_b: 'run', kind: 'ok' })],
  ])('asks before removing a suggestion that has %s', async (_, customise) => {
    const db = preparing();
    Object.assign(db.rows('actions')[0]!, { title: 'Caminar 30 minutos', icon: 'zapatilla' });
    customise(db);
    const { user } = open('/guia?paso=4', db);
    await user.click(await example(/Caminar 30 minutos.*Añadido/));
    expect(sheet().getByRole('button', { name: 'Archivar' })).toBeInTheDocument();
    expect(calls(db, 'delete_unused_action')).toHaveLength(0);
  });

  it('keeps the goal on the mandala it was written about', async () => {
    const db = preparing();
    const { user } = open('/guia?paso=2', db);
    const field = await screen.findByLabelText('Tu meta de 2027');
    await user.clear(field);
    await user.type(field, 'Correr una carrera');
    // Another device archives that mandala meanwhile.
    Object.assign(db.rows('mandalas')[0]!, { archived_at: '2027-03-10T10:00:00Z' });
    await user.click(button('Seguir'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Ese mandala está archivado');
    expect(db.rows('mandalas')[1]).toMatchObject({ goal: 'Juntar un fondo' });
    expect(window.location.search).toBe('?paso=2');
  });

  it('warns before adding a suggestion that clashes, and adds it on request', async () => {
    const db = preparing();
    const { user } = open('/guia?paso=4', db);
    db.rows('actions').find((a) => a.id === 'keep')!.title = 'Salir a comer';
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    await user.click(await example(/Cocinar en casa/));
    expect(sheet().getByText('«Cocinar en casa» choca con «Salir a comer» (Finanzas)')).toBeInTheDocument();
    expect(calls(db, 'create_habit')).toHaveLength(0);
    await back();
    await noSheet();
    await user.click(await example(/Cocinar en casa/));
    await user.click(sheet().getByRole('button', { name: 'Guardar igual' }));
    await noSheet();
    expect(calls(db, 'create_habit')).toHaveLength(1);
    // Nothing clashes with this one: a single tap.
    await user.click(await example(/Estirar 10 minutos/));
    await waitFor(() => expect(calls(db, 'create_habit')).toHaveLength(2));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('offers to keep what is there instead of a repeated suggestion', async () => {
    const db = preparing();
    db.rows('actions').find((a) => a.id === 'keep')!.title = 'Caminar 45 minutos';
    const { user } = open('/guia?paso=4', db);
    await user.click(await example(/Caminar 30 minutos/));
    await user.click(sheet().getByRole('button', { name: 'Usar el que ya tengo' }));
    await noSheet();
    expect(calls(db, 'create_habit')).toHaveLength(0);
  });
});

describe('choosing a place in another mandala', () => {
  it('lets an occupied one be chosen for an area, to swap', async () => {
    const { user, db } = open('/mandala/1');
    await user.click(await findButton('Editar área'));
    await user.selectOptions(sheet().getByLabelText('Mandala'), 'money');
    const place = sheet().getByLabelText('Lugar en el mandala');
    expect(place).toHaveValue('2');
    await user.selectOptions(place, '1');
    expect(place).toHaveValue('1');
    await user.click(sheet().getByRole('button', { name: 'Guardar' }));
    await noSheet();
    expect(calls(db, 'move_area_to')[0]?.payload).toMatchObject({ p_mandala: 'money', p_position: 1, p_expected: 'save' });
  });

  it('suggests a free square again when the mandala of a moved action changes', async () => {
    const { user } = open('/mandala/1');
    await user.click(await findButton('Correr'));
    await user.click(button('Mover'));
    await user.selectOptions(sheet().getByLabelText('Casilla'), '3');
    await user.selectOptions(sheet().getByLabelText('Mandala'), 'money');
    const square = sheet().getByLabelText('Casilla');
    expect(square).toHaveValue('2');
    await user.selectOptions(square, '1');
    expect(square).toHaveValue('1');
    expect(sheet().getByText('Se intercambia con «Ahorrar».')).toBeInTheDocument();
  });

  it('restores an area into the other one', async () => {
    const db = twoDb();
    Object.assign(db.rows('areas')[1]!, { archived_at: '2027-03-01T00:00:00Z' });
    const { user } = open('/mandala', db);
    await user.click(await findButton('Archivadas'));
    await user.click(sheet().getByRole('button', { name: 'Recuperar el área Hogar' }));
    await user.selectOptions(sheet().getByLabelText('Mandala'), 'money');
    await user.click(sheet().getByRole('button', { name: 'Recuperar' }));
    await waitFor(() => expect(db.rows('areas')[1]).toMatchObject({ mandala_id: 'money', archived_at: null }));
    expect(calls(db, 'restore_area_to')[0]?.payload).toEqual({ p_area: 'hogar', p_mandala: 'money', p_position: 2 });
  });

  it('restores an action into the other one', async () => {
    const db = twoDb();
    Object.assign(db.rows('actions')[0]!, { archived_at: '2027-03-01T00:00:00Z' });
    const { user } = open('/mandala', db);
    await user.click(await findButton('Archivadas'));
    await user.click(sheet().getByRole('button', { name: 'Recuperar Correr' }));
    await user.selectOptions(sheet().getByLabelText('Mandala'), 'money');
    expect(sheet().getByLabelText('Área')).toHaveValue('save');
    await user.click(sheet().getByRole('button', { name: 'Recuperar' }));
    await waitFor(() => expect(db.rows('actions')[0]).toMatchObject({ area_id: 'save', archived_at: null }));
  });
});

describe('the warning when editing', () => {
  it('names both, offers to keep the one there when renaming, and saves nothing', async () => {
    const { user, db } = open('/mandala/1');
    await user.click(await findButton('Correr'));
    await user.click(button('Editar'));
    await user.clear(sheet().getByLabelText('Nombre'));
    await user.type(sheet().getByLabelText('Nombre'), 'Ahorrar');
    await user.click(sheet().getByRole('button', { name: 'Guardar' }));
    expect(sheet().getByText('«Ahorrar» choca con «Ahorrar» (Finanzas)')).toBeInTheDocument();
    await user.click(sheet().getByRole('button', { name: 'Usar el que ya tengo' }));
    await noSheet();
    expect(db.rows('actions')[0]).toMatchObject({ title: 'Correr' });
  });

  it('appears on moving, without that offer', async () => {
    const db = twoDb();
    db.rows('actions')[0]!.title = 'Ahorrar';
    const { user } = open('/mandala/1', db);
    await user.click(await findButton('Ahorrar'));
    await user.click(button('Mover'));
    await user.click(sheet().getByRole('button', { name: 'Mover' }));
    expect(sheet().getByText('«Ahorrar» choca con «Ahorrar» (Finanzas)')).toBeInTheDocument();
    expect(sheet().queryByRole('button', { name: 'Usar el que ya tengo' })).not.toBeInTheDocument();
    expect(calls(db, 'move_action')).toHaveLength(0);
    await user.click(sheet().getByRole('button', { name: 'Guardar igual' }));
    await noSheet();
    expect(calls(db, 'move_action')).toHaveLength(1);
  });

  it('appears on changing the frequency', async () => {
    const db = twoDb();
    Object.assign(db.rows('actions')[0]!, { minutes: 300 });
    Object.assign(db.rows('habit_schedules')[0]!, { mode: 'times', weekdays: null, times: 3 });
    db.settings.nextMonday = '2027-03-15';
    const { user } = open('/mandala/1', db);
    await user.click(await findButton('Correr'));
    await user.click(button('Cambiar frecuencia'));
    await user.click(await sheet().findByRole('button', { name: '6' }));
    await user.click(await sheet().findByRole('button', { name: 'Cambiar' }));
    expect(sheet().getByText(/juntan más de 3 horas/)).toBeInTheDocument();
    expect(calls(db, 'set_habit_frequency')).toHaveLength(0);
    await user.click(sheet().getByRole('button', { name: 'Guardar igual' }));
    await noSheet();
    expect(calls(db, 'set_habit_frequency')).toHaveLength(1);
  });
});

describe('a pair marked by hand with a finished objective', () => {
  it('stays listed and can be removed', async () => {
    const db = twoDb();
    Object.assign(db.rows('actions')[1]!, { completed_on: '2027-03-01' });
    db.rows('action_links').push({ plan_id: 'plan', action_a: 'keep', action_b: 'paint', kind: 'clash' });
    const { user } = open('/mandala/2', db);
    await user.click(await findButton(/^Pintar la sala/));
    expect(screen.getByText('Tú marcaste que chocan.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Marcar un choque' })).not.toBeInTheDocument();
    await user.click(button('No chocan: «Ahorrar» (Finanzas)'));
    await waitFor(() => expect(screen.queryByText('Tú marcaste que chocan.')).not.toBeInTheDocument());
  });
});

describe('leaving a filtered Hoy', () => {
  it('opens the mandala being looked at', async () => {
    const db = twoDb();
    db.rows('habit_schedules')[1]!.weekdays = [1];
    const { user } = open('/', db);
    await findButton(/^Correr/);
    await user.click(within(screen.getByRole('group', { name: 'Mandala que ves' })).getByRole('button', { name: 'Finanzas' }));
    await user.click(link('Ir al mandala'));
    expect(address()).toBe('/mandala?m=money');
  });
});

describe('a closed year with several mandalas', () => {
  it('can be read one by one, and nothing changed', async () => {
    const db = twoDb();
    Object.assign(db.rows('year_plans')[0]!, { status: 'closed' });
    db.rows('action_links').push({ plan_id: 'plan', action_a: 'keep', action_b: 'run', kind: 'clash' });
    const { user } = open('/mandala', db);
    expect(await screen.findByRole('navigation', { name: 'Tus mandalas' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Nuevo mandala' })).not.toBeInTheDocument();
    await user.click(link('Finanzas'));
    await user.click(link('Ampliar Ahorro'));
    await user.click(button(/^Ahorrar/));
    expect(screen.getByText('Tú marcaste que chocan.')).toBeInTheDocument();
    for (const name of [/^No chocan/, 'Marcar un choque', 'Editar', 'Mover', 'Quitar']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    await user.click(button('Volver al mandala'));
    await user.click(await screen.findByRole('link', { name: 'Ver la meta y las áreas' }));
    expect(screen.queryByRole('button', { name: 'Revisar choques' })).not.toBeInTheDocument();
    await user.click(button('Editar visión'));
    expect(sheet().queryByRole('button', { name: 'Archivar este mandala' })).not.toBeInTheDocument();
  });
});

