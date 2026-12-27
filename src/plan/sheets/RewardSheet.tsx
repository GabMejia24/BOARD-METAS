import { type FormEvent, useRef, useState } from 'react';
import { ErrorText, SaveButton, TextField, useSuggestedIcon } from '@/plan/fields';
import { usePlan } from '@/plan/PlanProvider';
import type { PlanData } from '@/plan/types';
import { useSave } from '@/plan/useSave';
import { iconName } from '@/ui/iconName';
import { IconPicker } from '@/ui/IconPicker';
import { Sheet } from '@/ui/Sheet';

/** A new reward, or the changes to one. */
export function RewardSheet({ data, rewardId, onClose }: { data: PlanData; rewardId?: string; onClose: () => void }) {
  // Kept as it was opened: it can be archived or deleted while the sheet is up.
  const [reward] = useState(() => data.rewards.find((r) => r.id === rewardId));
  const [name, setName] = useState(reward?.name ?? '');
  const [cost, setCost] = useState(String(reward?.cost ?? 300));
  const [icon, setIcon] = useSuggestedIcon(name, 'estrella', reward ? iconName(reward.icon) : undefined);
  const [deleting, setDeleting] = useState(false);
  const { busy, error, setError, save } = useSave();
  const { announce } = usePlan();
  const form = useRef<HTMLFormElement>(null);
  const redeemed = reward !== undefined && data.redemptions.some((r) => r.rewardId === reward.id);

  if (rewardId && !reward) return null;

  function submit(event: FormEvent) {
    event.preventDefault();
    const points = Number(cost);
    if (!name.trim()) return setError('Escribe el premio.');
    if (!Number.isInteger(points) || points < 1 || points > 1_000_000) {
      return setError('El costo debe ser un número entero, como 300.');
    }
    void save(
      (api) =>
        reward
          ? api.updateReward(reward.id, name.trim(), icon, points)
          : api.addReward(data.plan!.id, name.trim(), icon, points),
      onClose,
    );
  }

  const remove = (change: 'archiveReward' | 'deleteReward', said: string) =>
    void save(
      (api) => api[change](reward!.id),
      () => {
        announce(said);
        onClose();
      },
    );

  return (
    <Sheet title={reward ? 'Editar premio' : 'Tu premio'} onClose={onClose}>
      <form ref={form} className="stack" onSubmit={submit} noValidate>
        <TextField label="¿Qué premio quieres?" value={name} onChange={setName} maxLength={80} />
        <IconPicker value={icon} onChange={setIcon} />
        <label className="field">
          <span>Puntos que cuesta</span>
          <input inputMode="numeric" value={cost} onChange={(event) => setCost(event.target.value)} />
        </label>
        <p className="muted">Como guía: pequeño 300, mediano 1500, grande 6000.</p>
        <ErrorText>{error}</ErrorText>
        <SaveButton busy={busy}>Guardar</SaveButton>
        {reward &&
          (deleting ? (
            <>
              <p>¿Borrar este premio? No se puede recuperar.</p>
              <div className="buttons">
                <button
                  className="button secondary"
                  type="button"
                  disabled={busy}
                  onClick={() => remove('deleteReward', 'Premio borrado.')}
                >
                  Sí, borrar
                </button>
                <button className="link" type="button" onClick={() => setDeleting(false)}>
                  No borrar
                </button>
              </div>
            </>
          ) : (
            <div className="buttons">
              <button
                className="link"
                type="button"
                disabled={busy}
                onClick={() => remove('archiveReward', 'Premio archivado.')}
              >
                Archivar
              </button>
              {!redeemed && (
                <button className="link" type="button" disabled={busy} onClick={() => setDeleting(true)}>
                  Borrar
                </button>
              )}
            </div>
          ))}
      </form>
    </Sheet>
  );
}
