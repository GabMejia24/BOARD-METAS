import type { ReactNode } from 'react';
import { LOAD_FAILED } from '@/plan/messages';
import { usePlan } from '@/plan/PlanProvider';
import type { PlanData } from '@/plan/types';

/** Shows the screen only with a loaded plan: "could not load" must never look like "no plan". */
export function PlanGate({ children }: { children: (data: PlanData) => ReactNode }) {
  const { state, reload } = usePlan();

  if (state.status === 'loading') {
    return (
      <p className="card muted" role="status">
        Cargando tu plan
      </p>
    );
  }
  if (state.status === 'error') {
    return (
      <div className="card">
        <p role="status">{LOAD_FAILED}</p>
        <button className="button large" type="button" onClick={() => void reload()}>
          Volver a intentar
        </button>
      </div>
    );
  }
  return (
    <>
      {state.stale && (
        <div className="card notice stale">
          <p role="status">No se pudo actualizar. Puede que veas datos antiguos.</p>
          <button className="link" type="button" onClick={() => void reload()}>
            Volver a intentar
          </button>
        </div>
      )}
      {children(state.data)}
    </>
  );
}
