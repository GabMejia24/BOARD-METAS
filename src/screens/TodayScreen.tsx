import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '@/auth/AuthProvider';
import { CURRENT_YEAR } from '@/lib/edition';
import { addDays, daysBetween, deviceTimeZone, formatDay, formatWeekday, mondayOf, useToday } from '@/plan/dates';
import { GuideInvite } from '@/plan/GuideInvite';
import {
  activeActions,
  activeMandalas,
  capitalize,
  frequencyState,
  frequencyWords,
  habitProgress,
  mandalaOf,
  plural,
  streakWords,
} from '@/plan/logic';
import { BackupReminder } from '@/plan/BackupReminder';
import { offlineView } from '@/plan/offline';
import { PlanGate } from '@/plan/PlanGate';
import { PointsButton } from '@/plan/PointsButton';
import { markKey, usePlan } from '@/plan/PlanProvider';
import { SheetHost } from '@/plan/SheetHost';
import type { Action, DayState, HabitProgress, PlanData, Progress } from '@/plan/types';
import { type SheetRequest, useSheet } from '@/plan/useSheet';
import { Screen } from '@/screens/Screen';
import { iconName } from '@/ui/iconName';
import { Seal } from '@/ui/Seal';
import { useOnline } from '@/ui/useOnline';

/** With more than one mandala, each thing says which is its own. */
const mandalaName = (data: PlanData, action: Action) =>
  activeMandalas(data).length > 1 ? (mandalaOf(data, action)?.name ?? '') : '';

const joined = (...parts: string[]) => parts.filter(Boolean).join(' · ');

/** Beyond this many habits the dots say nothing at a glance. */
const MAX_DOTS = 10;

/** How far ahead an objective shows up. */
const SOON_DAYS = 14;

export function TodayScreen() {
  const { state, marks } = usePlan();
  const { userId } = useAuth();
  const online = useOnline();
  const read = state.status === 'ready' ? state.data : null;
  const deviceDay = useToday(read?.plan?.timezone ?? deviceTimeZone());
  // Without the server, or once the day has changed since the reading, this device works out what it can.
  const offline = !online || (state.status === 'ready' && state.offline);
  const view = useMemo(() => read && offlineView(read, marks, deviceDay, offline), [read, marks, deviceDay, offline]);
  const data = view?.data ?? null;
  const today = data?.progress?.today ?? deviceDay;
  const sheets = useSheet();
  const points = data?.progress?.points;
  const started = data?.plan?.status !== 'preparation' && (data?.progress?.openDates.length || points?.earned);

  return (
    <Screen
      title="Hoy"
      heading={
        <>
          {capitalize(formatWeekday(today))} <br />
          {formatDay(today)}
        </>
      }
      aside={
        // An empty one keeps the header arranged the same way while there are no points.
        points && started ? (
          <PointsButton
            balance={points.balance}
            estimated={view!.estimated}
            onClick={() => sheets.show({ type: 'points' })}
          />
        ) : (
          <span />
        )
      }
    >
      <PlanGate>
        {(loaded) => (
          <>
            <Today data={data ?? loaded} show={sheets.show} />
            <CloseYearLink data={data ?? loaded} />
            <BackupReminder data={loaded} userId={userId!} />
            {/* Sheets confirm things with the server's figures, never with the estimate. */}
            <SheetHost data={loaded} {...sheets} />
          </>
        )}
      </PlanGate>
    </Screen>
  );
}

type Show = (sheet: SheetRequest) => void;

function Today({ data, show }: { data: PlanData; show: Show }) {
  const status = data.plan?.status;
  if (status === 'closed') {
    return <p className="card empty">{CURRENT_YEAR} está cerrado. Puedes consultarlo en el mandala.</p>;
  }
  if (status !== 'active' || !data.progress) return <GuideInvite data={data} />;

  const { today, openDates } = data.progress;
  const startsOn = data.plan!.startsOn ?? `${CURRENT_YEAR}-01-01`;
  if (today < startsOn) return <NotStarted data={data} startsOn={startsOn} />;
  if (openDates.length === 0) {
    return (
      <p className="card empty">
        {today > `${CURRENT_YEAR}-12-31`
          ? `${CURRENT_YEAR} terminó. Lo que lograste sigue en tu mandala.`
          : 'Hoy no hay nada que marcar.'}
      </p>
    );
  }
  return <OpenDay data={data} progress={data.progress} show={show} />;
}

/** The year can be closed from January 2 of the next one. */
function CloseYearLink({ data }: { data: PlanData }) {
  if (data.plan?.status !== 'active' || (data.progress?.today ?? '') < `${CURRENT_YEAR + 1}-01-02`) return null;
  return (
    <Link className="paused" to="/anos">
      Ya puedes cerrar {CURRENT_YEAR}
    </Link>
  );
}

function NotStarted({ data, startsOn }: { data: PlanData; startsOn: string }) {
  const habits = activeActions(data).filter((a) => a.kind === 'habit');
  return (
    <>
      <p className="card">
        Tu año empieza el {formatWeekday(startsOn)} {formatDay(startsOn)}.
      </p>
      {habits.length > 0 && (
        <>
          <h2 className="group">Tus hábitos</h2>
          <ul className="rows list-card">
            {habits.map((habit) => {
              const { current } = frequencyState(data.schedules, habit.id, data.progress!.today);
              return (
                <li key={habit.id}>
                  <Seal icon={iconName(habit.icon)} stamped={false} />
                  <span className="what">
                    <span className="name">{habit.title}</span>
                    {current && <small>{joined(mandalaName(data, habit), frequencyWords(current.frequency))}</small>}
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </>
  );
}

type Row = { action: Action; progress: HabitProgress; day: DayState; marked: boolean };

function dayName(date: string, today: string) {
  if (date === today) return 'Hoy';
  if (date === addDays(today, -1)) return 'Ayer';
  return capitalize(`${formatWeekday(date)} ${formatDay(date)}`);
}

function OpenDay({ data, progress, show }: { data: PlanData; progress: Progress; show: Show }) {
  const { marks, mark } = usePlan();
  const { today, openDates } = progress;
  const [picked, setPicked] = useState<string | null>(null);
  const date = picked && openDates.includes(picked) ? picked : openDates[0]!;
  const [filter, setFilter] = useState('');
  const mandalas = activeMandalas(data);
  // An archived choice falls back to showing everything.
  const only = mandalas.length > 1 && mandalas.some((m) => m.id === filter) ? filter : '';
  const chosen = (action: Action) => !only || mandalaOf(data, action)?.id === only;
  // Only what was just tapped is stamped with movement.
  const [tapped, setTapped] = useState<ReadonlySet<string>>(new Set());

  // The list fades only when the person changes day, never when the plan is read again.
  const [switched, setSwitched] = useState(false);
  const fading = switched ? 'day-list switched' : 'day-list';

  function pick(next: string) {
    setSwitched(true);
    setPicked(next === openDates[0] ? null : next);
    setTapped(new Set());
  }

  function pickMandala(next: string) {
    setSwitched(true);
    setFilter(next);
    setTapped(new Set());
  }

  const allDue: Row[] = [];
  const allWeekly: Row[] = [];
  const actions = activeActions(data);
  for (const action of actions) {
    if (action.kind !== 'habit') continue;
    const habit = habitProgress(data, action.id);
    const day = habit?.days.find((d) => d.date === date);
    if (!habit || !day?.available) continue;
    const mode = frequencyState(data.schedules, action.id, date).current?.frequency.mode;
    const row = { action, progress: habit, day, marked: marks[markKey(action.id, date)] ?? day.marked };
    if (mode === 'times') allWeekly.push(row);
    else if (day.due) allDue.push(row);
  }
  const due = allDue.filter((row) => chosen(row.action));
  const weekly = allWeekly.filter((row) => chosen(row.action));

  const objectives = actions
    .filter((a) => a.kind === 'objective' && !a.completedOn && a.dueOn && daysBetween(today, a.dueOn) <= SOON_DAYS)
    .filter(chosen)
    .sort((a, b) => a.dueOn!.localeCompare(b.dueOn!));

  const toggle = (row: Row) => {
    setTapped((previous) => new Set(previous).add(row.action.id));
    mark(row.action.id, date, !row.marked);
  };

  const habitRows = (rows: Row[], note: (row: Row) => string) => (
    <ul className="habits list-card">
      {rows.map((row) => (
        <li key={`${row.action.id}|${date}`}>
          <button className="habit" type="button" aria-pressed={row.marked} onClick={() => toggle(row)}>
            <span className="what">
              <span className="name">{row.action.title}</span>
              <small>{note(row)}</small>
              {rows === weekly && row.day.week.expected > 0 && <Dots {...row.day.week} />}
            </span>
            <Seal icon={iconName(row.action.icon)} stamped={row.marked} animate={tapped.has(row.action.id)} />
          </button>
        </li>
      ))}
    </ul>
  );

  const streak = ({ progress: habit }: Row) => (habit.streak.count >= 2 ? streakWords(habit.streak) : '');

  const dueNote = (row: Row) => {
    const area = data.areas.find((a) => a.id === row.action.areaId)?.name ?? '';
    return joined(mandalaName(data, row.action), streak(row) || area);
  };

  const weeklyNote = (row: Row) => {
    const { done, expected, daysLeft } = row.day.week;
    const week =
      expected === 0
        ? 'Esta semana no cuenta'
        : done >= expected
          ? 'Semana cumplida · ya no suma más puntos'
          : `${done} de ${expected} · ${daysLeft === 1 ? 'queda 1 día' : `quedan ${daysLeft} días`}`;
    return joined(mandalaName(data, row.action), week, streak(row));
  };

  // The day is complete only when every mandala is, whatever is being shown.
  const complete = allDue.length > 0 && allDue.every((row) => row.marked);
  const yesterday = addDays(today, -1);
  const weeksBack = daysBetween(mondayOf(date), mondayOf(today)) / 7;
  const hasHabits = actions.some((a) => a.kind === 'habit');

  const done = due.filter((row) => row.marked).length;
  const left = due.length - done;
  // A past day is told in the past, without promising what may no longer be possible.
  const remaining =
    left === 0
      ? ''
      : date === today
        ? `te ${left === 1 ? 'queda' : 'quedan'} ${left}`
        : `${left === 1 ? 'quedó' : 'quedaron'} ${left} sin marcar`;
  // With one mandala chosen only that one is spoken of, never the whole day.
  const leftWords = only
    ? joined('En este mandala', remaining)
    : remaining && capitalize(date === today ? `${remaining} para completar el día` : remaining);

  return (
    <>
      {openDates.length === 2 && openDates[0] === today && openDates[1] === yesterday ? (
        <div className="segmented" role="group" aria-label="Día que marcas" data-at={openDates.indexOf(date)}>
          {openDates.map((open) => (
            <button key={open} type="button" aria-pressed={open === date} onClick={() => pick(open)}>
              {dayName(open, today)}
            </button>
          ))}
        </div>
      ) : openDates.length > 1 ? (
        <label className="field day-pick">
          <span>Día que marcas</span>
          <select value={date} onChange={(event) => pick(event.target.value)}>
            {openDates.map((open) => (
              <option key={open} value={open}>
                {dayName(open, today)}
              </option>
            ))}
          </select>
        </label>
      ) : (
        date !== today && (
          <p className="note">
            Estás marcando el {formatWeekday(date)} {formatDay(date)}.
          </p>
        )
      )}

      {mandalas.length > 1 && (
        <div className="filter" role="group" aria-label="Mandala que ves">
          {[{ id: '', name: 'Todos' }, ...mandalas].map((mandala) => (
            <button key={mandala.id} type="button" aria-pressed={mandala.id === only} onClick={() => pickMandala(mandala.id)}>
              {mandala.name}
            </button>
          ))}
        </div>
      )}

      {due.length > 0 && (
        <div key={`due-${picked}-${only}`} className={fading}>
          <div className="day-head">
            <h2 className="group">{date === today ? 'Toca hoy' : date === yesterday ? 'Tocaba ayer' : 'Tocaba ese día'}</h2>
            <p className="day-count">
              {done} de {plural(due.length, 'hábito', 'hábitos')}
            </p>
          </div>
          {due.length <= MAX_DOTS && <Dots done={done} expected={due.length} />}
          {leftWords && <p className="day-left">{leftWords}</p>}
          {habitRows(due, dueNote)}
        </div>
      )}
      <p className={complete ? 'day-done shown' : 'day-done'} role="status">
        {complete ? 'Día completo. Bien hecho.' : ''}
      </p>
      {weekly.length > 0 && (
        <div key={`week-${picked}-${only}`} className={fading}>
          <h2 className="group sub">{weeksBack === 0 ? 'Esta semana' : weeksBack === 1 ? 'La semana pasada' : 'Esa semana'}</h2>
          {habitRows(weekly, weeklyNote)}
        </div>
      )}
      {due.length === 0 && weekly.length === 0 && (
        <div className="card">
          <p>
            {!hasHabits
              ? 'Todavía no tienes hábitos.'
              : only
                ? 'En este mandala no toca nada.'
                : date === today
                  ? 'Hoy no te toca nada.'
                  : 'Ese día no tocaba nada.'}
          </p>
          <Link className="link as-link" to={only ? `/mandala?m=${only}` : '/mandala'}>
            Ir al mandala
          </Link>
        </div>
      )}

      {objectives.length > 0 && <Objectives data={data} objectives={objectives} today={today} show={show} />}
      <Paused data={data} chosen={chosen} />
    </>
  );
}

function Dots({ done, expected }: { done: number; expected: number }) {
  return (
    <span className="dots" aria-hidden="true">
      {Array.from({ length: expected }, (_, i) => (
        <i key={i} className={i < done ? 'on' : undefined} />
      ))}
    </span>
  );
}

function dueWords(dueOn: string, today: string) {
  const left = daysBetween(today, dueOn);
  if (left < 0) return `Venció el ${formatDay(dueOn)}`;
  if (left === 0) return 'Vence hoy';
  if (left === 1) return 'Vence mañana';
  return `Para el ${formatDay(dueOn)}, en ${plural(left, 'día', 'días')}`;
}

function Objectives({
  data,
  objectives,
  today,
  show,
}: {
  data: PlanData;
  objectives: Action[];
  today: string;
  show: Show;
}) {
  return (
    <>
      <h2 className="group">Objetivos</h2>
      <ul className="rows list-card">
        {objectives.map((objective) => (
          <li key={objective.id}>
            <span className="what">
              <span className="name">{objective.title}</span>
              <small>{joined(mandalaName(data, objective), dueWords(objective.dueOn!, today))}</small>
            </span>
            <button
              className="button secondary"
              type="button"
              aria-label={`Dar por cumplido: ${objective.title}`}
              onClick={() => show({ type: 'complete', actionId: objective.id })}
            >
              Dar por cumplido
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function Paused({ data, chosen }: { data: PlanData; chosen: (action: Action) => boolean }) {
  const { today } = data.progress!;
  const paused = activeActions(data).filter(chosen).flatMap((action) => {
    const pause = habitProgress(data, action.id)?.pause;
    const area = data.areas.find((a) => a.id === action.areaId && !a.archived);
    return pause && area ? [{ action, pause, area }] : [];
  });

  return paused.map(({ action, pause, area }) => {
    const from =
      pause.startsOn <= today
        ? ''
        : pause.startsOn === addDays(today, 1)
          ? ' desde mañana'
          : ` desde el ${formatDay(pause.startsOn)}`;
    const until = pause.endsOn === `${CURRENT_YEAR}-12-31` ? '' : `, hasta el ${formatDay(pause.endsOn)}`;
    return (
      <Link
        key={action.id}
        className="paused"
        to={`/mandala/${area.position}?m=${area.mandalaId}`}
        state={{ select: action.id }}
      >
        En pausa{from}: {action.title}
        {until}
        {mandalaName(data, action) && ` · ${mandalaName(data, action)}`}
      </Link>
    );
  });
}
