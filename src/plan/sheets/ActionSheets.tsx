import { type FormEvent, useCallback, useEffect, useState } from 'react';
import type { ApiError } from '@/plan/api';
import { deviceTimeZone, formatDay, formatWeekday, useToday } from '@/plan/dates';
import { ErrorText, FrequencyFields, frequencyProblem, SaveButton } from '@/plan/fields';
import {
  actionAt,
  activeAreas,
  frequencyState,
  freeSquares,
  hasHistory,
  SQUARE_NAMES,
  SQUARES,
} from '@/plan/logic';
import { errorMessage } from '@/plan/messages';
import { usePlan } from '@/plan/PlanProvider';
import type { Action, Frequency, PlanData } from '@/plan/types';
import { useSave } from '@/plan/useSave';
import { Sheet } from '@/ui/Sheet';

type Props = { data: PlanData; action: Action; onClose: () => void };

export function FrequencySheet({ data, action, onClose }: Props) {
  const deviceDay = useToday(data.plan?.timezone ?? deviceTimeZone());
  const today = data.progress?.today ?? deviceDay;
  const { current, pending } = frequencyState(data.schedules, action.id, today);
  const [value, setValue] = useState<Frequency>(
    () => (pending ?? current)?.frequency ?? { mode: 'times', times: 3 },
  );
  const { read } = usePlan();
  // undefined: still asking. null: no Monday left this year.
  const [from, setFrom] = useState<string | null | undefined>(undefined);
  const [failed, setFailed] = useState('');
  const { busy, error, setError, save } = useSave();

  const ask = useCallback(() => {
    setFailed('');
    setFrom(undefined);
    read((api) => api.frequencyChangeDate(action.id)).then(setFrom, (reason) => setFailed(errorMessage(reason)));
  }, [read, action.id]);

  useEffect(ask, [ask]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (frequencyProblem(value)) return setError(frequencyProblem(value));
    if (!from) return;
    void save(async (api) => {
      try {
        await api.setHabitFrequency(action.id, value, from);
      } catch (reason) {
        // The new date has to be seen before confirming again.
        if ((reason as ApiError).message === 'date_changed') ask();
        throw reason;
      }
    }, onClose);
  }

  return (
    <Sheet title="Cambiar frecuencia" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <p className="name">{action.title}</p>
        <FrequencyFields value={value} onChange={setValue} />
        {failed ? (
          <>
            <ErrorText>{failed}</ErrorText>
            <button className="button secondary large" type="button" onClick={ask}>
              Volver a intentar
            </button>
          </>
        ) : from === undefined ? (
          <p role="status">Mirando desde cuándo vale</p>
        ) : from === null ? (
          <p className="message">Ya no queda ningún lunes este año, así que la frecuencia no se puede cambiar.</p>
        ) : (
          <p className="callout">
            {current && from <= current.effectiveFrom
              ? `Este hábito todavía no empieza. Valdrá desde el ${formatWeekday(from)} ${formatDay(from)}.`
              : `El cambio vale desde el ${formatWeekday(from)} ${formatDay(from)}. Lo anterior no cambia.`}
          </p>
        )}
        <ErrorText>{error}</ErrorText>
        {from ? <SaveButton busy={busy}>Cambiar</SaveButton> : null}
      </form>
    </Sheet>
  );
}

/** Area and square pickers shared by moving and restoring. */
function PlaceFields({
  data,
  areaId,
  onArea,
  square,
  onSquare,
  squares,
  label,
}: {
  data: PlanData;
  areaId: string;
  onArea: (id: string) => void;
  square: number;
  onSquare: (square: number) => void;
  squares: readonly number[];
  label: (square: number) => string;
}) {
  return (
    <>
      <label className="field">
        <span>Área</span>
        <select value={areaId} onChange={(event) => onArea(event.target.value)}>
          {activeAreas(data).map((area) => (
            <option key={area.id} value={area.id}>
              {area.name}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>Casilla</span>
        <select value={square} onChange={(event) => onSquare(Number(event.target.value))}>
          {squares.map((s) => (
            <option key={s} value={s}>
              {label(s)}
            </option>
          ))}
        </select>
      </label>
    </>
  );
}

export function MoveSheet({ data, action, onClose }: Props) {
  const [areaId, setAreaId] = useState(action.areaId);
  const [chosen, setChosen] = useState(0);
  const { busy, error, save } = useSave();
  const area = activeAreas(data).find((a) => a.id === areaId);
  if (!area) return null;

  const squares = SQUARES.filter((s) => areaId !== action.areaId || s !== action.position);
  const square = squares.includes(chosen as 1) ? chosen : (freeSquares(data, area)[0] ?? squares[0]!);
  const occupant = actionAt(data, area, square);

  return (
    <Sheet title="Mover" onClose={onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void save((api) => api.moveAction(action.id, areaId, square, occupant?.id ?? null), onClose);
        }}
      >
        <p className="name">{action.title}</p>
        <PlaceFields
          data={data}
          areaId={areaId}
          onArea={setAreaId}
          square={square}
          onSquare={setChosen}
          squares={squares}
          label={(s) => {
            const other = actionAt(data, area, s);
            return `${SQUARE_NAMES[s]}: ${other ? other.title : 'libre'}`;
          }}
        />
        {occupant && <p className="callout">Se intercambia con «{occupant.title}».</p>}
        <ErrorText>{error}</ErrorText>
        <SaveButton busy={busy}>Mover</SaveButton>
      </form>
    </Sheet>
  );
}

export function RestoreSheet({ data, action, onClose }: Props) {
  const areas = activeAreas(data).filter((a) => freeSquares(data, a).length > 0);
  const [areaId, setAreaId] = useState(
    () => areas.find((a) => a.id === action.areaId)?.id ?? areas[0]?.id ?? '',
  );
  const [chosen, setChosen] = useState<number>(action.position);
  const { busy, error, save } = useSave();
  const area = activeAreas(data).find((a) => a.id === areaId);
  const free = area ? freeSquares(data, area) : [];
  const square = free.includes(chosen as 1) ? chosen : free[0];

  return (
    <Sheet title="Recuperar" onClose={onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (square) void save((api) => api.restoreAction(action.id, areaId, square), onClose);
        }}
      >
        <p className="name">{action.title}</p>
        {area ? (
          <PlaceFields
            data={data}
            areaId={areaId}
            onArea={setAreaId}
            square={square ?? 0}
            onSquare={setChosen}
            squares={free}
            label={(s) => SQUARE_NAMES[s]!}
          />
        ) : (
          <p>No hay ninguna casilla libre. Añade un área o quita otra acción primero.</p>
        )}
        {area && !square && <p>Esta área no tiene casillas libres. Elige otra.</p>}
        <ErrorText>{error}</ErrorText>
        {square ? <SaveButton busy={busy}>Recuperar</SaveButton> : null}
      </form>
    </Sheet>
  );
}

export function RemoveSheet({ data, action, onClose }: Props) {
  const used = hasHistory(data, action);
  const archive = useSave();
  const remove = useSave();
  const busy = archive.busy || remove.busy;

  return (
    <Sheet title="Quitar" onClose={onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (!remove.busy) void archive.save((api) => api.archiveAction(action.id), onClose);
        }}
      >
        <p className="name">{action.title}</p>
        <p>
          {used
            ? 'Ya tiene registros, así que no se borra. Al archivarla libera la casilla y conservas todo.'
            : 'Archivar libera la casilla y podrás recuperarla. Borrar la elimina del todo y no se puede deshacer.'}
        </p>
        <ErrorText>{archive.error || remove.error}</ErrorText>
        <SaveButton busy={archive.busy}>Archivar</SaveButton>
        {!used && (
          <button
            className="button secondary large"
            type="button"
            disabled={busy}
            onClick={() => void remove.save((api) => api.deleteAction(action.id), onClose)}
          >
            {remove.busy ? 'Guardando' : 'Borrar'}
          </button>
        )}
      </form>
    </Sheet>
  );
}
