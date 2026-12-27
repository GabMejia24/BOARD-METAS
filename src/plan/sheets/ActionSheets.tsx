import { type FormEvent, useCallback, useEffect, useState } from 'react';
import type { ApiError } from '@/plan/api';
import { ClashNotice, useClashGuard } from '@/plan/ClashNotice';
import { ratedActions } from '@/plan/conflicts';
import { deviceTimeZone, formatDay, formatWeekday, useToday } from '@/plan/dates';
import { ErrorText, FrequencyFields, frequencyProblem, SaveButton } from '@/plan/fields';
import {
  actionAt,
  activeAreas,
  activeMandalas,
  frequencyState,
  freeSquares,
  hasHistory,
  mandalaOf,
  sameFrequency,
  SQUARE_NAMES,
  SQUARES,
} from '@/plan/logic';
import { MandalaField } from '@/plan/MandalaField';
import { errorMessage } from '@/plan/messages';
import { usePlan } from '@/plan/PlanProvider';
import type { Action, Area, Frequency, PlanData } from '@/plan/types';
import { useSave } from '@/plan/useSave';
import { Sheet } from '@/ui/Sheet';

type Props = { data: PlanData; action: Action; onClose: () => void };

export function FrequencySheet({ data, action, proposal, onClose }: Props & { proposal?: Frequency }) {
  const deviceDay = useToday(data.plan?.timezone ?? deviceTimeZone());
  const today = data.progress?.today ?? deviceDay;
  const { current, pending } = frequencyState(data.schedules, action.id, today);
  const [value, setValue] = useState<Frequency>(
    () => proposal ?? (pending ?? current)?.frequency ?? { mode: 'times', times: 3 },
  );
  const { read } = usePlan();
  // undefined: still asking. null: no Monday left this year.
  const [from, setFrom] = useState<string | null | undefined>(undefined);
  const [failed, setFailed] = useState('');
  const { busy, error, setError, save } = useSave();
  const guard = useClashGuard(data);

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
    const store = () =>
      save(async (api) => {
        try {
          await api.setHabitFrequency(action.id, value, from);
        } catch (reason) {
          // The new date has to be seen before confirming again.
          if ((reason as ApiError).message === 'date_changed') ask();
          throw reason;
        }
      }, onClose);
    const rated = ratedActions(data).find((item) => item.id === action.id);
    if (!rated || (rated.frequency && sameFrequency(rated.frequency, value))) return void store();
    guard.check({ ...rated, frequency: value }, store);
  }

  return (
    <Sheet title="Cambiar frecuencia" onClose={onClose}>
      {guard.pending ? (
        <ClashNotice data={data} guard={guard} busy={busy} />
      ) : (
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
      )}
    </Sheet>
  );
}

/** Mandala, area and square pickers shared by moving and restoring. */
function PlaceFields({
  data,
  mandalaId,
  onMandala,
  areas,
  areaId,
  onArea,
  square,
  onSquare,
  squares,
  label,
}: {
  data: PlanData;
  mandalaId: string;
  onMandala: (id: string) => void;
  areas: Area[];
  areaId: string;
  onArea: (id: string) => void;
  square: number;
  onSquare: (square: number) => void;
  squares: readonly number[];
  label: (square: number) => string;
}) {
  return (
    <>
      <MandalaField data={data} value={mandalaId} onChange={onMandala} />
      {areas.length > 0 && (
        <>
          <label className="field">
            <span>Área</span>
            <select value={areaId} onChange={(event) => onArea(event.target.value)}>
              {areas.map((area) => (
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
      )}
    </>
  );
}

/** The mandala an action is in, or the first one if that one is archived. */
function useMandalaChoice(data: PlanData, action: Action) {
  const [chosen, setChosen] = useState(() => mandalaOf(data, action)?.id ?? '');
  const mandalas = activeMandalas(data);
  const mandalaId = mandalas.find((m) => m.id === chosen)?.id ?? mandalas[0]?.id ?? '';
  return [mandalaId, setChosen] as const;
}

export function MoveSheet({ data, action, onClose }: Props) {
  const [mandalaId, setMandalaId] = useMandalaChoice(data, action);
  const [areaChosen, setAreaId] = useState(action.areaId);
  const [chosen, setChosen] = useState(0);
  const { busy, error, save } = useSave();
  const guard = useClashGuard(data);
  const { announce } = usePlan();

  const areas = activeAreas(data, mandalaId);
  const area =
    areas.find((a) => a.id === areaChosen) ?? areas.find((a) => freeSquares(data, a).length > 0) ?? areas[0];
  const areaId = area?.id ?? '';
  const squares = SQUARES.filter((s) => areaId !== action.areaId || s !== action.position);
  const square = squares.includes(chosen as 1)
    ? chosen
    : ((area && freeSquares(data, area)[0]) ?? squares[0]!);
  const occupant = area && actionAt(data, area, square);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!area) return;
    const elsewhere = mandalaOf(data, action)?.id !== mandalaId;
    const name = data.mandalas.find((m) => m.id === mandalaId)?.name;
    const store = () =>
      save(
        (api) => api.moveAction(action.id, areaId, square, occupant?.id ?? null),
        () => {
          if (elsewhere) announce(`«${action.title}» está ahora en ${name}.`);
          onClose();
        },
      );
    const rated = ratedActions(data).find((item) => item.id === action.id);
    if (!rated) return void store();
    guard.check(rated, store);
  }

  return (
    <Sheet title="Mover" onClose={onClose}>
      {guard.pending ? (
        <ClashNotice data={data} guard={guard} busy={busy} />
      ) : (
        <form className="stack" onSubmit={submit}>
          <p className="name">{action.title}</p>
          <PlaceFields
            data={data}
            mandalaId={mandalaId}
            // A square picked for one area says nothing about another: suggest a free one again.
            onMandala={(id) => {
              setMandalaId(id);
              setChosen(0);
            }}
            areas={areas}
            areaId={areaId}
            onArea={(id) => {
              setAreaId(id);
              setChosen(0);
            }}
            square={square}
            onSquare={setChosen}
            squares={squares}
            label={(s) => {
              const other = area && actionAt(data, area, s);
              return `${SQUARE_NAMES[s]}: ${other ? other.title : 'libre'}`;
            }}
          />
          {!area && <p>Este mandala no tiene áreas. Añade una primero.</p>}
          {occupant && <p className="callout">Se intercambia con «{occupant.title}».</p>}
          <ErrorText>{error}</ErrorText>
          {area && <SaveButton busy={busy}>Mover</SaveButton>}
        </form>
      )}
    </Sheet>
  );
}

export function RestoreSheet({ data, action, onClose }: Props) {
  const [mandalaId, setMandalaId] = useMandalaChoice(data, action);
  const [areaChosen, setAreaId] = useState(action.areaId);
  const [chosen, setChosen] = useState<number>(action.position);
  const { busy, error, save } = useSave();
  const areas = activeAreas(data, mandalaId).filter((a) => freeSquares(data, a).length > 0);
  const area = areas.find((a) => a.id === areaChosen) ?? areas[0];
  const areaId = area?.id ?? '';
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
        <PlaceFields
          data={data}
          mandalaId={mandalaId}
          onMandala={setMandalaId}
          areas={areas}
          areaId={areaId}
          onArea={setAreaId}
          square={square ?? 0}
          onSquare={setChosen}
          squares={free}
          label={(s) => SQUARE_NAMES[s]!}
        />
        {!area && <p>No hay ninguna casilla libre. Añade un área o quita otra acción primero.</p>}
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
