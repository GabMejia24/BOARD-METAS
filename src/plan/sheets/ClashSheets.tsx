import { type FormEvent, useState } from 'react';
import { ClashList } from '@/plan/ClashList';
import { findClashes, pairKey, ratedActions } from '@/plan/conflicts';
import { ErrorText, SaveButton } from '@/plan/fields';
import { actionsOfMandala, activeMandalas } from '@/plan/logic';
import type { Action, PlanData } from '@/plan/types';
import { useSave } from '@/plan/useSave';
import { Sheet } from '@/ui/Sheet';

export function ClashesSheet({ data, onClose }: { data: PlanData; onClose: () => void }) {
  const clashes = findClashes(ratedActions(data), data.links);
  return (
    <Sheet title="Choques" onClose={onClose}>
      <div className="stack">
        {clashes.length > 0 ? (
          <ClashList data={data} clashes={clashes} />
        ) : (
          <p>No encontramos choques entre tus acciones.</p>
        )}
      </div>
    </Sheet>
  );
}

/** Marks by hand that this action clashes with another one. */
export function LinkSheet({ data, action, onClose }: { data: PlanData; action: Action; onClose: () => void }) {
  const [chosen, setChosen] = useState('');
  const { busy, error, setError, save } = useSave();
  const marked = new Set(data.links.filter((l) => l.kind === 'clash').map((l) => pairKey(l.a, l.b)));
  const mandalas = activeMandalas(data);
  const groups = mandalas
    .map((mandala) => ({
      mandala,
      actions: actionsOfMandala(data, mandala.id).filter(
        (other) => other.id !== action.id && !other.completedOn && !marked.has(pairKey(action.id, other.id)),
      ),
    }))
    .filter((group) => group.actions.length > 0);
  const options = (actions: Action[]) =>
    actions.map((other) => (
      <option key={other.id} value={other.id}>
        {other.title}
      </option>
    ));

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!chosen) return setError('Elige una acción.');
    void save((api) => api.setActionLink(action.id, chosen, 'clash'), onClose);
  }

  return (
    <Sheet title="Marcar un choque" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <p className="name">{action.title}</p>
        {groups.length > 0 ? (
          <>
            <label className="field">
              <span>Choca con</span>
              <select value={chosen} onChange={(event) => setChosen(event.target.value)}>
                <option value="">Elige una acción</option>
                {mandalas.length > 1
                  ? groups.map(({ mandala, actions }) => (
                      <optgroup key={mandala.id} label={mandala.name}>
                        {options(actions)}
                      </optgroup>
                    ))
                  : options(groups[0]!.actions)}
              </select>
            </label>
            <ErrorText>{error}</ErrorText>
            <SaveButton busy={busy}>Guardar</SaveButton>
          </>
        ) : (
          <p>No hay otra acción que marcar.</p>
        )}
      </form>
    </Sheet>
  );
}
