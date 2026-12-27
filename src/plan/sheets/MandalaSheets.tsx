import { type FormEvent, useState } from 'react';
import { useNavigate } from 'react-router';
import { CURRENT_YEAR } from '@/lib/edition';
import { ErrorText, SaveButton, TextField, useSuggestedIcon } from '@/plan/fields';
import { activeMandalas, actionsOfMandala, activeAreas, MAX_MANDALAS, plural } from '@/plan/logic';
import { usePlan } from '@/plan/PlanProvider';
import type { PlanData } from '@/plan/types';
import { useSave } from '@/plan/useSave';
import { IconPicker } from '@/ui/IconPicker';
import { Sheet } from '@/ui/Sheet';

export function NewMandalaSheet({ data, onClose }: { data: PlanData; onClose: () => void }) {
  const [name, setName] = useState('');
  const [goal, setGoal] = useState('');
  const [icon, setIcon] = useSuggestedIcon(`${name} ${goal}`, 'estrella');
  // Counted when the sheet opens: saving the fourth must not swap the form for the limit.
  const [full] = useState(() => activeMandalas(data).length >= MAX_MANDALAS);
  const { busy, error, setError, save } = useSave();
  const navigate = useNavigate();

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return setError('Ponle un nombre al mandala.');
    if (!goal.trim()) return setError('Escribe tu meta. Una frase basta.');
    let created = '';
    void save(
      async (api) => {
        created = await api.createMandala(data.plan!.id, { name: name.trim(), icon, goal: goal.trim() });
      },
      // Takes the place of the sheet in the history, so Back returns to the mandala left behind.
      () => void navigate(`/mandala?m=${created}`, { replace: true }),
    );
  }

  return (
    <Sheet title="Nuevo mandala" onClose={onClose}>
      {full ? (
        <div className="stack">
          <p>Puedes tener hasta {MAX_MANDALAS} mandalas. Archiva uno para crear otro.</p>
        </div>
      ) : (
        <form className="stack" onSubmit={submit}>
          <TextField label="Nombre del mandala" value={name} onChange={setName} maxLength={40} placeholder="Finanzas" />
          <IconPicker value={icon} onChange={setIcon} />
          <label className="field">
            <span>Tu meta de {CURRENT_YEAR}</span>
            <textarea rows={3} maxLength={200} value={goal} onChange={(event) => setGoal(event.target.value)} />
          </label>
          <ErrorText>{error}</ErrorText>
          <SaveButton busy={busy}>Crear</SaveButton>
        </form>
      )}
    </Sheet>
  );
}

export function RemoveMandalaSheet({
  data,
  mandalaId,
  onClose,
}: {
  data: PlanData;
  mandalaId: string;
  onClose: () => void;
}) {
  // As it was when the sheet opened: saving changes it.
  const [opened] = useState(() => {
    const mandala = activeMandalas(data).find((m) => m.id === mandalaId);
    return (
      mandala && {
        mandala,
        used: data.areas.some((a) => a.mandalaId === mandalaId),
        areas: activeAreas(data, mandalaId).length,
        actions: actionsOfMandala(data, mandalaId).length,
      }
    );
  });
  const { busy, error, save } = useSave();
  const { announce } = usePlan();
  const navigate = useNavigate();
  if (!opened) return null;
  const { mandala, used, areas, actions } = opened;

  return (
    <Sheet title="Archivar mandala" onClose={onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void save(
            (api) => api.removeMandala(mandalaId),
            () => {
              announce(`«${mandala.name}» ${used ? 'se archivó' : 'se borró'}.`);
              void navigate('/mandala', { replace: true });
            },
          );
        }}
      >
        <p className="name">{mandala.name}</p>
        <p>
          {used
            ? `Se archiva con ${plural(areas, 'área', 'áreas')} y ${plural(actions, 'acción', 'acciones')}. Podrás recuperarlo desde Archivadas.`
            : 'No tiene áreas, así que se borrará.'}
        </p>
        <ErrorText>{error}</ErrorText>
        <SaveButton busy={busy}>{used ? 'Archivar' : 'Borrar'}</SaveButton>
        <button className="button secondary large" type="button" onClick={onClose}>
          No archivar
        </button>
      </form>
    </Sheet>
  );
}
