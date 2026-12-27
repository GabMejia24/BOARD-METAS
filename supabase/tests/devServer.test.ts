import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { DEV_KEY, DEV_USER, startServer } from './devServer.ts';

let server: Awaited<ReturnType<typeof startServer>>;

beforeAll(async () => {
  server = await startServer({ port: 0, fakeNow: '2027-03-10T12:00:00-04:00' });
}, 60_000);
afterAll(async () => {
  await server.close();
});

it('serves the app flows to the real Supabase client', async () => {
  const client = createClient(server.url, DEV_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

  const anonymous = await client.from('areas').select('id');
  expect(anonymous.error?.code).toBe('42501');
  const wrong = await client.auth.signInWithPassword({ email: DEV_USER.email, password: 'no' });
  expect(wrong.error?.code).toBe('invalid_credentials');

  const signedIn = await client.auth.signInWithPassword({ email: DEV_USER.email, password: DEV_USER.password });
  expect(signedIn.error).toBeNull();
  expect((await client.auth.getUser()).data.user?.id).toBe(DEV_USER.id);
  expect((await client.auth.refreshSession()).error).toBeNull();

  expect((await client.from('vision').upsert({ body: 'Una' }).select('body')).data).toEqual([{ body: 'Una' }]);
  expect((await client.from('vision').upsert({ body: 'Otra' }).select('body')).data).toEqual([{ body: 'Otra' }]);

  const plan = await client.rpc('start_plan', { p_year: 2027, p_timezone: 'America/Santo_Domingo' });
  expect(plan.error).toBeNull();
  const area = await client
    .from('areas')
    .insert({ plan_id: plan.data, position: 1, name: 'Salud', icon: 'heart' })
    .select('id')
    .single();
  expect(area.error).toBeNull();
  const areaId = (area.data as { id: string }).id;

  const habit = { p_area: areaId, p_position: 1, p_title: 'Correr', p_icon: 'run' };
  const created = await client.rpc('create_habit', { ...habit, p_mode: 'days', p_weekdays: [1, 3], p_times: null });
  expect(created.error).toBeNull();
  const again = await client.rpc('create_habit', { ...habit, p_mode: 'times', p_weekdays: null, p_times: 2 });
  expect(again.error).toMatchObject({ code: 'P0001', message: 'square_taken' });

  const objective = await client.rpc('create_objective', {
    p_area: areaId,
    p_position: 2,
    p_title: 'Curso, "avanzado"',
    p_icon: 'book',
    p_due_on: '2027-09-30',
    p_size: 'medium',
    p_steps: ['Uno, con coma', '{Dos}'],
  });
  expect(objective.error).toBeNull();

  const schedules = await client.from('habit_schedules').select('weekdays, effective_from').order('effective_from');
  expect(schedules.data).toEqual([{ weekdays: [1, 3], effective_from: '2027-01-01' }]);
  const rewards = await client.from('rewards').select('id').eq('plan_id', plan.data).is('archived_at', null);
  expect(rewards.data).toEqual([]);

  const steps = async () =>
    (await client.from('objective_steps').select('id, title').eq('action_id', objective.data).order('position'))
      .data as { id: string; title: string }[];
  const [first, second] = await steps();
  expect([first?.title, second?.title]).toEqual(['Uno, con coma', '{Dos}']);
  const reordered = await client.rpc('reorder_steps', { p_action: objective.data, p_steps: [second!.id, first!.id] });
  expect(reordered).toMatchObject({ error: null, status: 204 });
  expect((await steps()).map((step) => step.id)).toEqual([second!.id, first!.id]);

  const early = await client.from('objective_steps').update({ done: true }).eq('id', first!.id).select('id');
  expect(early.error?.message).toBe('plan_not_active');
  const denied = await client.from('areas').update({ position: 3 }).eq('id', areaId);
  expect(denied).toMatchObject({ status: 403, error: { code: '42501' } });
  const everything = await client.from('objective_steps').delete();
  expect(everything.error).not.toBeNull();

  const deleted = await client.from('objective_steps').delete().eq('id', first!.id).select('id');
  expect(deleted.data).toEqual([{ id: first!.id }]);
  expect(await steps()).toHaveLength(1);

  expect((await client.rpc('frequency_change_date', { p_action: created.data })).data).toBe('2027-01-01');
  expect((await client.auth.signOut({ scope: 'local' })).error).toBeNull();
}, 60_000);

it('seeds a plan with history, and serves the marking functions', async () => {
  const seeded = await startServer({ port: 0, fakeNow: '2027-03-10T12:00:00-04:00', seed: true });
  try {
    const client = createClient(seeded.url, DEV_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
    await client.auth.signInWithPassword({ email: DEV_USER.email, password: DEV_USER.password });
    const plan = (await client.from('year_plans').select('id').single()).data as { id: string };
    const load = async () => {
      const { data, error } = await client.rpc('plan_progress', { p_plan: plan.id });
      expect(error).toBeNull();
      return data as {
        open_dates: string[];
        points: { balance: number };
        habits: {
          action_id: string;
          archived: boolean;
          pause: unknown;
          days: { due: boolean; available: boolean }[];
        }[];
        objectives: { action_id: string; points: number | null }[];
      };
    };
    const mandalas = await client.from('mandalas').select('name').order('position');
    expect(mandalas.data).toEqual([{ name: 'Cambio físico' }, { name: 'Finanzas' }]);
    const titles = (await client.from('actions').select('title')).data as { title: string }[];
    expect(titles.filter((a) => a.title === 'Cocinar en casa')).toHaveLength(2);
    expect(titles.map((a) => a.title)).toContain('Trabajar de noche en encargos');
    const before = await load();
    expect(before.open_dates).toEqual(['2027-03-10', '2027-03-09']);
    expect(before.points.balance).toBeGreaterThan(0);
    expect(before.habits.filter((h) => h.pause)).toHaveLength(1);
    expect(before.habits.filter((h) => h.archived)).toHaveLength(1);

    // March 10 is a Wednesday: the strength habit is due.
    const due = before.habits.find((h) => h.days[0]?.due)!;
    const mark = { p_action: due.action_id, p_date: '2027-03-10' };
    expect(await client.rpc('mark_habit', mark)).toMatchObject({ error: null, status: 204 });
    expect((await load()).points.balance).toBeGreaterThan(before.points.balance);
    expect((await client.rpc('unmark_habit', mark)).error).toBeNull();

    const pending = before.objectives.find((o) => o.points === null)!;
    expect((await client.rpc('complete_objective', { p_action: pending.action_id, p_expected: 400 })).data).toBe(400);
    expect((await client.rpc('reopen_objective', { p_action: pending.action_id })).error).toBeNull();
    const pause = await client.rpc('pause_habit', { p_action: due.action_id, p_ends_on: null });
    expect(pause.data).toBe('2027-03-10');
    expect((await client.rpc('resume_habit', { p_action: due.action_id })).error).toBeNull();
    const history = await client.rpc('points_history', { p_plan: plan.id });
    const weeks = history.data as { total: number }[];
    expect(weeks.reduce((sum, week) => sum + week.total, 0)).toBe(before.points.balance);
  } finally {
    await seeded.close();
  }
}, 60_000);
