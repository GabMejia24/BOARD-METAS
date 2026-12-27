import { type ReactNode, useState } from 'react';
import { SIZES, WEEKDAYS, capitalize } from '@/plan/logic';
import { suggestIcon } from '@/plan/suggestIcon';
import type { Frequency, ObjectiveSize } from '@/plan/types';
import type { IconName } from '@/ui/icons';

export function TextField({
  label,
  value,
  onChange,
  maxLength,
  placeholder,
  inputMode,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  maxLength: number;
  placeholder?: string;
  inputMode?: 'numeric';
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <input
        value={value}
        maxLength={maxLength}
        placeholder={placeholder}
        autoComplete="off"
        inputMode={inputMode}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

/** Follows the name as it is typed, until an icon is picked by hand. */
export function useSuggestedIcon(text: string, fallback: IconName, saved?: IconName) {
  const [chosen, setChosen] = useState<IconName | null>(saved ?? null);
  return [chosen ?? suggestIcon(text) ?? fallback, setChosen] as const;
}

export function Options<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="options">
      <legend>{label}</legend>
      <div>
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={option.value === value}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

export const DEFAULT_FREQUENCY: Frequency = { mode: 'days', weekdays: [1, 2, 3, 4, 5, 6, 7] };

export const frequencyProblem = (frequency: Frequency) =>
  frequency.mode === 'days' && frequency.weekdays.length === 0 ? 'Elige al menos un día.' : '';

export function FrequencyFields({ value, onChange }: { value: Frequency; onChange: (value: Frequency) => void }) {
  return (
    <>
      <Options
        label="¿Cuándo lo harás?"
        options={[
          { value: 'days', label: 'Días fijos' },
          { value: 'times', label: 'Veces por semana' },
        ]}
        value={value.mode}
        onChange={(mode) =>
          onChange(mode === value.mode ? value : mode === 'days' ? DEFAULT_FREQUENCY : { mode: 'times', times: 3 })
        }
      />
      {value.mode === 'days' ? (
        <div className="weekdays" role="group" aria-label="Días de la semana">
          {WEEKDAYS.map((name, i) => {
            const day = i + 1;
            const on = value.weekdays.includes(day);
            return (
              <button
                key={name}
                type="button"
                aria-label={capitalize(name)}
                aria-pressed={on}
                onClick={() =>
                  onChange({
                    mode: 'days',
                    weekdays: on
                      ? value.weekdays.filter((d) => d !== day)
                      : [...value.weekdays, day].sort((a, b) => a - b),
                  })
                }
              >
                {['L', 'M', 'X', 'J', 'V', 'S', 'D'][i]}
              </button>
            );
          })}
        </div>
      ) : (
        <Options
          label="Veces cada semana"
          options={['1', '2', '3', '4', '5', '6'].map((n) => ({ value: n, label: n }))}
          value={String(value.times)}
          onChange={(times) => onChange({ mode: 'times', times: Number(times) })}
        />
      )}
    </>
  );
}

/** Null when left empty, undefined when it is not a number of minutes that can be saved. */
export function parseMinutes(text: string): number | null | undefined {
  const value = text.trim();
  if (!value) return null;
  const minutes = Number(value);
  return /^\d+$/.test(value) && minutes >= 1 && minutes <= 600 ? minutes : undefined;
}

export const MINUTES_PROBLEM = 'Escribe los minutos como un número entre 1 y 600.';

export function MinutesField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <TextField
      label="¿Cuánto te toma?"
      value={value}
      onChange={onChange}
      maxLength={3}
      placeholder="Minutos (opcional)"
      inputMode="numeric"
    />
  );
}

export const HABIT_TIMES = { min: '05:00', max: '23:30' };
export const EVENING_TIMES = { min: '12:00', max: '23:30' };

/** Times are HH:MM, so they compare as text. */
export const timeInRange = (time: string, { min, max }: { min: string; max: string }) => time >= min && time <= max;

export const REMINDER_PROBLEM = 'Elige una hora de aviso entre las 05:00 y las 23:30.';

/** Empty means no reminder. */
export function ReminderTimeField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <div className="time-field">
      <label className="field">
        <span>Avisarme a las</span>
        <input
          type="time"
          value={value}
          min={HABIT_TIMES.min}
          max={HABIT_TIMES.max}
          onChange={(event) => onChange(event.target.value)}
        />
      </label>
      {value ? (
        <button className="link" type="button" onClick={() => onChange('')}>
          Quitar hora
        </button>
      ) : (
        <p className="muted">Opcional.</p>
      )}
    </div>
  );
}

export function ObjectiveFields({
  dueOn,
  onDueOn,
  min,
  max,
  size,
  onSize,
}: {
  dueOn: string;
  onDueOn: (value: string) => void;
  min: string;
  max: string;
  size: ObjectiveSize;
  onSize: (value: ObjectiveSize) => void;
}) {
  return (
    <>
      <label className="field">
        <span>Fecha límite</span>
        <input type="date" value={dueOn} min={min} max={max} onChange={(event) => onDueOn(event.target.value)} />
      </label>
      <Options label="Tamaño" options={SIZES} value={size} onChange={onSize} />
    </>
  );
}

export function SaveButton({ busy, children }: { busy: boolean; children: ReactNode }) {
  return (
    <button className="button large" type="submit" disabled={busy}>
      {busy ? 'Guardando' : children}
    </button>
  );
}

export function ErrorText({ children }: { children: string }) {
  return children ? (
    <p className="message" role="alert">
      {children}
    </p>
  ) : null;
}
