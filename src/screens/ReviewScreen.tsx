import { type FormEvent, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { addDays, deviceTimeZone, formatDay, formatWeekday, mondayOf, useToday } from '@/plan/dates';
import { ErrorText } from '@/plan/fields';
import { GuideInvite } from '@/plan/GuideInvite';
import { activeMandalas, formatNumber, frequencyState, plural, WEEKDAYS, capitalize } from '@/plan/logic';
import { isConnectionError } from '@/plan/messages';
import { PlanGate } from '@/plan/PlanGate';
import { usePlan } from '@/plan/PlanProvider';
import { SheetHost } from '@/plan/SheetHost';
import type { DayMark, Frequency, PlanData, ReviewAnswers, WeekHabit, WeekReview } from '@/plan/types';
import { useDrafts } from '@/plan/useDraft';
import { useSave } from '@/plan/useSave';
import { type SheetRequest, useSheet } from '@/plan/useSheet';
import { Screen } from '@/screens/Screen';
import { iconName } from '@/ui/iconName';
import { Icon } from '@/ui/icons';
import { useOnline } from '@/ui/useOnline';

const QUESTIONS: { field: keyof ReviewAnswers; label: string }[] = [
  { field: 'worked', label: '¿Qué funcionó?' },
  { field: 'hindered', label: '¿Qué estorbó?' },
  { field: 'adjust', label: '¿Qué ajusto?' },
];

type Show = (sheet: SheetRequest) => void;

export function ReviewScreen() {
  const sheets = useSheet();

  return (
    <Screen title="Revisión" heading="Tu semana">
      <PlanGate>
        {(data) => (
          <>
            <Review data={data} show={sheets.show} />
            <SheetHost data={data} {...sheets} />
          </>
        )}
      </PlanGate>
    </Screen>
  );
}

/** Weeks exist once the year is active and has started. */
function Review({ data, show }: { data: PlanData; show: Show }) {
  const deviceDay = useToday(data.plan?.timezone ?? deviceTimeZone());
  const today = data.progress?.today ?? deviceDay;
  const plan = data.plan;

  if (!plan || plan.status === 'preparation') {
    return (
      <>
        <p className="card empty">
          {plan
            ? 'Tu año todavía no empieza. Aquí repasarás tus semanas cuando lo actives.'
            : 'Aquí repasarás cada semana tus hábitos y lo que quieres ajustar.'}
        </p>
        <GuideInvite data={data} />
      </>
    );
  }
  if (plan.status === 'active' && plan.startsOn && today < plan.startsOn) {
    return (
      <p className="card empty">
        Tu año empieza el {formatWeekday(plan.startsOn)} {formatDay(plan.startsOn)}. Entonces aparecerá tu primera semana.
      </p>
    );
  }
  return <Weeks data={data} show={show} />;
}

/**
 * The week asked for, read again with every new reading of the plan. An answer that arrives
 * after another week was asked for is dropped.
 */
function useWeek(planId: string, asked: string | null, progress: unknown, unknownWeek: () => void) {
  const { read, drafts } = usePlan();
  const [answer, setAnswer] = useState<WeekReview | null>(null);
  const [failed, setFailed] = useState<{ week: string | null; offline: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const sequence = useRef(0);
  // Without a week in the address, a reload keeps the one on screen even if the default moved on.
  const shown = useRef<string | null>(null);
  const drop = useRef(unknownWeek);
  drop.current = unknownWeek;

  useEffect(() => {
    const own = ++sequence.current;
    const week = asked ?? shown.current;
    setFailed(null);
    read((api) => api.loadWeekReview(planId, week)).then(
      (next) => {
        if (own !== sequence.current) return;
        shown.current = next.weekStart;
        setAnswer(next);
      },
      (error) => {
        if (own !== sequence.current) return;
        if (week && (error as { message?: string }).message === 'invalid_week') {
          shown.current = null;
          // Dropping the week of the address asks again by itself.
          if (asked) drop.current();
          else setAttempt((n) => n + 1);
        } else setFailed({ week, offline: isConnectionError(error) });
      },
    );
    return () => {
      sequence.current++;
    };
  }, [read, planId, asked, progress, attempt]);

  // Shows what was saved, from here or an earlier visit, without waiting to read it back.
  useEffect(
    () =>
      drafts.onAccept((key, text) => {
        const [kind, week = '', field] = key.split(':');
        if (kind !== 'review') return;
        setAnswer((current) =>
          current?.weekStart === week
            ? { ...current, review: { worked: '', hindered: '', adjust: '', ...current.review, [field!]: text } }
            : current,
        );
      }),
    [drafts],
  );

  return { answer, failed, retry: () => setAttempt((n) => n + 1) };
}

function weekRange(start: string) {
  const end = addDays(start, 6);
  const from = start.slice(0, 7) === end.slice(0, 7) ? String(Number(start.slice(8))) : formatDay(start);
  return `${from} a ${formatDay(end)}`;
}

function Weeks({ data, show }: { data: PlanData; show: Show }) {
  const [params, setParams] = useSearchParams();
  const asked = params.get('semana');
  const { answer, failed, retry } = useWeek(data.plan!.id, asked, data.progress, () =>
    setParams({}, { replace: true }),
  );
  const online = useOnline();
  const week = asked ?? answer?.weekStart ?? null;
  const loaded = answer && answer.weekStart === week ? answer : null;
  // Only a change of week fades the content in.
  const [first] = useState(week);
  const [moved, setMoved] = useState(false);

  const go = (days: number) => {
    setMoved(true);
    setParams({ semana: addDays(week!, days) }, { replace: true });
  };

  return (
    <div className="review">
      {!online && <p className="card">Sin conexión. Para guardar tu revisión necesitas conexión.</p>}
      {data.plan!.status === 'closed' && (
        <p className="card">El año está cerrado. Puedes mirar tus semanas, sin cambiarlas.</p>
      )}
      {week && answer && (
        <div className="week-nav">
          <button
            type="button"
            aria-label="Semana anterior"
            disabled={week <= answer.firstWeek}
            onClick={() => go(-7)}
          >
            <span aria-hidden="true">‹</span>
          </button>
          <h2 aria-live="polite">{weekRange(week)}</h2>
          <button type="button" aria-label="Semana siguiente" disabled={week >= answer.lastWeek} onClick={() => go(7)}>
            <span aria-hidden="true">›</span>
          </button>
        </div>
      )}
      {loaded ? (
        <>
          {failed && failed.week === week && (
            <div className="card notice">
              <p role="status">No se pudo actualizar esta semana. Puede que veas datos antiguos.</p>
              <button className="link" type="button" onClick={retry}>
                Volver a intentar
              </button>
            </div>
          )}
          <div key={week} className={moved || first !== week ? 'week-body switched' : 'week-body'}>
            <Week data={data} week={loaded} show={show} />
          </div>
        </>
      ) : failed ? (
        <div className="card">
          <p role="alert">
            {failed.offline
              ? 'No se pudo cargar la semana. Revisa tu conexión y vuelve a intentarlo.'
              : 'No se pudo cargar la semana. Inténtalo de nuevo en un momento.'}
          </p>
          <button className="button large" type="button" onClick={retry}>
            Volver a intentar
          </button>
        </div>
      ) : (
        <p className="card muted" role="status">
          Cargando la semana
        </p>
      )}
    </div>
  );
}

type WeekProps = { data: PlanData; week: WeekReview; show: Show };

function Week({ data, week, show }: WeekProps) {
  const closed = data.plan!.status === 'closed';
  const counted = week.habits.filter((h) => h.expected > 0);
  const complete = counted.filter((h) => h.complete).length;
  const sunday = addDays(week.weekStart, 6);
  const several = activeMandalas(data).length > 1;

  return (
    <>
      {!closed && !week.ended && <p className="note">Esta semana todavía no termina.</p>}
      {!closed && week.ended && !week.final && data.progress?.openDates.includes(sunday) && (
        <>
          <p className="note">Todavía puedes corregir el domingo desde Hoy.</p>
          <Link className="link as-link" to="/">
            Ir a Hoy
          </Link>
        </>
      )}
      <dl className="card figures">
        <div>
          <dt>Puntos de la semana</dt>
          <dd>{formatNumber(week.points)}</dd>
        </div>
        <div>
          <dt>Hábitos</dt>
          <dd>{counted.length ? `${complete} de ${counted.length} completos` : 'Ninguno previsto'}</dd>
        </div>
      </dl>

      {week.habits.length === 0 ? (
        <p className="card empty">Esta semana no había hábitos.</p>
      ) : (
        <div className="list-card week-card">
          <div className="week-days letters" aria-hidden="true">
            {['L', 'M', 'X', 'J', 'V', 'S', 'D'].map((letter) => (
              <span key={letter}>{letter}</span>
            ))}
          </div>
          <ul className="week-habits">
            {week.habits.map((habit) => (
              <HabitWeek
                key={habit.actionId}
                habit={habit}
                mandala={several ? (data.mandalas.find((m) => m.id === habit.mandalaId)?.name ?? '') : ''}
              />
            ))}
          </ul>
        </div>
      )}

      {!closed && <Hardest data={data} week={week} show={show} />}
      {closed ? <Answers review={week.review} /> : <Questions data={data} week={week} />}
    </>
  );
}

const DAY_WORDS: Record<DayMark, string> = {
  done: 'hecho',
  missed: 'sin marcar',
  open: 'pendiente',
  none: 'no tocaba',
};

function HabitWeek({ habit, mandala }: { habit: WeekHabit; mandala: string }) {
  const note = [mandala, habit.archived ? 'Archivado' : ''].filter(Boolean).join(' · ');
  return (
    <li>
      <div className="week-habit">
        <Icon name={iconName(habit.icon)} />
        <span className="what">
          <span className="name">{habit.title}</span>
          {note && <small>{note}</small>}
        </span>
        <span className={habit.complete ? 'tally met' : 'tally'}>
          {habit.expected > 0 ? `${habit.done} de ${habit.expected}` : plural(habit.done, 'vez', 'veces')}
        </span>
      </div>
      <ol className="week-days" aria-label={`Días de ${habit.title}`}>
        {habit.days.map((mark, i) => (
          <li key={i}>
            <i className={`day-mark ${mark}`} aria-hidden="true" />
            <span className="visually-hidden">
              {`${capitalize(WEEKDAYS[i]!)}: ${mark === 'none' && habit.mode === 'times' ? 'sin marca' : DAY_WORDS[mark]}`}
            </span>
          </li>
        ))}
      </ol>
    </li>
  );
}

/** One step easier than what is set now, or null when there is none. */
function easier(data: PlanData, habit: WeekHabit): Frequency | null {
  const { today } = data.progress!;
  // As next_frequency_date: a change waits for a Monday of this year, unless the habit has not begun.
  const starts = [data.plan!.startsOn ?? '', data.actions.find((a) => a.id === habit.actionId)?.startsOn ?? ''];
  if (starts.every((day) => today >= day) && addDays(mondayOf(today), 7) > `${data.plan!.year}-12-31`) return null;
  const { current, pending } = frequencyState(data.schedules, habit.actionId, today);
  const frequency = (pending ?? current)?.frequency;
  if (!frequency) return null;
  if (frequency.mode === 'times') {
    return frequency.times > 1 ? { mode: 'times', times: frequency.times - 1 } : null;
  }
  if (frequency.weekdays.length < 2) return null;
  // The last day missed that week which is still one of the habit's days.
  const weekdays = [...frequency.weekdays].sort((a, b) => a - b);
  const missed = weekdays.filter((day) => habit.days[day - 1] === 'missed').at(-1);
  return missed ? { mode: 'days', weekdays: weekdays.filter((day) => day !== missed) } : null;
}

/** "Mantener" hides it for that week, on this device only. */
function useKept(key: string) {
  const [kept, setKept] = useState(() => {
    try {
      return localStorage.getItem(key) !== null;
    } catch {
      return false;
    }
  });
  return [
    kept,
    () => {
      setKept(true);
      try {
        localStorage.setItem(key, '1');
      } catch {
        // Without storage it only stays away until the screen is opened again.
      }
    },
  ] as const;
}

function Hardest({ data, week, show }: { data: PlanData; week: WeekReview; show: Show }) {
  const [kept, keep] = useKept(`review-kept:${data.plan!.id}:${week.weekStart}`);
  const habit = week.habits.find((h) => h.actionId === week.hardest);
  const action = data.actions.find((a) => a.id === week.hardest && !a.archived);
  const area = data.areas.find((a) => a.id === action?.areaId);
  if (kept || !habit || !action || !area) return null;
  const proposal = easier(data, habit);

  return (
    <>
      <h2 className="group">Lo que más costó</h2>
      <section className="card hardest" aria-label="Lo que más costó">
        <p className="hardest-name">
          <Icon name={iconName(action.icon)} />
          <span className="name">{action.title}</span>
        </p>
        <p className="muted">
          Lo hiciste {habit.done} de {habit.expected} veces. ¿Qué quieres hacer?
        </p>
        <div className="choices">
          <button
            className="button secondary"
            type="button"
            onClick={() => {
              keep();
              document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true });
            }}
          >
            Mantener
          </button>
          {proposal && (
            <button
              className="button secondary"
              type="button"
              onClick={() => show({ type: 'frequency', actionId: action.id, proposal })}
            >
              Más fácil
            </button>
          )}
          <Link
            className="button secondary"
            to={`/mandala/${area.position}?m=${area.mandalaId}`}
            state={{ select: action.id }}
          >
            Cambiar
          </Link>
        </div>
      </section>
    </>
  );
}

function Answers({ review }: { review: ReviewAnswers | null }) {
  const written = QUESTIONS.filter(({ field }) => review?.[field]);
  return (
    <>
      <h2 className="group">Tus respuestas</h2>
      {written.length === 0 ? (
        <p className="card empty">No guardaste respuestas esa semana.</p>
      ) : (
        <div className="card answers">
          {written.map(({ field, label }) => (
            <div key={field}>
              <h3>{label}</h3>
              <p>{review![field]}</p>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function Questions({ data, week }: Omit<WeekProps, 'show'>) {
  const drafts = useDrafts();
  const { busy, error, save } = useSave();
  const online = useOnline();
  const [done, setDone] = useState('');
  const key = (field: string) => `review:${week.weekStart}:${field}`;
  const savedText = (field: keyof ReviewAnswers) => week.review?.[field] ?? '';

  function submit(event: FormEvent) {
    event.preventDefault();
    const changes: Partial<ReviewAnswers> = {};
    for (const { field } of QUESTIONS) {
      const text = drafts.changed(key(field));
      if (text !== undefined) changes[field] = text;
    }
    if (Object.keys(changes).length === 0) {
      return setDone(week.review ? 'No hay cambios por guardar.' : 'Escribe algo antes de guardar.');
    }
    setDone('');
    const sent = Object.entries(changes);
    for (const [field, text] of sent) drafts.start(key(field), text);
    void save(
      (api) =>
        drafts.inOrder(`review:${week.weekStart}`, async () => {
          await api.saveReview(data.plan!.id, week.weekStart, changes);
          for (const [field, text] of sent) drafts.accept(key(field), text);
        }),
      () => setDone('Revisión guardada.'),
      // Also when the week or the screen was left while saving.
    ).finally(() => {
      for (const [field] of sent) drafts.finish(key(field));
    });
  }

  return (
    <form onSubmit={submit}>
      <h2 className="group">Tres preguntas</h2>
      <div className="stack questions">
        {QUESTIONS.map(({ field, label }) => (
          <label key={field} className="field">
            <span>{label}</span>
            <textarea
              rows={3}
              maxLength={2000}
              value={drafts.value(key(field), savedText(field))}
              onChange={(event) => {
                setDone('');
                drafts.write(key(field), event.target.value, savedText(field));
              }}
            />
          </label>
        ))}
        <ErrorText>{error}</ErrorText>
        <button className="button large" type="submit" disabled={busy || !online}>
          {busy ? 'Guardando' : 'Guardar revisión'}
        </button>
      </div>
      <p className="saved" role="status">
        {done}
      </p>
    </form>
  );
}
