import type { MarkOp } from '@/offline/queue';
import { formatDay, formatWeekday } from '@/plan/dates';
import { capitalize, plural } from '@/plan/logic';
import { refusalMessage } from '@/plan/messages';
import { usePlan } from '@/plan/PlanProvider';
import { useSheet } from '@/plan/useSheet';
import { Sheet } from '@/ui/Sheet';

/** Says, on every screen, what happened to the marks. Silent when there is nothing to say. */
export function SyncIndicator() {
  const { ops, justSaved } = usePlan();
  const { sheet, show, close } = useSheet(true);
  const pending = ops.filter((op) => op.status === 'pending').length;
  const refused = ops.some((op) => op.status === 'rejected');
  const words = refused
    ? 'Requiere atención'
    : pending > 0
      ? plural(pending, 'pendiente', 'pendientes')
      : justSaved
        ? 'Guardado'
        : '';

  return (
    <>
      <div className="sync" role="status">
        {words && (
          <button type="button" className={refused ? 'attention' : undefined} onClick={() => show({ type: 'sync' })}>
            <span>{words}</span>
          </button>
        )}
      </div>
      {sheet?.type === 'sync' && <SyncSheet onClose={close} />}
    </>
  );
}

const day = (op: MarkOp) => capitalize(`${formatWeekday(op.date)} ${formatDay(op.date)}`);
const what = (op: MarkOp) => (op.marked ? 'Marcar' : 'Desmarcar');

function SyncSheet({ onClose }: { onClose: () => void }) {
  const { ops, acknowledge } = usePlan();
  const shown = ops.filter((op) => op.status !== 'done');
  const waiting = shown.some((op) => op.status === 'pending');

  return (
    <Sheet title="Tus marcas" onClose={onClose}>
      <div className="stack">
        {shown.length === 0 ? (
          <p>Todo está guardado.</p>
        ) : (
          <ul className="rows list-card">
            {shown.map((op) => (
              <li key={op.op}>
                <span className="what">
                  <span className="name">{op.title || 'Hábito'}</span>
                  <small>
                    {what(op)} · {day(op)}
                  </small>
                  <small className={op.status === 'rejected' ? 'refusal' : undefined}>
                    {op.status === 'rejected' ? `No se guardó. ${refusalMessage(op.reason)}` : 'Por enviar'}
                  </small>
                </span>
                {op.status === 'rejected' && (
                  <button
                    className="button secondary"
                    type="button"
                    aria-label={`Entendido: ${op.title}, ${day(op)}`}
                    onClick={() => acknowledge(op.op)}
                  >
                    Entendido
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {waiting && <p className="muted">Se envían solas cuando vuelva la conexión, con la app abierta.</p>}
      </div>
    </Sheet>
  );
}
