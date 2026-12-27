import { Link } from 'react-router';
import { CURRENT_YEAR, LAST_YEAR } from '@/lib/edition';
import { formatFull } from '@/plan/dates';
import { PlanGate } from '@/plan/PlanGate';
import { usePlan } from '@/plan/PlanProvider';
import { SheetHost } from '@/plan/SheetHost';
import type { PlanData } from '@/plan/types';
import { useSheet } from '@/plan/useSheet';
import { useYearSummary } from '@/plan/useYearSummary';
import { YearFigures } from '@/plan/YearFigures';
import { Screen } from '@/screens/Screen';

const LATER = Array.from({ length: LAST_YEAR - CURRENT_YEAR }, (_, i) => CURRENT_YEAR + 1 + i);

export function YearsScreen() {
  const { state } = usePlan();
  const closed = state.status === 'ready' && state.data.plan?.status === 'closed';
  const sheets = useSheet();

  return (
    <Screen title="Mis años">
      <p className="intro">Cada año guarda su propio plan.</p>
      <div className="current-year">
        <b>{CURRENT_YEAR}</b>
        <span>{closed ? 'Año cerrado' : 'Tu plan de ahora'}</span>
      </div>
      <PlanGate>
        {(data) => (
          <>
            {hasStarted(data) && <Summary data={data} close={() => sheets.show({ type: 'closeYear' })} />}
            <h2 className="group">Visión {LAST_YEAR}</h2>
            <Link className="card vision-card" to="/vision">
              <span className={data.vision ? 'excerpt' : 'excerpt muted'}>{data.vision || 'Todavía sin escribir.'}</span>
              <span className="more">{data.vision ? 'Leer y editar' : 'Escribirla'}</span>
            </Link>
            <SheetHost data={data} {...sheets} />
          </>
        )}
      </PlanGate>
      <h2 className="group">Más adelante</h2>
      <ul className="years">
        {LATER.map((year) => (
          <li key={year}>
            {year}
            <em>Aún no empieza</em>
          </li>
        ))}
      </ul>
      <p className="note">
        {closed
          ? `${CURRENT_YEAR + 1} empezará vacío cuando actualicemos la app.`
          : `Cuando cierres ${CURRENT_YEAR} podrás preparar ${CURRENT_YEAR + 1} desde cero.`}
      </p>
    </Screen>
  );
}

function hasStarted({ plan, progress }: PlanData) {
  if (!plan || plan.status === 'preparation') return false;
  return plan.status === 'closed' || (progress?.today ?? '') >= (plan.startsOn ?? `${CURRENT_YEAR}-01-01`);
}

function Summary({ data, close }: { data: PlanData; close: () => void }) {
  const { summary, failed, retry } = useYearSummary(data);
  const closed = data.plan!.status === 'closed';

  return (
    <>
      <h2 className="group">Tu {CURRENT_YEAR}</h2>
      {summary && failed && (
        <div className="card notice">
          <p role="status">No se pudo actualizar el resumen. Puede que veas datos antiguos.</p>
          <button className="link" type="button" onClick={retry}>
            Volver a intentar
          </button>
        </div>
      )}
      {summary ? (
        <div className="card">
          <YearFigures summary={summary} />
          {!closed &&
            (summary.canClose ? (
              <button className="button large" type="button" onClick={close}>
                Cerrar {CURRENT_YEAR}
              </button>
            ) : (
              <p className="muted closes">Podrás cerrarlo desde el {formatFull(summary.closesOn)}.</p>
            ))}
        </div>
      ) : failed ? (
        <div className="card">
          <p role="alert">No se pudo cargar el resumen. Revisa tu conexión.</p>
          <button className="button large" type="button" onClick={retry}>
            Volver a intentar
          </button>
        </div>
      ) : (
        <p className="card muted" role="status">
          Cargando el resumen
        </p>
      )}
    </>
  );
}
