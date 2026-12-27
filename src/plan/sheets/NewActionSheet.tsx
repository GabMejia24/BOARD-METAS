import { type FormEvent, useState } from 'react';
import { CURRENT_YEAR } from '@/lib/edition';
import { deviceTimeZone, useToday } from '@/plan/dates';
import { ClashNotice, useClashGuard } from '@/plan/ClashNotice';
import {
  DEFAULT_FREQUENCY,
  ErrorText,
  FrequencyFields,
  frequencyProblem,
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
import type { Frequency, ObjectiveSize, PlanData } from '@/plan/types';
import { useSave } from '@/plan/useSave';
import { IconPicker } from '@/ui/IconPicker';
import { iconName } from '@/ui/iconName';
import { Sheet } from '@/ui/Sheet';

type Props = { data: PlanData; areaId: string; position: number; onClose: () => void };

export function NewActionSheet({ data, areaId, position, onClose }: Props) {
  const area = data.areas.find((a) => a.id === areaId);
  const [kind, setKind] = useState<'habit' | 'objective' | null>(null);
  const [title, setTitle] = useState('');
  const [icon, setIcon] = useSuggestedIcon(title, iconName(area?.icon ?? ''));
  const [frequency, setFrequency] = useState<Frequency>(DEFAULT_FREQUENCY);
  const [minutes, setMinutes] = useState('');
  const [reminder, setReminder] = useState('');
  const [dueOn, setDueOn] = useState('');
  const [size, setSize] = useState<ObjectiveSize>('small');
  const [steps, setSteps] = useState<string[]>([]);
  const { busy, error, setError, save } = useSave();
  const guard = useClashGuard(data);
  const today = useToday(data.plan?.timezone ?? deviceTimeZone());
  const first = `${CURRENT_YEAR}-01-01`;
  const min = today > first ? today : first;
  const max = `${CURRENT_YEAR}-12-31`;

  if (!area) return null;

  function submit(event: FormEvent) {
    event.preventDefault();
    const action = { areaId, position, title: title.trim(), icon };
    if (!action.title) return setError('Escribe un nombre.');
    if (kind === 'habit') {
      if (frequencyProblem(frequency)) return setError(frequencyProblem(frequency));
      const takes = parseMinutes(minutes);
      if (takes === undefined) return setError(MINUTES_PROBLEM);
      if (reminder && !timeInRange(reminder, HABIT_TIMES)) return setError(REMINDER_PROBLEM);
      guard.check({ id: 'new', kind, title: action.title, frequency, minutes: takes }, () =>
        save((api) => api.createHabit(action, frequency, takes, reminder || null), onClose),
      );
    } else {
      if (!dueOn) return setError('Elige la fecha límite.');
      if (dueOn < min || dueOn > max) return setError(`La fecha debe ser de ${CURRENT_YEAR} y no haber pasado.`);
      const titles = steps.map((step) => step.trim()).filter(Boolean);
      guard.check({ id: 'new', kind: 'objective', title: action.title, frequency: null, minutes: null }, () =>
        save((api) => api.createObjective(action, dueOn, size, titles), onClose),
      );
    }
  }

  if (!kind) {
    return (
      <Sheet title={`Añadir en ${area.name}`} onClose={onClose}>
        <div className="stack">
          <button className="choice" type="button" onClick={() => setKind('habit')}>
            <b>Hábito</b>
            <span>Algo que repites cada semana.</span>
          </button>
          <button className="choice" type="button" onClick={() => setKind('objective')}>
            <b>Objetivo</b>
            <span>Algo que logras una vez, antes de una fecha.</span>
          </button>
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet title={kind === 'habit' ? 'Nuevo hábito' : 'Nuevo objetivo'} onClose={onClose}>
      {guard.pending ? (
        <ClashNotice data={data} guard={guard} busy={busy} onUseExisting={onClose} />
      ) : (
      <form className="stack" onSubmit={submit} noValidate>
        <TextField label="Nombre" value={title} onChange={setTitle} maxLength={80} />
        <IconPicker value={icon} onChange={setIcon} />
        {kind === 'habit' ? (
          <>
            <FrequencyFields value={frequency} onChange={setFrequency} />
            <MinutesField value={minutes} onChange={setMinutes} />
            <ReminderTimeField value={reminder} onChange={setReminder} />
          </>
        ) : (
          <>
            <ObjectiveFields dueOn={dueOn} onDueOn={setDueOn} min={min} max={max} size={size} onSize={setSize} />
            {steps.map((step, i) => (
              <div className="step-edit" key={i}>
                <TextField
                  label={`Paso ${i + 1}`}
                  value={step}
                  onChange={(value) => setSteps(steps.map((s, j) => (i === j ? value : s)))}
                  maxLength={120}
                />
                <button className="link" type="button" onClick={() => setSteps(steps.filter((_, j) => i !== j))}>
                  Quitar
                </button>
              </div>
            ))}
            <button className="link" type="button" onClick={() => setSteps([...steps, ''])}>
              Añadir un paso
            </button>
          </>
        )}
        <ErrorText>{error}</ErrorText>
        <SaveButton busy={busy}>Guardar</SaveButton>
      </form>
      )}
    </Sheet>
  );
}
