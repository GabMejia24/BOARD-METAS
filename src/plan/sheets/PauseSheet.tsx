import { type FormEvent, useState } from 'react';
import { CURRENT_YEAR } from '@/lib/edition';
import { ErrorText, Options, SaveButton } from '@/plan/fields';
import { firstPauseDay } from '@/plan/logic';
import { usePlan } from '@/plan/PlanProvider';
import type { Action, PlanData } from '@/plan/types';
import { useSave } from '@/plan/useSave';
import { Sheet } from '@/ui/Sheet';

export function PauseSheet({ data, action, onClose }: { data: PlanData; action: Action; onClose: () => void }) {
  const { announce } = usePlan();
  const { busy, error, setError, save } = useSave();
  const [mode, setMode] = useState<'date' | 'open'>('date');
  const [endsOn, setEndsOn] = useState('');

  const { day: min, afterMark } = firstPauseDay(data, action.id);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (mode === 'date' && !endsOn) return setError('Elige hasta cuándo, o toca «Sin fecha».');
    void save(
      (api) => api.pauseHabit(action.id, mode === 'date' ? endsOn : null),
      () => {
        announce(`«${action.title}» está en pausa.`);
        onClose();
      },
    );
  }

  return (
    <Sheet title="Pausar" onClose={onClose}>
      <form className="stack" onSubmit={submit} noValidate>
        <p className="name">{action.title}</p>
        <Options
          label="¿Hasta cuándo?"
          options={[
            { value: 'date', label: 'Hasta una fecha' },
            { value: 'open', label: 'Sin fecha' },
          ]}
          value={mode}
          onChange={(next) => {
            setMode(next);
            setError('');
          }}
        />
        {mode === 'date' && (
          <label className="field">
            <span>Último día en pausa</span>
            <input
              type="date"
              value={endsOn}
              min={min}
              max={`${CURRENT_YEAR}-12-31`}
              onChange={(event) => setEndsOn(event.target.value)}
            />
          </label>
        )}
        <p className="callout">
          Los días en pausa no cuentan como fallo.
          {afterMark && ' Empieza mañana, porque hoy ya lo marcaste.'}
        </p>
        <ErrorText>{error}</ErrorText>
        <SaveButton busy={busy}>Pausar</SaveButton>
      </form>
    </Sheet>
  );
}
