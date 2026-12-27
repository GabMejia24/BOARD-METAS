import { useEffect, useRef, useState } from 'react';
import { ErrorText } from '@/plan/fields';
import { formatNumber } from '@/plan/logic';
import { isConnectionError, NEEDS_CONNECTION } from '@/plan/messages';
import { usePlan } from '@/plan/PlanProvider';
import { keepRequest, landed, redeemState, requestFor, withRedemption } from '@/plan/rewards';
import type { PlanData } from '@/plan/types';
import { useSave } from '@/plan/useSave';
import { iconName } from '@/ui/iconName';
import { Icon } from '@/ui/icons';
import { useOnline } from '@/ui/useOnline';
import { Sheet } from '@/ui/Sheet';

const UNCLEAR = 'No sabemos si el canje llegó. Vuelve a tocar Canjear: no se cobrará dos veces.';

export function RedeemSheet({ data, rewardId, onClose }: { data: PlanData; rewardId: string; onClose: () => void }) {
  const { run } = usePlan();
  const found = data.rewards.find((r) => r.id === rewardId);
  // The last one seen: the sheet must stay up to explain that it was archived.
  const last = useRef(found);
  if (found) last.current = found;
  const reward = last.current;
  const online = useOnline();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState<Set<string> | null>(null);
  const locked = useRef(false);
  const done = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const finish = () => {
    if (done.current) return;
    done.current = true;
    keepRequest(rewardId, null);
    onClose();
  };

  // The answer was lost but the redemption is there when the plan is read again.
  const arrived = sent !== null && !busy && landed(data, rewardId, sent);
  useEffect(() => {
    if (arrived) finish();
  });

  if (!reward) return null;

  const balance = data.progress?.points.balance ?? 0;
  const gone = !found;
  const short = balance < reward.cost;

  async function redeem() {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError('');
    const pending = requestFor(data, rewardId);
    keepRequest(rewardId, pending);
    setSent(pending.known);
    const shown = reward!;
    const result = await run((api) => api.redeemReward(rewardId, shown.cost, pending.request), {
      confirmed: (current, id) => withRedemption(current, shown, id),
      // The request id makes it safe to send again over data that could not be refreshed.
      evenIfStale: true,
    });
    locked.current = false;
    if (result.ok) {
      keepRequest(rewardId, null);
      // Closing only while the sheet is still the one on screen.
      if (mounted.current) finish();
      return;
    }
    // A refusal by the server settles it; anything else leaves the outcome unknown.
    const refused = result.code === 'P0001';
    if (refused) keepRequest(rewardId, null);
    if (!mounted.current) return;
    setBusy(false);
    if (refused) setSent(null);
    setError(refused || (result.message === NEEDS_CONNECTION && isOffline()) ? result.message : UNCLEAR);
  }

  return (
    <Sheet title={`¿Canjear ${reward.name}?`} onClose={onClose}>
      <div className="stack">
        <div className="detail-head">
          <span className="badge">
            <Icon name={iconName(reward.icon)} />
          </span>
          <div>
            <p>Cuesta {formatNumber(reward.cost)} puntos.</p>
            {!short && <p className="muted">Te quedarán {formatNumber(balance - reward.cost)} puntos.</p>}
          </div>
        </div>
        {gone ? (
          <p>Este premio ya no está en tu lista.</p>
        ) : short && !sent ? (
          <p>Ahora tienes {formatNumber(balance)} puntos, así que no alcanza.</p>
        ) : null}
        {!online && <p className="muted">Sin conexión. Para canjear necesitas conexión.</p>}
        <ErrorText>{error}</ErrorText>
        <button
          className="button large"
          type="button"
          // A retry stays possible after a lost answer: the first try may already have charged.
          disabled={busy || !online || redeemState(data) !== 'open' || ((gone || short) && !sent)}
          onClick={() => void redeem()}
        >
          {busy ? 'Canjeando' : 'Canjear'}
        </button>
        <button className="button secondary large" type="button" onClick={onClose}>
          Ahora no
        </button>
      </div>
    </Sheet>
  );
}

const isOffline = () => isConnectionError(null);

export function ArchivedRewardsSheet({ data, onClose }: { data: PlanData; onClose: () => void }) {
  const { busy, error, save } = useSave();
  const { announce } = usePlan();

  return (
    <Sheet title="Premios archivados" onClose={onClose}>
      <div className="stack">
        <ErrorText>{error}</ErrorText>
        {data.archivedRewards.length === 0 ? (
          <p className="muted">No tienes premios archivados.</p>
        ) : (
          <ul className="rows list-card">
            {data.archivedRewards.map((reward) => (
              <li key={reward.id}>
                <Icon name={iconName(reward.icon)} />
                <span className="what">
                  <span className="name">{reward.name}</span>
                  <small>{formatNumber(reward.cost)} puntos</small>
                </span>
                <button
                  className="button secondary"
                  type="button"
                  disabled={busy}
                  aria-label={`Recuperar ${reward.name}`}
                  onClick={() =>
                    void save(
                      (api) => api.restoreReward(reward.id),
                      () => announce(`${reward.name} volvió a tus premios.`),
                    )
                  }
                >
                  Recuperar
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Sheet>
  );
}
