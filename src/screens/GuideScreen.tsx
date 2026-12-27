import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useDirection } from '@/ui/motion';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router';
import { CURRENT_YEAR, LAST_YEAR } from '@/lib/edition';
import { deviceTimeZone, formatDay, useToday } from '@/plan/dates';
import { AREA_EXAMPLES, REWARD_EXAMPLES } from '@/plan/examples';
import { ErrorText } from '@/plan/fields';
import {
  actionsIn,
  actionsOfMandala,
  activeAreas,
  activeMandalas,
  firstIncompleteStep,
  freeAreaPositions,
  freeSquares,
  frequencyWords,
  GUIDE_STEPS,
  hasHistory,
  plural,
  sameFrequency,
  stepsOf,
} from '@/plan/logic';
import { clashesWith } from '@/plan/conflicts';
import { usePlan } from '@/plan/PlanProvider';
import { PlanGate } from '@/plan/PlanGate';
import { SheetHost } from '@/plan/SheetHost';
import { createExample, type Example, EXAMPLE_DUE_ON, exampleDraft, examplesOf } from '@/plan/suggestions';
import type { Action, Area, PlanData } from '@/plan/types';
import { useSave } from '@/plan/useSave';
import { useSheet } from '@/plan/useSheet';
import { Screen } from '@/screens/Screen';
import { Icon } from '@/ui/icons';
import { iconName } from '@/ui/iconName';

export function GuideScreen() {
  return (
    <Screen title="Guía inicial">
      <PlanGate>{(data) => <Guide data={data} />}</PlanGate>
    </Screen>
  );
}

const sameName = (a: string, b: string) => a.trim().toLocaleLowerCase('es') === b.trim().toLocaleLowerCase('es');

type Sheets = ReturnType<typeof useSheet>;
type StepProps = { data: PlanData; sheets: Sheets; go: (step: number) => void };

function Guide({ data }: { data: PlanData }) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const sheets = useSheet();
  const asked = Number(params.get('paso'));
  const step = Number.isInteger(asked) && asked >= 1 && asked <= 6 ? asked : 0;
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(step);
  const direction = useDirection(step);

  useEffect(() => {
    if (shown.current !== 0 && step !== 0 && shown.current !== step) {
      window.scrollTo(0, 0);
      heading.current?.focus({ preventScroll: true });
    }
    shown.current = step;
  }, [step]);

  const status = data.plan?.status;
  if (status === 'active' || status === 'closed') {
    return (
      <div className="card">
        <p>
          {status === 'active'
            ? `Tu ${CURRENT_YEAR} ya está activo. Puedes cambiar todo desde el mandala.`
            : `${CURRENT_YEAR} está cerrado. Puedes consultarlo en el mandala.`}
        </p>
        <Link className="button large as-link" to="/mandala">
          Ir al mandala
        </Link>
      </div>
    );
  }
  // The address keeps the step, so it stays put while saving changes what is complete.
  if (step === 0) return <Navigate to={`/guia?paso=${firstIncompleteStep(data)}`} replace />;
  // Areas, actions and rewards belong to a plan, which the goal creates.
  if (step > 2 && !data.plan) return <Navigate to="/guia?paso=2" replace />;

  const go = (next: number) => void navigate(`/guia?paso=${next}`);
  const Step = [VisionStep, GoalStep, AreasStep, ActionsStep, RewardStep, ActivateStep][step - 1]!;

  return (
    <div className="guide">
      <div className="progress">
        <p>
          Paso {step} de {GUIDE_STEPS.length}
        </p>
        <span aria-hidden="true">
          {GUIDE_STEPS.map((name, i) => (
            <i key={name} className={i < step ? 'done' : ''} />
          ))}
        </span>
      </div>
      <div className="guide-slide">
        <div key={step} className={`guide-step ${direction}`}>
          <h2 ref={heading} tabIndex={-1} className="group">
            {GUIDE_STEPS[step - 1]}
          </h2>
          <Step data={data} sheets={sheets} go={go} />
        </div>
      </div>
      <SheetHost data={data} {...sheets} />
    </div>
  );
}

function Nav({
  step,
  go,
  onNext,
  busy = false,
}: {
  step: number;
  go: (step: number) => void;
  /** Without it, the button submits the form around it. */
  onNext?: () => void;
  busy?: boolean;
}) {
  return (
    <div className="guide-nav">
      {step > 1 && (
        <button className="button secondary" type="button" disabled={busy} onClick={() => go(step - 1)}>
          Atrás
        </button>
      )}
      <button className="button" type={onNext ? 'button' : 'submit'} onClick={onNext} disabled={busy}>
        {busy ? 'Guardando' : 'Seguir'}
      </button>
    </div>
  );
}

function VisionStep({ data, go }: StepProps) {
  const [vision, setVision] = useState(data.vision);
  const { busy, error, save } = useSave();
  const { drafts } = usePlan();

  // Leaving this step creates the plan, so coming back resumes at the next one.
  function leave(text?: string) {
    const changed = text !== undefined && text !== data.vision;
    if (data.plan && !changed) return go(2);
    void save(
      async (api) => {
        if (changed) {
          await drafts.inOrder('vision', async () => {
            await api.saveVision(text);
            drafts.discard('vision');
          });
        }
        if (!data.plan) await api.startPlan(CURRENT_YEAR, deviceTimeZone());
      },
      () => go(2),
    );
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    leave(vision.trim());
  }

  return (
    <form className="stack" onSubmit={submit}>
      <p className="muted">Un texto corto. No pertenece a ningún año y puedes cambiarlo cuando quieras.</p>
      <label className="field">
        <span>¿Dónde quieres estar al final de {LAST_YEAR}?</span>
        <textarea rows={6} maxLength={4000} value={vision} onChange={(event) => setVision(event.target.value)} />
      </label>
      <ErrorText>{error}</ErrorText>
      <Nav step={1} go={go} busy={busy} />
      <button className="link" type="button" disabled={busy} onClick={() => leave()}>
        Saltar este paso
      </button>
    </form>
  );
}

function GoalStep({ data, go }: StepProps) {
  // The mandala being written about, even if another device changes which one is first.
  const [opened] = useState(() => ({
    mandalaId: data.plan ? activeMandalas(data)[0]?.id : undefined,
    goal: data.plan?.centralGoal ?? '',
  }));
  const [goal, setGoal] = useState(opened.goal);
  const { busy, error, setError, save } = useSave();

  function submit(event: FormEvent) {
    event.preventDefault();
    const text = goal.trim();
    if (!text) return setError('Escribe tu meta. Una frase basta.');
    if (text === opened.goal) return go(3);
    void save(
      async (api) => {
        if (opened.mandalaId) return api.updateMandala(opened.mandalaId, { goal: text });
        const id = data.plan?.id ?? (await api.startPlan(CURRENT_YEAR, deviceTimeZone()));
        await api.saveCentralGoal(id, text);
      },
      () => go(3),
    );
  }

  return (
    <form className="stack" onSubmit={submit}>
      <p className="muted">Lo más importante que quieres lograr. Irá en el centro de tu mandala.</p>
      <label className="field">
        <span>Tu meta de {CURRENT_YEAR}</span>
        <textarea rows={3} maxLength={200} value={goal} onChange={(event) => setGoal(event.target.value)} />
      </label>
      <ErrorText>{error}</ErrorText>
      <Nav step={2} go={go} busy={busy} />
    </form>
  );
}

/** The guide works on the first mandala; a plan always has one. */
const firstMandala = (data: PlanData) => activeMandalas(data)[0]!;

function AreasStep({ data, sheets, go }: StepProps) {
  const { busy, error, setError, save } = useSave();
  const mandalaId = firstMandala(data).id;
  const areas = activeAreas(data, mandalaId);
  const own = areas.filter((a) => !AREA_EXAMPLES.some((e) => sameName(e.name, a.name)));
  const choices = [...AREA_EXAMPLES, ...own];
  const position = freeAreaPositions(data, mandalaId)[0];

  function toggle(name: string, icon: string) {
    const area = areas.find((a) => sameName(a.name, name));
    if (area) {
      if (actionsIn(data, area).length > 0) sheets.show({ type: 'removeArea', areaId: area.id });
      else void save((api) => api.removeArea(area.id));
    } else if (!position) {
      setError('Ya tienes 8 áreas. Quita una para añadir otra.');
    } else {
      void save((api) => api.addArea(data.plan!.id, mandalaId, position, name, icon));
    }
  }

  return (
    <div className="stack">
      <p className="muted">Elige hasta 8 partes de tu vida. Toca una para añadirla o quitarla.</p>
      <div className="chips" aria-busy={busy}>
        {choices.map(({ name, icon }) => (
          <button
            key={name}
            className="chip"
            type="button"
            aria-pressed={areas.some((a) => sameName(a.name, name))}
            // The second tap of a double tap would undo the first.
            onClick={(event) => event.detail < 2 && toggle(name, icon)}
          >
            <Icon name={iconName(icon)} />
            <span>{name}</span>
          </button>
        ))}
      </div>
      <p role="status" className="muted">
        {busy ? 'Guardando' : `Llevas ${plural(areas.length, 'área', 'áreas')} de 8.`}
      </p>
      {position && (
        <button className="button secondary" type="button" onClick={() => sheets.show({ type: 'area', mandalaId, position })}>
          Otra área
        </button>
      )}
      <ErrorText>{error}</ErrorText>
      <Nav
        step={3}
        go={go}
        busy={busy}
        onNext={() => (areas.length ? go(4) : setError('Elige al menos un área para seguir.'))}
      />
    </div>
  );
}

function ActionsStep({ data, sheets, go }: StepProps) {
  const mandalaId = firstMandala(data).id;
  const areas = activeAreas(data, mandalaId);
  const habits = actionsOfMandala(data, mandalaId).filter((a) => a.kind === 'habit').length;
  // One save at a time across every area: two would ask for the same square.
  const saving = useSave();

  return (
    <div className="stack">
      <p className="muted">Lo que harás en cada área. Toca un ejemplo para añadirlo o quitarlo. Recomendamos empezar con 3 a 5 hábitos.</p>
      <p className="callout" role="status">
        {saving.busy ? 'Guardando' : `Llevas ${plural(habits, 'hábito', 'hábitos')}.`}
      </p>
      {areas.length === 0 && <p>Primero elige tus áreas en el paso anterior.</p>}
      {areas.map((area) => (
        <AreaActions key={area.id} data={data} area={area} sheets={sheets} save={saving.save} />
      ))}
      <ErrorText>{saving.error}</ErrorText>
      <Nav
        step={4}
        go={go}
        busy={saving.busy}
        onNext={() =>
          actionsOfMandala(data, mandalaId).length ? go(5) : saving.setError('Añade al menos una acción para seguir.')
        }
      />
    </div>
  );
}

function AreaActions({
  data,
  area,
  sheets,
  save,
}: {
  data: PlanData;
  area: Area;
  sheets: Sheets;
  save: ReturnType<typeof useSave>['save'];
}) {
  const actions = actionsIn(data, area);
  const square = freeSquares(data, area)[0];
  const example = AREA_EXAMPLES.find((e) => sameName(e.name, area.name));
  // Examples show as pressed chips; the list is for the rest.
  const examples = example ? examplesOf(example) : [];
  const matches = (action: Action, title: string, kind: Action['kind']) =>
    action.kind === kind && sameName(action.title, title);
  const own = actions.filter((a) => !examples.some((e) => matches(a, e.title, e.kind)));

  /** Whether removing it would lose something typed or chosen after adding it. */
  function edited(action: Action) {
    if (hasHistory(data, action)) return true;
    if (action.minutes !== null || data.links.some((l) => l.a === action.id || l.b === action.id)) return true;
    const original = examples.find((e) => matches(action, e.title, e.kind))!;
    if (action.icon !== original.icon) return true;
    if (original.kind === 'objective') {
      return action.dueOn !== EXAMPLE_DUE_ON || action.size !== original.size || stepsOf(data.steps, action.id).length > 0;
    }
    const schedules = data.schedules.filter((s) => s.actionId === action.id);
    return schedules.length !== 1 || !sameFrequency(schedules[0]!.frequency, original.frequency);
  }

  function chip(example: Example, detail: string) {
    const { title, icon, kind } = example;
    const chosen = actions.find((a) => matches(a, title, kind));
    const on = chosen !== undefined;
    return (
      <button
        key={`${kind} ${title}`}
        className="chip"
        type="button"
        aria-pressed={on}
        disabled={!on && !square}
        onClick={(event) => {
          // The second tap of a double tap would undo the first.
          if (event.detail > 1) return;
          if (chosen && edited(chosen)) sheets.show({ type: 'remove', actionId: chosen.id });
          else if (chosen) void save((api) => api.deleteAction(chosen.id));
          else if (!square) return;
          else if (clashesWith(data, exampleDraft(example)).length > 0) {
            sheets.show({ type: 'suggestion', areaId: area.id, kind, title });
          } else void save((api) => createExample(api, area.id, square, example));
        }}
      >
        <Icon name={iconName(icon)} />
        <span>
          {title}
          <small>{on ? 'Añadido' : detail}</small>
        </span>
      </button>
    );
  }

  return (
    <section className="card area-actions" aria-label={area.name}>
      <h3 className="name">
        <Icon name={iconName(area.icon)} />
        <span>{area.name}</span>
      </h3>
      {own.length > 0 && (
        <ul className="rows">
          {own.map((action) => (
            <li key={action.id}>
              <Icon name={iconName(action.icon)} />
              <span className="what">
                <span className="name">{action.title}</span>
                <small>{action.kind === 'habit' ? 'Hábito' : 'Objetivo'}</small>
              </span>
              <button
                className="link"
                type="button"
                aria-label={`Quitar ${action.title}`}
                onClick={() => sheets.show({ type: 'remove', actionId: action.id })}
              >
                Quitar
              </button>
            </li>
          ))}
        </ul>
      )}
      {example && (
        <div className="chips">
          {examples.map((e) => chip(e, e.kind === 'habit' ? frequencyWords(e.frequency) : 'Objetivo'))}
        </div>
      )}
      {square ? (
        <button
          className="button secondary"
          type="button"
          aria-label={`Crear la mía en ${area.name}`}
          onClick={() => sheets.show({ type: 'newAction', areaId: area.id, position: square })}
        >
          Crear la mía
        </button>
      ) : (
        <p className="muted">Esta área ya tiene sus 8 acciones.</p>
      )}
    </section>
  );
}

function RewardStep({ data, sheets, go }: StepProps) {
  const { busy, error, setError, save } = useSave();

  return (
    <div className="stack">
      <p className="muted">Algo que te darás al juntar puntos. Elige al menos uno.</p>
      {data.rewards.length > 0 && (
        <ul className="rows list-card">
          {data.rewards.map((reward) => (
            <li key={reward.id}>
              <Icon name={iconName(reward.icon)} />
              <span className="what">
                <span className="name">{reward.name}</span>
                <small>{reward.cost} puntos</small>
              </span>
              <button
                className="link"
                type="button"
                aria-label={`Quitar ${reward.name}`}
                onClick={() => void save((api) => api.archiveReward(reward.id))}
              >
                Quitar
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="chips" aria-busy={busy}>
        {REWARD_EXAMPLES.map(({ name, icon, cost }) => {
          const on = data.rewards.some((r) => sameName(r.name, name));
          return (
            <button
              key={name}
              className="chip"
              type="button"
              aria-pressed={on}
              onClick={() => {
                if (!on) void save((api) => api.addReward(data.plan!.id, name, icon, cost));
              }}
            >
              <Icon name={iconName(icon)} />
              <span>
                {name}
                <small>{on ? 'Añadido' : `${cost} puntos`}</small>
              </span>
            </button>
          );
        })}
      </div>
      <button className="button secondary" type="button" onClick={() => sheets.show({ type: 'reward' })}>
        Crear mi premio
      </button>
      <ErrorText>{error}</ErrorText>
      <Nav step={5} go={go} busy={busy} onNext={() => (data.rewards.length ? go(6) : setError('Añade al menos un premio.'))} />
    </div>
  );
}

function ActivateStep({ data, go }: StepProps) {
  const navigate = useNavigate();
  const zone = deviceTimeZone();
  const today = useToday(zone);
  const first = `${CURRENT_YEAR}-01-01`;
  const [fromDayOne, setFromDayOne] = useState(false);
  const { busy, error, save } = useSave();
  const plan = data.plan!;

  // Activating covers the whole year, so this counts every mandala.
  const mandalas = activeMandalas(data);
  const actions = mandalas.flatMap((m) => actionsOfMandala(data, m.id));
  const habits = actions.filter((a) => a.kind === 'habit').length;
  const areaCount = mandalas.reduce((sum, m) => sum + activeAreas(data, m.id).length, 0);
  const missing = [
    !mandalas.some((m) => m.goal.trim()) && { step: 2, text: 'Escribir tu meta central' },
    actions.length === 0 && { step: 4, text: 'Añadir al menos una acción' },
    data.rewards.length === 0 && { step: 5, text: 'Crear al menos un premio' },
  ].filter((item) => !!item);

  const over = today > `${CURRENT_YEAR}-12-31`;
  const offerDayOne = today > first && today <= `${CURRENT_YEAR}-01-31`;
  const from = today <= first || (offerDayOne && fromDayOne) ? first : today;

  return (
    <div className="stack">
      <div className="card">
        <p className="name">
          <b>{plan.centralGoal || 'Sin meta todavía'}</b>
        </p>
        <p className="muted">
          {plural(areaCount, 'área', 'áreas')} · {plural(habits, 'hábito', 'hábitos')} ·{' '}
          {plural(actions.length - habits, 'objetivo', 'objetivos')} · {plural(data.rewards.length, 'premio', 'premios')}
        </p>
      </div>
      {missing.length > 0 && (
        <div className="card">
          <p>Antes de activar te falta:</p>
          <ul>
            {missing.map((item) => (
              <li key={item.step}>
                <Link className="link as-link" to={`/guia?paso=${item.step}`}>
                  {item.text}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      {over ? (
        <p className="message">{CURRENT_YEAR} ya terminó y no se puede activar.</p>
      ) : (
        <p className="callout">
          Tu año contará desde el {formatDay(from)} de {CURRENT_YEAR}.
        </p>
      )}
      {offerDayOne && (
        <label className="check">
          <input type="checkbox" checked={fromDayOne} onChange={(event) => setFromDayOne(event.target.checked)} />
          <span>Contar desde el 1 de enero</span>
        </label>
      )}
      <ErrorText>{error}</ErrorText>
      <button
        className="button large"
        type="button"
        disabled={busy || missing.length > 0 || over}
        onClick={() =>
          void save(
            (api) => api.activateYear(plan.id, zone, offerDayOne && fromDayOne),
            () => void navigate('/mandala'),
          )
        }
      >
        {busy ? 'Guardando' : 'Activar mi año'}
      </button>
      <button className="button secondary" type="button" disabled={busy} onClick={() => go(5)}>
        Atrás
      </button>
    </div>
  );
}
