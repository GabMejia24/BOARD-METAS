import { type FormEvent, useState } from 'react';
import { CURRENT_YEAR } from '@/lib/edition';
import { ClashNotice, useClashGuard } from '@/plan/ClashNotice';
import { ratedActions } from '@/plan/conflicts';
import {
  ErrorText,
  MinutesField,
  MINUTES_PROBLEM,
  ObjectiveFields,
  parseMinutes,
  HABIT_TIMES,
  REMINDER_PROBLEM,
  ReminderTimeField,
  timeInRange,
  SaveButton,
  TextField,
  useSuggestedIcon,
} from '@/plan/fields';
import { stepsOf } from '@/plan/logic';
import type { Action, PlanData } from '@/plan/types';
import { useSave } from '@/plan/useSave';
import { IconPicker } from '@/ui/IconPicker';
import { iconName } from '@/ui/iconName';
import { Sheet } from '@/ui/Sheet';

export function EditActionSheet({ data, action, onClose }: { data: PlanData; action: Action; onClose: () => void }) {
  // Only what is changed here is sent, so an old form cannot undo a change from another device.
  const [opened] = useState(() => ({
    title: action.title,
    icon: iconName(action.icon),
    dueOn: action.dueOn ?? '',
    size: action.size ?? 'small',
    minutes: action.minutes === null ? '' : String(action.minutes),
    reminder: action.reminderTime ?? '',
  }));
  const [reminder, setReminder] = useState(opened.reminder);
  const [minutes, setMinutes] = useState(opened.minutes);
  const [title, setTitle] = useState(opened.title);
  const [icon, setIcon] = useSuggestedIcon(title, 'estrella', opened.icon);
  const [dueOn, setDueOn] = useState(opened.dueOn);
  const [size, setSize] = useState(opened.size);
  // `from` is the name the step had when typing started.
  const [names, setNames] = useState<Record<string, { value: string; from: string }>>({});
  const [added, setAdded] = useState('');
  const { busy, error, setError, save } = useSave();
  const guard = useClashGuard(data);
  const steps = stepsOf(data.steps, action.id);
  const locked = action.completedOn !== null;
  const objective = action.kind === 'objective';

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!title.trim()) return setError('Escribe un nombre.');
    if (objective && !dueOn) return setError('Elige la fecha límite.');
    const renamed = steps.filter((step) => names[step.id] && names[step.id]!.value !== names[step.id]!.from);
    if (renamed.some((step) => !names[step.id]!.value.trim())) return setError('Cada paso necesita un nombre.');
    const takes = objective ? null : parseMinutes(minutes);
    if (takes === undefined) return setError(MINUTES_PROBLEM);
    // A time saved by other means is left alone unless it is changed here.
    if (reminder !== opened.reminder && reminder && !timeInRange(reminder, HABIT_TIMES)) {
      return setError(REMINDER_PROBLEM);
    }
    const changes = {
      ...(title !== opened.title && { title: title.trim() }),
      ...(icon !== opened.icon && { icon }),
      ...(objective && dueOn !== opened.dueOn && { dueOn }),
      ...(objective && size !== opened.size && { size }),
      ...(!objective && minutes !== opened.minutes && { minutes: takes }),
      ...(!objective && reminder !== opened.reminder && { reminderTime: reminder || null }),
    };
    // A step typed but not yet added is part of what is being saved.
    const pending = objective && !locked ? added.trim() : '';
    const store = () =>
      save(async (api) => {
        if (Object.keys(changes).length > 0) await api.updateAction(action.id, changes);
        for (const step of renamed) await api.updateStep(step.id, { title: names[step.id]!.value.trim() });
        if (pending) await api.addStep(data.plan!.id, action.id, nextPosition(), pending);
      }, onClose);
    // Only the name and the minutes can start a clash.
    const current = ratedActions(data).find((item) => item.id === action.id);
    if (!current || (changes.title === undefined && changes.minutes === undefined)) return void store();
    guard.check({ ...current, title: title.trim(), minutes: takes }, store);
  }

  const nextPosition = () => Math.max(0, ...steps.map((step) => step.position)) + 1;

  function move(index: number, by: -1 | 1) {
    const ids = steps.map((step) => step.id);
    [ids[index], ids[index + by]] = [ids[index + by]!, ids[index]!];
    void save((api) => api.reorderSteps(action.id, ids));
  }

  function add() {
    const sent = added;
    if (!sent.trim()) return setError('Escribe el paso.');
    void save(
      (api) => api.addStep(data.plan!.id, action.id, nextPosition(), sent.trim()),
      // What was typed while saving is the next step, and stays.
      () => setAdded((current) => (current === sent ? '' : current)),
    );
  }

  return (
    <Sheet title={objective ? 'Editar objetivo' : 'Editar hábito'} onClose={onClose}>
      {guard.pending ? (
        <ClashNotice
          data={data}
          guard={guard}
          busy={busy}
          onUseExisting={title === opened.title ? undefined : onClose}
        />
      ) : (
      <form className="stack" onSubmit={submit} noValidate>
        <TextField label="Nombre" value={title} onChange={setTitle} maxLength={80} />
        <IconPicker value={icon} onChange={setIcon} />
        {!objective && <MinutesField value={minutes} onChange={setMinutes} />}
        {!objective && <ReminderTimeField value={reminder} onChange={setReminder} />}
        {objective && (
          <>
            <ObjectiveFields
              dueOn={dueOn}
              onDueOn={setDueOn}
              min={action.startsOn > `${CURRENT_YEAR}-01-01` ? action.startsOn : `${CURRENT_YEAR}-01-01`}
              max={`${CURRENT_YEAR}-12-31`}
              size={size}
              onSize={setSize}
            />
            <h3>Pasos</h3>
            {locked && <p className="muted">Este objetivo ya está cumplido, así que sus pasos no se cambian.</p>}
            <ol className="steps-edit">
              {steps.map((step, i) => (
                <li key={step.id}>
                  {locked ? (
                    <span className="name">{step.title}</span>
                  ) : (
                    <>
                      <TextField
                        label={`Paso ${i + 1}`}
                        value={names[step.id]?.value ?? step.title}
                        onChange={(value) =>
                          setNames({ ...names, [step.id]: { value, from: names[step.id]?.from ?? step.title } })
                        }
                        maxLength={120}
                      />
                      <div className="step-tools">
                        <button
                          type="button"
                          aria-label={`Subir ${step.title}`}
                          disabled={busy || i === 0}
                          onClick={() => move(i, -1)}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          aria-label={`Bajar ${step.title}`}
                          disabled={busy || i === steps.length - 1}
                          onClick={() => move(i, 1)}
                        >
                          ↓
                        </button>
                        <button
                          className="link"
                          type="button"
                          aria-label={`Borrar ${step.title}`}
                          disabled={busy}
                          onClick={() => void save((api) => api.deleteStep(step.id))}
                        >
                          Borrar
                        </button>
                      </div>
                    </>
                  )}
                </li>
              ))}
            </ol>
            {!locked && (
              <div className="step-edit">
                <TextField label="Paso nuevo" value={added} onChange={setAdded} maxLength={120} />
                <button className="button secondary" type="button" disabled={busy} onClick={add}>
                  Añadir
                </button>
              </div>
            )}
          </>
        )}
        <ErrorText>{error}</ErrorText>
        <SaveButton busy={busy}>Guardar</SaveButton>
      </form>
      )}
    </Sheet>
  );
}
