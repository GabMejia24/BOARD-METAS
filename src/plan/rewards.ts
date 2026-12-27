import { deviceTimeZone, todayIn } from '@/plan/dates';
import { formatNumber, plural } from '@/plan/logic';
import type { PlanData, PointsPace, Redemption, Reward } from '@/plan/types';

/** Why nothing can be redeemed yet or any more; 'open' when it can. */
export function redeemState(data: PlanData): 'open' | 'preparation' | 'notStarted' | 'closed' {
  const status = data.plan?.status;
  if (status === 'closed') return 'closed';
  if (status !== 'active' || !data.progress) return 'preparation';
  return data.plan!.startsOn && data.progress.today < data.plan!.startsOn ? 'notStarted' : 'open';
}

/** The day of a redemption, in the plan's zone. */
export const redeemedOn = (data: PlanData, redemption: Redemption) =>
  todayIn(data.plan!.timezone ?? deviceTimeZone(), new Date(redemption.redeemedAt));

/** More or less, how far a reward still is. Empty when there is nothing to go by. */
export function waitWords(missing: number, pace: PointsPace | null) {
  const points = `Te ${missing === 1 ? 'falta' : 'faltan'} ${formatNumber(missing)} ${missing === 1 ? 'punto' : 'puntos'}`;
  if (!pace || !(pace.weekly > 0)) return points;
  const count = Math.ceil(missing / pace.weekly);
  const weeks = count === 1 ? 'más o menos 1 semana' : `unas ${plural(count, 'semana', 'semanas')}`;
  return `${points}, ${weeks}${pace.basis === 'planned' ? ' si cumples todo' : ''}`;
}

/** The plan with a redemption the server accepted and that could not be read back. */
export function withRedemption(data: PlanData, reward: Reward, id: string): PlanData {
  if (!data.progress || data.redemptions.some((r) => r.id === id)) return data;
  const { balance, earned, spent } = data.progress.points;
  const redemption = { id, rewardId: reward.id, name: reward.name, cost: reward.cost, redeemedAt: new Date().toISOString() };
  return {
    ...data,
    redemptions: [...data.redemptions, redemption],
    progress: { ...data.progress, points: { earned, balance: balance - reward.cost, spent: spent + reward.cost } },
  };
}

export function withoutRedemption(data: PlanData, redemption: Redemption): PlanData {
  if (!data.progress || !data.redemptions.some((r) => r.id === redemption.id)) return data;
  const { balance, earned, spent } = data.progress.points;
  return {
    ...data,
    redemptions: data.redemptions.filter((r) => r.id !== redemption.id),
    progress: {
      ...data.progress,
      points: { earned, balance: balance + redemption.cost, spent: spent - redemption.cost },
    },
  };
}

/** A request whose outcome is unknown, with the redemptions there were when it was first sent. */
type Pending = { request: string; known: Set<string> };
const pending = new Map<string, Pending>();

/**
 * One id per confirmation. It is kept, even if the sheet closes, until the server answers or a
 * redemption of that reward shows up: sending it again can never charge twice.
 */
export function requestFor(data: PlanData, rewardId: string): Pending {
  const own = pending.get(rewardId);
  if (own && !landed(data, rewardId, own.known)) return own;
  const known = new Set(data.redemptions.map((r) => r.id));
  return { request: crypto.randomUUID(), known };
}

export const landed = (data: PlanData, rewardId: string, known: Set<string>) =>
  data.redemptions.some((r) => r.rewardId === rewardId && !known.has(r.id));

export function keepRequest(rewardId: string, request: Pending | null) {
  if (request) pending.set(rewardId, request);
  else pending.delete(rewardId);
}
