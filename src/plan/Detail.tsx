import { Link } from 'react-router';
import { CURRENT_YEAR, LAST_YEAR } from '@/lib/edition';
import { ClashList } from '@/plan/ClashList';
import { findClashes, ratedActions } from '@/plan/conflicts';
import { formatDay, formatFull } from '@/plan/dates';
import { ErrorText } from '@/plan/fields';
import {
  actionsIn,
  activeMandalas,
  areaAt,
  firstPauseDay,
  formatNumber,
  frequencyState,
  frequencyWords,
  habitProgress,
  inkLevel,
  mandalaOf,
  objectiveProgress,
  percent,
  pendingWords,
  plural,
  SIZES,
  stepsOf,
  streakWords,
  term,
} from '@/plan/logic';
import { usePlan } from '@/plan/PlanProvider';
import type { Selection } from '@/plan/MandalaBlock';
import type { Action, Mandala, PlanData } from '@/plan/types';
import { useSave } from '@/plan/useSave';
import type { SheetRequest } from '@/plan/useSheet';
import { Icon } from '@/ui/icons';
import { iconName } from '@/ui/iconName';
import { MonthRing } from '@/ui/MonthRing';
import { Seal } from '@/ui/Seal';

type Props = { data: PlanData; mandala: Mandala; selection: Selection; show: (sheet: SheetRequest) => void };

export function Detail({ data, mandala, selection, show }: Props) {
  const editable = data.plan?.status !== 'closed';

  if (selection.type === 'action') {
    // Once moved to another mandala it is no longer on screen, so neither is its detail.
    const action = data.actions.find((a) => a.id === selection.id && !a.archived);
    return action && mandalaOf(data, action)?.id === mandala.id ? (
      <ActionDetail key={action.id} data={data} action={action} show={show} />
    ) : null;
  }

  if (selection.type === 'goal') {
    const several = activeMandalas(data).length > 1;
    const reached = data.progress?.mandalas.find((m) => m.mandalaId === mandala.id)?.progress;
    return (
      <section key="goal" className="card detail" aria-label="Meta y visión">
        <h2>Tu meta de {CURRENT_YEAR}</h2>
        <p className="name">{mandala.goal || 'Todavía sin escribir.'}</p>
        {several && !!reached && <p className="muted">Avance de este mandala: {percent(reached)}</p>}
        {!!data.progress?.center && <p className="muted">Avance de tu año: {percent(data.progress.center)}</p>}
        <h3>Visión {LAST_YEAR}</h3>
        <p className="name muted">{data.vision || 'Todavía sin escribir.'}</p>
        <Link className="link as-link" to="/vision">
          Abrir mi visión
        </Link>
        <div className="buttons">
          <button
            className="button secondary"
            type="button"
            onClick={() => show({ type: 'goal', mandalaId: mandala.id })}
          >
            {editable ? 'Editar meta y visión' : 'Editar visión'}
          </button>
          {editable && (
            <button className="button secondary" type="button" onClick={() => show({ type: 'clashes' })}>
              Revisar choques
            </button>
          )}
        </div>
      </section>
    );
  }

  const area = areaAt(data, mandala.id, selection.position);
  if (!area) {
    return editable ? (
      <section key={`free-${selection.position}`} className="card detail">
        <p className="muted">Este lugar está libre.</p>
        <button
          className="button secondary"
          type="button"
          onClick={() => show({ type: 'area', mandalaId: mandala.id, position: selection.position })}
        >
          Añadir un área
        </button>
      </section>
    ) : null;
  }

  const archived = data.actions.filter((a) => a.archived && a.areaId === area.id).length;
  const reached = data.progress?.areas.find((a) => a.areaId === area.id);
  return (
    <section key={area.id} className="card detail" aria-label={`Área ${area.name}`}>
      <div className="detail-head">
        <span className="badge">
          <Icon name={iconName(area.icon)} />
        </span>
        <div>
          <h2 className="name">{area.name}</h2>
          <p className="muted">{plural(actionsIn(data, area).length, 'acción', 'acciones')} de 8</p>
        </div>
      </div>
      {reached?.complete ? <p>Área completa.</p> : !!reached?.progress && <p>Avance: {percent(reached.progress)}</p>}
      <div className="buttons">
        {editable && (
          <button
            className="button secondary"
            type="button"
            onClick={() => show({ type: 'area', mandalaId: mandala.id, position: area.position })}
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
  const today = data.progress!.today;
  const { announce } = usePlan();
  const { busy, error, save } = useSave();
  const status = data.plan?.status;
  const habit = action.kind === 'habit';
  const { current, pending } = frequencyState(data.schedules, action.id, today);
  const steps = stepsOf(data.steps, action.id);
  const markable = status === 'active' && !action.completedOn;
  const earned = objectiveProgress(data, action.id)?.points;
  // The server takes an objective from the first day of the year to the first of the next one.
  const inYear = today >= `${CURRENT_YEAR}-01-01` && today <= `${CURRENT_YEAR + 1}-01-01`;

  const open = (type: 'editAction' | 'frequency' | 'move' | 'remove', label: string) => (
    <button className="button secondary" type="button" onClick={() => show({ type, actionId: action.id })}>
      {label}
    </button>
  );

  return (
    <section className="card detail" aria-label={action.title}>
      <div className="detail-head">
        <Seal icon={iconName(action.icon)} stamped={inkLevel(data, action).sealed} />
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
          {action.reminderTime && <p>Aviso a las {action.reminderTime}</p>}
          {pending && <p className="callout">{pendingWords(pending)}</p>}
          <HabitState data={data} action={action} show={show} />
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
          {action.completedOn && !!earned && <p>Ganaste {formatNumber(earned)} puntos.</p>}
          {status === 'active' &&
            (!inYear ? (
              today < `${CURRENT_YEAR}-01-01` && <p className="muted">Podrás darlo por cumplido desde el 1 de enero.</p>
            ) : action.completedOn ? (
              <button
                className="button secondary"
                type="button"
                disabled={busy}
                onClick={() =>
                  void save(
                    (api) => api.reopenObjective(action.id),
                    () => announce(`«${action.title}» volvió a pendiente.`),
                  )
                }
              >
                Volver a pendiente
              </button>
            ) : (
              <button className="button" type="button" onClick={() => show({ type: 'complete', actionId: action.id })}>
                Dar por cumplido
              </button>
            ))}
          <ErrorText>{error}</ErrorText>
        </>
      )}
      <Clashes data={data} action={action} show={show} />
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

function Clashes({ data, action, show }: { data: PlanData; action: Action; show: Props['show'] }) {
  const rated = ratedActions(data);
  const pending = rated.filter((item) => !item.done);
  const clashes = findClashes(rated, data.links).filter((clash) => clash.ids.includes(action.id));
  return (
    <>
      {clashes.length > 0 && (
        <>
          <h3>Choca con…</h3>
          <ClashList data={data} clashes={clashes} from={action.id} />
        </>
      )}
      {data.plan?.status !== 'closed' && !action.completedOn && pending.length > 1 && (
        <button className="link" type="button" onClick={() => show({ type: 'link', actionId: action.id })}>
          Marcar un choque
        </button>
      )}
    </>
  );
}

/** What a habit has achieved, and its pause. */
function HabitState({ data, action, show }: { data: PlanData; action: Action; show: Props['show'] }) {
  const { announce } = usePlan();
  const { busy, error, save } = useSave();
  const habit = habitProgress(data, action.id);
  const status = data.plan?.status;
  const today = data.progress!.today;
  const started = status !== 'preparation' && today >= (data.plan?.startsOn ?? `${CURRENT_YEAR}-01-01`);
  const pause = habit?.pause;

  return (
    <>
      {!started || !habit ? (
        <p className="muted">Se llenará cuando empieces a marcar.</p>
      ) : (
        <div className="habit-state">
          <MonthRing months={habit.months} />
          <div>
            {habit.sealed && <p>Sello del año ganado.</p>}
            <p>
              {habit.expectedToDate > 0
                ? `${habit.doneToDate} de ${habit.expectedToDate} · ${percent(habit.doneToDate / habit.expectedToDate)}`
                : 'Todavía no hay nada que contar.'}
            </p>
            <p className="muted">{habit.streak.count > 0 ? streakWords(habit.streak) : 'Sin racha todavía'}</p>
            <p className="muted">{plural(habit.months.filter((m) => m === 'lit').length, 'mes cumplido', 'meses cumplidos')}</p>
          </div>
        </div>
      )}
      {pause && (
        <p className="callout">
          {pause.startsOn > today ? `En pausa desde el ${formatDay(pause.startsOn)}` : 'En pausa'}
          {pause.endsOn === `${CURRENT_YEAR}-12-31` ? '.' : ` hasta el ${formatDay(pause.endsOn)}.`}
        </p>
      )}
      {status === 'active' && today <= `${CURRENT_YEAR}-12-31` && (pause || firstPauseDay(data, action.id).day <= `${CURRENT_YEAR}-12-31`) && (
        <div className="buttons">
          {pause ? (
            <button
              className="button secondary"
              type="button"
              disabled={busy}
              onClick={() =>
                void save(
                  (api) => api.resumeHabit(action.id),
                  () => announce(`«${action.title}» ya no está en pausa.`),
                )
              }
            >
              Reanudar
            </button>
          ) : (
            <button className="button secondary" type="button" onClick={() => show({ type: 'pause', actionId: action.id })}>
              Pausar
            </button>
          )}
        </div>
      )}
      <ErrorText>{error}</ErrorText>
    </>
  );
}
