// SEED=1 of devServer.ts: an active plan like the real one, with some weeks of marks.
import type { PGlite } from '@electric-sql/pglite';
import { CURRENT_YEAR } from '../../src/lib/edition.ts';

const ZONE = 'America/Santo_Domingo';
const DAY = 86_400_000;

/** Used when SEED=1 comes without FAKE_NOW: the plan needs weeks behind it. */
export const SEED_NOW = `${CURRENT_YEAR}-03-10T12:00:00-04:00`;

export async function seedDemo(db: PGlite, user: string): Promise<void> {
  async function insert(table: string, row: Record<string, unknown>): Promise<string> {
    const columns = Object.keys(row);
    const { rows } = await db.query<{ id: string }>(
      `insert into public.${table} (${columns.join(', ')})
       values (${columns.map((_, i) => `$${i + 1}`).join(', ')}) returning id`,
      Object.values(row),
    );
    return rows[0]!.id;
  }

  const now = await db.query<{ today: string }>('select public.plan_today($1)::text as today', [ZONE]);
  const today = now.rows[0]!.today;
  const first = `${CURRENT_YEAR}-01-01`;
  const at = (date: string) => `${date}T12:00:00-04:00`;
  const addDays = (date: string, days: number) =>
    new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);
  const weekday = (date: string) => new Date(date).getUTCDay() || 7;
  const monday = (date: string) => addDays(date, 1 - weekday(date));
  const inYear = (date: string) =>
    date < first ? first : date > `${CURRENT_YEAR}-12-31` ? `${CURRENT_YEAR}-12-31` : date;

  const plan = await insert('year_plans', {
    user_id: user,
    year: CURRENT_YEAR,
    status: 'active',
    central_goal: 'Cambio físico',
    timezone: ZONE,
    starts_on: first,
    activated_at: at(`${CURRENT_YEAR - 1}-12-20`),
  });
  const own = { user_id: user, plan_id: plan };

  const area = (position: number, name: string, icon: string, extra: Record<string, unknown> = {}) =>
    insert('areas', { ...own, position, name, icon, ...extra });
  const exercise = await area(1, 'Ejercicio', 'zapatilla');
  const food = await area(2, 'Alimentación', 'cubiertos');
  const rest = await area(3, 'Descanso', 'luna');
  await area(4, 'Finanzas', 'cartera', { archived_at: at(addDays(first, -5)) });

  const action = (area_id: string, position: number, title: string, icon: string, extra: Record<string, unknown>) =>
    insert('actions', { ...own, area_id, position, title, icon, starts_on: first, ...extra });

  interface Habit {
    id: string;
    days?: number[];
    times?: number;
    /** Every how many chances one is missed. */
    miss: number;
    pause?: [string, string];
  }
  const habits: Habit[] = [];
  async function habit(
    area_id: string,
    position: number,
    title: string,
    icon: string,
    rule: Omit<Habit, 'id'>,
  ): Promise<string> {
    const id = await action(area_id, position, title, icon, { kind: 'habit' });
    await insert('habit_schedules', {
      ...own,
      action_id: id,
      mode: rule.days ? 'days' : 'times',
      weekdays: rule.days ? `{${rule.days.join(',')}}` : null,
      times: rule.times ?? null,
      effective_from: first,
    });
    if (rule.pause) {
      await insert('habit_pauses', { ...own, action_id: id, starts_on: rule.pause[0], ends_on: rule.pause[1] });
    }
    habits.push({ id, ...rule });
    return id;
  }

  await habit(exercise, 1, 'Entrenar fuerza', 'medalla', { days: [1, 3, 5], miss: 7 });
  const run = await habit(exercise, 2, 'Correr', 'zapatilla', { times: 3, miss: 6 });
  await habit(food, 1, 'Comer verduras', 'olla', { days: [1, 2, 3, 4, 5, 6, 7], miss: 5 });
  await habit(food, 2, 'Cocinar en casa', 'casa', {
    times: 4,
    miss: 9,
    pause: [inYear(addDays(today, -30)), inYear(addDays(today, -22))],
  });
  await habit(rest, 1, 'Dormir 8 horas', 'luna', {
    times: 5,
    miss: 4,
    pause: [inYear(today), inYear(addDays(today, 6))],
  });

  // The second mandala: one habit repeats the first one, and working at night
  // goes against sleeping.
  const finance = await insert('mandalas', {
    ...own,
    position: 2,
    name: 'Finanzas',
    icon: 'cartera',
    goal: 'Ahorrar para un fondo de emergencia',
  });
  const savings = await area(1, 'Ahorro', 'cartera', { mandala_id: finance });
  const income = await area(2, 'Ingresos', 'estrella', { mandala_id: finance });
  await habit(savings, 1, 'Cocinar en casa', 'casa', { times: 5, miss: 8 });
  await habit(income, 1, 'Trabajar de noche en encargos', 'luna', { times: 2, miss: 5 });

  // Correr went from 3 to 4 times a week two Mondays ago.
  const change = inYear(addDays(monday(today), -14));
  if (change > first && weekday(change) === 1) {
    await insert('habit_schedules', { ...own, action_id: run, mode: 'times', times: 4, effective_from: change });
  }

  for (const [index, h] of habits.entries()) {
    let chance = index;
    let week = '';
    let marked = 0;
    for (let date = first; date < today && date <= `${CURRENT_YEAR}-12-31`; date = addDays(date, 1)) {
      if (monday(date) !== week) {
        week = monday(date);
        marked = 0;
      }
      if (h.pause && date >= h.pause[0] && date <= h.pause[1]) continue;
      const times = h.id === run && date >= change ? 4 : h.times;
      if (h.days ? !h.days.includes(weekday(date)) : marked >= times!) continue;
      chance += 1;
      if (chance % h.miss === 0) continue;
      marked += 1;
      await insert('habit_logs', { ...own, action_id: h.id, log_date: date, marked_at: at(date) });
    }
  }

  const objective = async (
    area_id: string,
    position: number,
    title: string,
    icon: string,
    size: string,
    due_on: string,
    steps: [string, boolean][],
    extra: Record<string, unknown> = {},
  ) => {
    const id = await action(area_id, position, title, icon, { kind: 'objective', size, due_on });
    for (const [i, [step, done]] of steps.entries()) {
      await insert('objective_steps', { ...own, action_id: id, position: i + 1, title: step, done });
    }
    // Completed last: a completed objective takes no more steps.
    if (Object.keys(extra).length) {
      const columns = Object.keys(extra);
      await db.query(
        `update public.actions set ${columns.map((c, i) => `${c} = $${i + 2}`).join(', ')} where id = $1`,
        [id, ...Object.values(extra)],
      );
    }
    return id;
  };
  const done = inYear(addDays(today, -20));
  const started = today > first;
  await objective(rest, 2, 'Chequeo médico', 'cruz', 'medium', inYear(addDays(today, 30)), [['Pedir cita', started]],
    started ? { completed_on: done, points_awarded: 150 } : {});
  await objective(exercise, 3, 'Correr 5 km seguidos', 'medalla', 'large', inYear(addDays(today, 10)), [
    ['Correr 2 km', true],
    ['Correr 3 km', true],
    ['Correr 4 km', false],
    ['Correr 5 km', false],
  ]);

  // An archived action: it keeps its place in the history.
  const old = await action(food, 3, 'Contar calorías', 'hoja', { kind: 'habit', archived_at: at(first) });
  await insert('habit_schedules', { ...own, action_id: old, mode: 'times', times: 2, effective_from: first });
  await insert('action_archives', { ...own, action_id: old, archived_at: at(first) });

  // For the Premios screen: within reach, not yet, and one archived.
  await insert('rewards', { ...own, name: 'Audífonos nuevos', icon: 'estrella', cost: 5000 });
  await insert('rewards', { ...own, name: 'Helado', icon: 'olla', cost: 150, archived_at: at(first) });
  const reward = await insert('rewards', { ...own, name: 'Tarde de cine', icon: 'cine', cost: 300 });
  if (started) {
    await insert('redemptions', {
      ...own,
      reward_id: reward,
      reward_name: 'Tarde de cine',
      cost: 300,
      redeemed_at: at(done),
    });
  }
}
