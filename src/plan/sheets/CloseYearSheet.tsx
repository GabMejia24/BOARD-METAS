import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { CURRENT_YEAR } from '@/lib/edition';
import { formatDay } from '@/plan/dates';
import { ErrorText } from '@/plan/fields';
import { formatNumber } from '@/plan/logic';
import type { PlanData } from '@/plan/types';
import { useDrafts } from '@/plan/useDraft';
import { useSave } from '@/plan/useSave';
import { useYearSummary } from '@/plan/useYearSummary';
import { YearFigures } from '@/plan/YearFigures';
import { Sheet } from '@/ui/Sheet';
import { useOnline } from '@/ui/useOnline';

export function CloseYearSheet({ data, onClose }: { data: PlanData; onClose: () => void }) {
  const { summary, fresh, failed, retry } = useYearSummary(data);
  const drafts = useDrafts();
  // Review keys are review:week:field.
  const unsaved = [...new Set(drafts.unsaved().filter((k) => k.startsWith('review:')).map((k) => k.split(':')[1]!))].sort();
  const { busy, error, save } = useSave();
  const online = useOnline();
  // One balance for all: the one of the summary, which is what gets confirmed.
  const balance = summary?.balance ?? 0;
  const [asked, setAsked] = useState<number | null>(null);
  const changed = asked !== null && summary !== null && asked !== balance;
  const closed = data.plan!.status === 'closed';

  // Closed here or on another device, there is nothing left to confirm.
  useEffect(() => {
    if (closed) onClose();
  }, [closed, onClose]);

  function close() {
    setAsked(balance);
    void save((api) => api.closeYear(data.plan!.id, balance), undefined, {
      // Accepted: shown closed even if reading the plan again fails.
      confirmed: (current) => ({ ...current, plan: { ...current.plan!, status: 'closed' } }),
    });
  }

  return (
    <Sheet title={`Cerrar ${CURRENT_YEAR}`} onClose={onClose}>
      <div className="stack">
        {summary && (
          <div className="sheet-figures">
            <YearFigures summary={summary} />
          </div>
        )}
        {failed ? (
          <>
            <ErrorText>No se pudo cargar el resumen. Revisa tu conexión.</ErrorText>
            <button className="button secondary large" type="button" onClick={retry}>
              Volver a intentar
            </button>
          </>
        ) : (
          !fresh && <p role="status">{summary ? 'Actualizando el resumen' : 'Cargando el resumen'}</p>
        )}
        {balance > 0 && (
          <div>
            <p>Tienes {formatNumber(balance)} puntos sin canjear. Al cerrar ya no podrás usarlos.</p>
            <Link className="link as-link" to="/premios">
              Ir a Premios
            </Link>
          </div>
        )}
        <p>
          Es definitivo: después no podrás marcar, canjear ni cambiar nada de {CURRENT_YEAR}. Tu visión sí se puede
          seguir editando.
        </p>
        <p>Antes, abre la app en tu otro dispositivo para que no quede nada sin guardar.</p>
        {!online && <p className="muted">Sin conexión. Para cerrar el año necesitas conexión.</p>}
        {changed && (
          <p className="callout" role="alert">
            Tus puntos cambiaron: ahora son {formatNumber(balance)}. Confirma otra vez.
          </p>
        )}
        <ErrorText>{changed ? '' : error}</ErrorText>
        {unsaved.map((week) => (
          <div key={week} className="callout">
            <p>
              Tienes respuestas sin guardar de la semana del {formatDay(week)}. Guárdalas o bórralas antes de cerrar.
            </p>
            <Link className="link as-link" to={`/revision?semana=${week}`}>
              Ir a la semana del {formatDay(week)}
            </Link>
          </div>
        ))}
        <button
          className="button large"
          type="button"
          disabled={busy || !online || !fresh || unsaved.length > 0}
          onClick={close}
        >
          {busy ? 'Cerrando' : `Cerrar ${CURRENT_YEAR} para siempre`}
        </button>
        <button className="button secondary large" type="button" onClick={onClose}>
          Ahora no
        </button>
      </div>
    </Sheet>
  );
}
