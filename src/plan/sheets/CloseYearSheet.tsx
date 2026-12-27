import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { CURRENT_YEAR } from '@/lib/edition';
import { COPY_SENT } from '@/plan/backup';
import { formatDay } from '@/plan/dates';
import { ErrorText } from '@/plan/fields';
import { formatNumber, plural } from '@/plan/logic';
import { usePlan } from '@/plan/PlanProvider';
import type { PlanData } from '@/plan/types';
import { useBackup } from '@/plan/useBackup';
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
  // Marks still on this device would be lost: a closed year takes none.
  const { ops, sendMarks, marksLeft } = usePlan();
  const pending = ops.filter((op) => op.status === 'pending').length;
  const refused = ops.filter((op) => op.status === 'rejected').length;
  const backup = useBackup();
  const [copied, setCopied] = useState(false);
  useEffect(() => void sendMarks(), [sendMarks]);

  // Closed here or on another device, there is nothing left to confirm.
  useEffect(() => {
    if (closed) onClose();
  }, [closed, onClose]);

  function close() {
    setAsked(balance);
    // Saving sends the marks first. The device is asked again right before closing, since another
    // tab can have left one that the button did not know about.
    void save(
      async (api) => {
        if (marksLeft()) return false;
        await api.closeYear(data.plan!.id, balance);
        return true;
      },
      undefined,
      {
        // Accepted: shown closed even if reading the plan again fails.
        confirmed: (current, done) => (done ? { ...current, plan: { ...current.plan!, status: 'closed' } } : current),
      },
    );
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
        {pending > 0 && (
          <p className="callout" role="status">
            Hay {plural(pending, 'marca', 'marcas')} sin enviar en este dispositivo. Espera a que se{' '}
            {pending === 1 ? 'guarde' : 'guarden'} antes de cerrar.
          </p>
        )}
        {refused > 0 && (
          <p className="callout" role="status">
            Hay {plural(refused, 'marca que no se guardó', 'marcas que no se guardaron')}. Toca «Requiere atención», revísalas
            y pulsa «Entendido» antes de cerrar.
          </p>
        )}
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
        <p>Guarda antes una copia de tus datos. Contiene tus metas: que quede en un lugar tuyo.</p>
        <ErrorText>{backup.error}</ErrorText>
        <button
          className="button secondary large"
          type="button"
          disabled={backup.busy || !online}
          onClick={() => void backup.download().then(() => setCopied(true))}
        >
          {backup.busy ? 'Descargando' : 'Descargar copia'}
        </button>
        {copied && !backup.error && !backup.busy && <p role="status">{COPY_SENT}</p>}
        <button
          className="button large"
          type="button"
          disabled={busy || !online || !fresh || unsaved.length > 0 || pending > 0 || refused > 0}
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
