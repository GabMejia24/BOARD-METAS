import { describe, expect, it } from 'vitest';
import { createPlanApi } from '@/plan/api';
import { createFakeDb, seedPlan } from '@/test/fakeDb';

describe('writes that reach no row', () => {
  it.each([
    ['update', 'areas', (api: ReturnType<typeof createPlanApi>) => api.updateArea('salud', 'X', 'casa')],
    ['update', 'year_plans', (api: ReturnType<typeof createPlanApi>) => api.saveCentralGoal('plan', 'X')],
    ['delete', 'objective_steps', (api: ReturnType<typeof createPlanApi>) => api.deleteStep('one')],
    ['update', 'rewards', (api: ReturnType<typeof createPlanApi>) => api.updateReward('cafe', 'Un libro', 'libro', 300)],
  ] as const)('count as failures (%s %s)', async (verb, table, call) => {
    const db = createFakeDb(seedPlan());
    db.reachNothing(verb, table);
    await expect(call(createPlanApi(db.client))).rejects.toMatchObject({ message: 'not_found' });
  });
});

it('fails the whole load when one table fails', async () => {
  const db = createFakeDb(seedPlan());
  db.fail('select', 'rewards');
  await expect(createPlanApi(db.client).load(2027)).rejects.toMatchObject({ code: '' });
});
