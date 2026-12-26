import { type FormEvent, useState } from 'react';
import { CURRENT_YEAR, LAST_YEAR } from '@/lib/edition';
import { ErrorText, SaveButton } from '@/plan/fields';
import type { PlanData } from '@/plan/types';
import { useSave } from '@/plan/useSave';
import { Sheet } from '@/ui/Sheet';

export function GoalSheet({ data, onClose }: { data: PlanData; onClose: () => void }) {
  const { plan } = data;
  // A closed year is read-only; the vision belongs to no year.
  const editableGoal = plan !== null && plan.status !== 'closed';
  // Only what is changed here is sent, so an old form cannot undo a change from another device.
  const [opened] = useState(() => ({ goal: plan?.centralGoal ?? '', vision: data.vision }));
  const [goal, setGoal] = useState(opened.goal);
  const [vision, setVision] = useState(opened.vision);
  const { busy, error, setError, save } = useSave();

  function submit(event: FormEvent) {
    event.preventDefault();
    const newGoal = editableGoal && goal !== opened.goal;
    if (newGoal && !goal.trim()) return setError('Escribe tu meta. Una frase basta.');
    void save(async (api) => {
      if (newGoal) await api.saveCentralGoal(plan.id, goal.trim());
      if (vision !== opened.vision) await api.saveVision(vision.trim());
    }, onClose);
  }

  return (
    <Sheet title={editableGoal ? 'Meta y visión' : 'Visión'} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        {editableGoal && (
          <label className="field">
            <span>Tu meta de {CURRENT_YEAR}</span>
            <textarea rows={3} maxLength={200} value={goal} onChange={(event) => setGoal(event.target.value)} />
          </label>
        )}
        <label className="field">
          <span>¿Dónde quieres estar al final de {LAST_YEAR}?</span>
          <textarea rows={5} maxLength={4000} value={vision} onChange={(event) => setVision(event.target.value)} />
        </label>
        <ErrorText>{error}</ErrorText>
        <SaveButton busy={busy}>Guardar</SaveButton>
      </form>
    </Sheet>
  );
}
