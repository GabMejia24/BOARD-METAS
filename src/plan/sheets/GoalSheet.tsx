import { type FormEvent, useState } from 'react';
import { CURRENT_YEAR, LAST_YEAR } from '@/lib/edition';
import { ErrorText, SaveButton, TextField, useSuggestedIcon } from '@/plan/fields';
import { activeMandalas } from '@/plan/logic';
import { usePlan } from '@/plan/PlanProvider';
import type { PlanData } from '@/plan/types';
import { useSave } from '@/plan/useSave';
import { IconPicker } from '@/ui/IconPicker';
import { iconName } from '@/ui/iconName';
import { Sheet } from '@/ui/Sheet';

type Props = { data: PlanData; mandalaId: string; onClose: () => void; onArchive: () => void };

export function GoalSheet({ data, mandalaId, onClose, onArchive }: Props) {
  const found = activeMandalas(data).find((m) => m.id === mandalaId);
  // A closed year is read-only; the vision belongs to no year.
  const editable = data.plan !== null && data.plan.status !== 'closed' && found !== undefined;
  // Only what is changed here is sent, so an old form cannot undo a change from another device.
  const [opened] = useState(() => ({
    name: found?.name ?? '',
    icon: iconName(found?.icon ?? ''),
    goal: found?.goal ?? '',
    vision: data.vision,
  }));
  const [name, setName] = useState(opened.name);
  const [icon, setIcon] = useSuggestedIcon(name, 'estrella', opened.icon);
  const [goal, setGoal] = useState(opened.goal);
  const [vision, setVision] = useState(opened.vision);
  const { busy, error, setError, save } = useSave();
  const { drafts } = usePlan();

  function submit(event: FormEvent) {
    event.preventDefault();
    const changes = editable
      ? {
          ...(name !== opened.name && { name: name.trim() }),
          ...(icon !== opened.icon && { icon }),
          ...(goal !== opened.goal && { goal: goal.trim() }),
        }
      : {};
    if (changes.name === '') return setError('Ponle un nombre al mandala.');
    if (changes.goal === '') return setError('Escribe tu meta. Una frase basta.');
    void save(async (api) => {
      if (Object.keys(changes).length > 0) await api.updateMandala(mandalaId, changes);
      if (vision !== opened.vision) {
        await drafts.inOrder('vision', async () => {
          await api.saveVision(vision.trim());
          // What was left unsaved on the vision page is older than this.
          drafts.discard('vision');
        });
      }
    }, onClose);
  }

  return (
    <Sheet title={editable ? 'Meta y visión' : 'Visión'} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        {editable && (
          <>
            <label className="field">
              <span>Tu meta de {CURRENT_YEAR}</span>
              <textarea rows={3} maxLength={200} value={goal} onChange={(event) => setGoal(event.target.value)} />
            </label>
            <TextField label="Nombre del mandala" value={name} onChange={setName} maxLength={40} />
            <IconPicker value={icon} onChange={setIcon} />
          </>
        )}
        <label className="field">
          <span>¿Dónde quieres estar al final de {LAST_YEAR}?</span>
          <textarea rows={5} maxLength={4000} value={vision} onChange={(event) => setVision(event.target.value)} />
        </label>
        <ErrorText>{error}</ErrorText>
        <SaveButton busy={busy}>Guardar</SaveButton>
        {editable && activeMandalas(data).length > 1 && (
          <button className="link" type="button" onClick={onArchive}>
            Archivar este mandala
          </button>
        )}
      </form>
    </Sheet>
  );
}
