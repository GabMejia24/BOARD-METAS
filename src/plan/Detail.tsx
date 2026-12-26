import { CURRENT_YEAR, LAST_YEAR } from '@/lib/edition';
import { deviceTimeZone, formatFull, useToday } from '@/plan/dates';
import { ErrorText } from '@/plan/fields';
import {
  actionsIn,
  areaAt,
  frequencyState,
  frequencyWords,
  pendingWords,
  plural,
  SIZES,
  stepsOf,
  term,
} from '@/plan/logic';
import type { Selection } from '@/plan/MandalaBlock';
import type { Action, PlanData } from '@/plan/types';
import { useSave } from '@/plan/useSave';
import type { SheetRequest } from '@/plan/useSheet';
import { Icon } from '@/ui/icons';
import { iconName } from '@/ui/iconName';
import { Seal } from '@/ui/Seal';

type Props = { data: PlanData; selection: Selection; show: (sheet: SheetRequest) => void };

export function Detail({ data, selection, show }: Props) {
  const editable = data.plan?.status !== 'closed';

  if (selection.type === 'action') {
    const action = data.actions.find((a) => a.id === selection.id && !a.archived);
    return action ? <ActionDetail key={action.id} data={data} action={action} show={show} /> : null;
  }

  if (selection.type === 'goal') {
    return (
      <section className="card detail" aria-label="Meta y visión">
        <h2>Tu meta de {CURRENT_YEAR}</h2>
        <p className="name">{data.plan?.centralGoal || 'Todavía sin escribir.'}</p>
        <h3>Visión {LAST_YEAR}</h3>
        <p className="name muted">{data.vision || 'Todavía sin escribir.'}</p>
        <button className="button secondary" type="button" onClick={() => show({ type: 'goal' })}>
          {editable ? 'Editar meta y visión' : 'Editar visión'}
        </button>
      </section>
    );
  }

  const area = areaAt(data, selection.position);
  if (!area) {
    return editable ? (
      <section className="card detail">
        <p className="muted">Este lugar está libre.</p>
        <button
          className="button secondary"
          type="button"
          onClick={() => show({ type: 'area', position: selection.position })}
        >
          Añadir un área
        </button>
      </section>
    ) : null;
  }

  const archived = data.actions.filter((a) => a.archived && a.areaId === area.id).length;
  return (
    <section className="card detail" aria-label={`Área ${area.name}`}>
      <div className="detail-head">
        <span className="badge">
          <Icon name={iconName(area.icon)} />
        </span>
        <div>
          <h2 className="name">{area.name}</h2>
          <p className="muted">{plural(actionsIn(data, area).length, 'acción', 'acciones')} de 8</p>
        </div>
      </div>
      <div className="buttons">
        {editable && (
          <button
            className="button secondary"
            type="button"
            onClick={() => show({ type: 'area', position: area.position })}
          >
            Editar área
          </button>
        )}
        {archived > 0 && (
          <button className="button secondary" type="button" onClick={() => show({ type: 'archived', areaId: area.id })}>
            Archivadas ({archived})
          </button>
        )}
      </div>
    </section>
  );
}

function ActionDetail({ data, action, show }: { data: PlanData; action: Action; show: Props['show'] }) {
  const today = useToday(data.plan?.timezone ?? deviceTimeZone());
  const { busy, error, save } = useSave();
  const status = data.plan?.status;
  const habit = action.kind === 'habit';
  const { current, pending } = frequencyState(data.schedules, action.id, today);
  const steps = stepsOf(data.steps, action.id);
  const markable = status === 'active' && !action.completedOn;

  const open = (type: 'editAction' | 'frequency' | 'move' | 'remove', label: string) => (
    <button className="button secondary" type="button" onClick={() => show({ type, actionId: action.id })}>
      {label}
    </button>
  );

  return (
    <section className="card detail" aria-label={action.title}>
      <div className="detail-head">
        <Seal icon={iconName(action.icon)} stamped={action.completedOn !== null} />
        <div>
          <h2 className="name">{action.title}</h2>
          <p className="muted name">
            {habit ? 'Hábito' : 'Objetivo'} en {data.areas.find((a) => a.id === action.areaId)?.name}
          </p>
        </div>
      </div>
      {habit ? (
        <>
          {current && <p>{frequencyWords(current.frequency)}</p>}
          {pending && <p className="callout">{pendingWords(pending)}</p>}
        </>
      ) : (
        <>
          <p>
            {action.completedOn ? `Cumplido el ${formatFull(action.completedOn)}` : `Para el ${formatFull(action.dueOn!)}`}
          </p>
          <p className="muted">
            {SIZES.find((s) => s.value === action.size)?.label} · {term(action)}
          </p>
          {steps.length > 0 && (
            <ul className="checks">
              {steps.map((step) => (
                <li key={step.id}>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={step.done}
                      disabled={!markable || busy}
                      onChange={() => void save((api) => api.updateStep(step.id, { done: !step.done }))}
                    />
                    <span className="name">{step.title}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          {steps.length > 0 && status === 'preparation' && (
            <p className="muted">Podrás marcar los pasos cuando actives tu año.</p>
          )}
          <ErrorText>{error}</ErrorText>
        </>
      )}
      {status !== 'closed' && (
        <div className="buttons">
          {open('editAction', 'Editar')}
          {habit && open('frequency', 'Cambiar frecuencia')}
          {open('move', 'Mover')}
          {open('remove', 'Quitar')}
        </div>
      )}
    </section>
  );
}
