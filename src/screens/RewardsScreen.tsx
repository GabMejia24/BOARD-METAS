import { useEffect, useRef, useState } from 'react';
import { CURRENT_YEAR } from '@/lib/edition';
import { formatDay, formatWeekday } from '@/plan/dates';
import { ErrorText } from '@/plan/fields';
import { GuideInvite } from '@/plan/GuideInvite';
import { formatNumber } from '@/plan/logic';
import { PlanGate } from '@/plan/PlanGate';
import { usePlan } from '@/plan/PlanProvider';
import { PointsButton } from '@/plan/PointsButton';
import { redeemedOn, redeemState, waitWords, withoutRedemption } from '@/plan/rewards';
import { SheetHost } from '@/plan/SheetHost';
import type { PlanData, PointsPace, Redemption, Reward } from '@/plan/types';
import { type SheetRequest, useSheet } from '@/plan/useSheet';
import { useSave } from '@/plan/useSave';
import { Screen } from '@/screens/Screen';
import { iconName } from '@/ui/iconName';
import { Icon } from '@/ui/icons';
import { useOnline } from '@/ui/useOnline';

export function RewardsScreen() {
  const { state } = usePlan();
  const data = state.status === 'ready' ? state.data : null;
  const sheets = useSheet();
  const points = data?.progress?.points;
  const counting = data !== null && data.plan?.status !== 'preparation';

  return (
    <Screen
      title="Premios"
      aside={
        points && counting ? (
          <PointsButton balance={points.balance} onClick={() => sheets.show({ type: 'points' })} />
        ) : (
          <span />
        )
      }
    >
      <PlanGate>
        {(loaded) => (
          <>
            {loaded.plan ? (
              <Rewards data={loaded} show={sheets.show} />
            ) : (
              <>
                <p className="card empty">Aquí estarán tus premios, lo que cuestan y lo que ya canjeaste.</p>
                <GuideInvite data={loaded} />
              </>
            )}
            <SheetHost data={loaded} {...sheets} />
          </>
        )}
      </PlanGate>
    </Screen>
  );
}

type Show = (sheet: SheetRequest) => void;

/** What a week brings, asked again with every new reading of the plan. Without it no weeks are said. */
function usePace(data: PlanData) {
  const { read } = usePlan();
  const [pace, setPace] = useState<PointsPace | null>(null);
  const planId = data.plan!.id;
  const closed = data.plan!.status === 'closed';

  useEffect(() => {
    if (closed) return;
    let newest = true;
    read((api) => api.loadPointsPace(planId)).then(
      (answer) => newest && setPace(answer),
      () => newest && setPace(null),
    );
    return () => {
      newest = false;
    };
  }, [read, planId, closed, data.progress]);

  return pace;
}

function notice(data: PlanData) {
  const state = redeemState(data);
  if (state === 'closed') return `${CURRENT_YEAR} está cerrado. Aquí queda lo que canjeaste.`;
  if (state === 'preparation') {
    return 'Tu año todavía no empieza. Prepara tus premios; podrás canjearlos cuando empiece.';
  }
  if (state === 'notStarted') {
    const startsOn = data.plan!.startsOn!;
    return `Podrás canjear desde el ${formatWeekday(startsOn)} ${formatDay(startsOn)}.`;
  }
  return data.progress!.today > `${CURRENT_YEAR}-12-31`
    ? `${CURRENT_YEAR} terminó. Puedes canjear tus puntos hasta que cierres el año.`
    : '';
}

function Rewards({ data, show }: { data: PlanData; show: Show }) {
  const online = useOnline();
  const pace = usePace(data);
  const state = redeemState(data);
  const closed = state === 'closed';
  const balance = data.progress?.points.balance ?? 0;
  // The affordable ones are the cheapest, so by cost they come first.
  const rewards = [...data.rewards].sort((a, b) => a.cost - b.cost || a.name.localeCompare(b.name));
  const redeemed = [...data.redemptions].sort((a, b) => b.redeemedAt.localeCompare(a.redeemedAt));
  const message = notice(data);

  // Only a redemption that appears while the screen is up is stamped with movement.
  const [seen] = useState(() => new Set(data.redemptions.map((r) => r.id)));
  const newest = redeemed.find((r) => !seen.has(r.id));

  return (
    <>
      {!online && <p className="card">Sin conexión. Puedes mirar tus premios; para canjear o cambiarlos necesitas conexión.</p>}
      {message && <p className="card">{message}</p>}
      <p className="claimed" role="status">
        {newest ? `${newest.name} es tuyo. Disfrútalo.` : ''}
      </p>

      {rewards.length === 0 ? (
        <p className="card empty">
          {closed ? 'No tienes premios.' : 'Todavía no tienes premios. Añade algo que quieras ganarte.'}
        </p>
      ) : (
        <ul className="vouchers">
          {rewards.map((reward) => (
            <Voucher
              key={reward.id}
              reward={reward}
              balance={balance}
              pace={pace}
              state={state}
              online={online}
              show={show}
            />
          ))}
        </ul>
      )}

      {!closed && (
        <div className="reward-links">
          <button className="button secondary" type="button" onClick={() => show({ type: 'reward' })}>
            Añadir un premio
          </button>
          {data.archivedRewards.length > 0 && (
            <button className="link" type="button" onClick={() => show({ type: 'archivedRewards' })}>
              Archivados
            </button>
          )}
        </div>
      )}

      {redeemed.length > 0 && <Redeemed data={data} redeemed={redeemed} animate={newest?.id} />}
    </>
  );
}

function Voucher({
  reward,
  balance,
  pace,
  state,
  online,
  show,
}: {
  reward: Reward;
  balance: number;
  pace: PointsPace | null;
  state: ReturnType<typeof redeemState>;
  online: boolean;
  show: Show;
}) {
  const closed = state === 'closed';
  const enough = balance >= reward.cost;
  const filled = closed ? 0 : Math.max(0, Math.min(1, balance / reward.cost));

  return (
    <li className="voucher">
      <span className="stub" aria-hidden="true">
        <span className="stub-fill" style={{ height: `${Math.round(filled * 100)}%` }} />
        <Icon name={iconName(reward.icon)} />
      </span>
      <div className="voucher-body">
        <div className="what">
          <span className="name">{reward.name}</span>
          <small>{formatNumber(reward.cost)} puntos</small>
          {!closed && !enough && <small>{waitWords(reward.cost - balance, pace)}</small>}
        </div>
        {!closed && (
          <div className="voucher-buttons">
            <button
              className="link"
              type="button"
              aria-label={`Editar ${reward.name}`}
              onClick={() => show({ type: 'reward', rewardId: reward.id })}
            >
              Editar
            </button>
            {state === 'open' && enough && (
              <button
                className="button"
                type="button"
                disabled={!online}
                aria-label={`Canjear ${reward.name}`}
                onClick={() => show({ type: 'redeem', rewardId: reward.id })}
              >
                Canjear
              </button>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

function Redeemed({ data, redeemed, animate }: { data: PlanData; redeemed: Redemption[]; animate?: string }) {
  const { busy, error, save } = useSave();
  const { announce } = usePlan();
  const online = useOnline();
  const stamped = useRef<HTMLLIElement>(null);
  const icons = new Map([...data.rewards, ...data.archivedRewards].map((r) => [r.id, r.icon]));
  const canUndo = data.plan!.status === 'active';

  useEffect(() => {
    if (animate) stamped.current?.scrollIntoView?.({ block: 'nearest' });
  }, [animate]);

  const undo = (redemption: Redemption) =>
    void save(
      (api) => api.undoRedemption(redemption.id),
      () => announce(`Canje deshecho. Vuelven ${formatNumber(redemption.cost)} puntos.`),
      { confirmed: (current) => withoutRedemption(current, redemption) },
    );

  return (
    <>
      <h2 className="group">Ya canjeaste</h2>
      <ErrorText>{error}</ErrorText>
      <ul className="vouchers">
        {redeemed.map((redemption) => {
          const day = redeemedOn(data, redemption);
          const today = day === data.progress?.today;
          return (
            <li key={redemption.id} className="voucher redeemed" ref={redemption.id === animate ? stamped : undefined}>
              <span className="stub" aria-hidden="true">
                <span className={redemption.id === animate ? 'mark stamping' : 'mark'}>
                  <span className="seal">
                    <Icon name={iconName(icons.get(redemption.rewardId) ?? 'estrella')} />
                  </span>
                </span>
              </span>
              <div className="voucher-body">
                <div className="what">
                  <span className="name">{redemption.name}</span>
                  <small>
                    {formatNumber(redemption.cost)} puntos · {today ? 'Hoy' : formatDay(day)}
                  </small>
                </div>
                {canUndo && today && (
                  <div className="voucher-buttons">
                    <button
                      className="link"
                      type="button"
                      disabled={busy || !online}
                      aria-label={`Deshacer el canje de ${redemption.name}`}
                      onClick={() => undo(redemption)}
                    >
                      Deshacer
                    </button>
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}
