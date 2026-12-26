import { type FormEvent, useState } from 'react';
import { ErrorText, SaveButton, TextField, useSuggestedIcon } from '@/plan/fields';
import type { PlanData } from '@/plan/types';
import { useSave } from '@/plan/useSave';
import { IconPicker } from '@/ui/IconPicker';
import { Sheet } from '@/ui/Sheet';

export function RewardSheet({ data, onClose }: { data: PlanData; onClose: () => void }) {
  const [name, setName] = useState('');
  const [cost, setCost] = useState('300');
  const [icon, setIcon] = useSuggestedIcon(name, 'estrella');
  const { busy, error, setError, save } = useSave();

  function submit(event: FormEvent) {
    event.preventDefault();
    const points = Number(cost);
    if (!name.trim()) return setError('Escribe el premio.');
    if (!Number.isInteger(points) || points < 1 || points > 1_000_000) {
      return setError('El costo debe ser un número entero, como 300.');
    }
    void save((api) => api.addReward(data.plan!.id, name.trim(), icon, points), onClose);
  }

  return (
    <Sheet title="Tu premio" onClose={onClose}>
      <form className="stack" onSubmit={submit} noValidate>
        <TextField label="¿Qué premio quieres?" value={name} onChange={setName} maxLength={80} />
        <IconPicker value={icon} onChange={setIcon} />
        <label className="field">
          <span>Puntos que cuesta</span>
          <input inputMode="numeric" value={cost} onChange={(event) => setCost(event.target.value)} />
        </label>
        <p className="muted">Como guía: pequeño 300, mediano 1500, grande 6000.</p>
        <ErrorText>{error}</ErrorText>
        <SaveButton busy={busy}>Guardar</SaveButton>
      </form>
    </Sheet>
  );
}
