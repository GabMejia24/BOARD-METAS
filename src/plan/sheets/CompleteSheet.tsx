import { ErrorText } from '@/plan/fields';
import { formatNumber, OBJECTIVE_POINTS, plural, stepsOf } from '@/plan/logic';
import { usePlan } from '@/plan/PlanProvider';
import type { Action, PlanData } from '@/plan/types';
import { useSave } from '@/plan/useSave';
import { Sheet } from '@/ui/Sheet';

export function CompleteSheet({ data, action, onClose }: { data: PlanData; action: Action; onClose: () => void }) {
  const { announce } = usePlan();
  const { busy, error, save } = useSave();
  const points = OBJECTIVE_POINTS[action.size!];
  const left = stepsOf(data.steps, action.id).filter((step) => !step.done).length;

  const confirm = () =>
    void save(
      (api) => api.completeObjective(action.id, points),
      () => {
        announce(`Cumpliste «${action.title}».`);
        onClose();
      },
    );

  return (
    <Sheet title="Dar por cumplido" onClose={onClose}>
      <div className="stack">
        <p className="name">{action.title}</p>
        <p className="callout">Sumarás {formatNumber(points)} puntos.</p>
        {left > 0 && (
          <p>
            Te {left === 1 ? 'queda' : 'quedan'} {plural(left, 'paso', 'pasos')} sin marcar. Puedes darlo por cumplido
            igual.
          </p>
        )}
        <ErrorText>{error}</ErrorText>
        <button className="button large" type="button" disabled={busy} onClick={confirm}>
          {busy ? 'Guardando' : 'Sí, lo cumplí'}
        </button>
      </div>
    </Sheet>
  );
}
