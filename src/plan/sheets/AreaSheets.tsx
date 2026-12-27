import { type FormEvent, useState } from 'react';
import { ErrorText, SaveButton, TextField, useSuggestedIcon } from '@/plan/fields';
import {
  actionsIn,
  activeMandalas,
  archivedWith,
  areaAt,
  freeAreaPositions,
  plural,
  SQUARE_NAMES,
  SQUARES,
} from '@/plan/logic';
import { MandalaField } from '@/plan/MandalaField';
import type { Area, PlanData } from '@/plan/types';
import { useSave } from '@/plan/useSave';
import { IconPicker } from '@/ui/IconPicker';
import { iconName } from '@/ui/iconName';
import { Sheet } from '@/ui/Sheet';

type Props = { data: PlanData; onClose: () => void };

/** A new area at that place, or the one already there. */
export function AreaSheet({
  data,
  mandalaId,
  position,
  onClose,
  onRemove,
}: Props & { mandalaId: string; position: number; onRemove: (id: string) => void }) {
  // Kept from the moment the sheet opens: after saving, the place may hold another area.
  const [area] = useState(() => areaAt(data, mandalaId, position));
  const [name, setName] = useState(area?.name ?? '');
  const [icon, setIcon] = useSuggestedIcon(name, 'estrella', area && iconName(area.icon));
  const [target, setTarget] = useState(mandalaId);
  const [chosen, setChosen] = useState(position);
  const { busy, error, setError, save } = useSave();
  const moved = target !== mandalaId;
  const place = chosen;

  // In another mandala the same place may be taken: suggest a free one, once. What is picked next stands.
  function chooseMandala(next: string) {
    setTarget(next);
    const taken = next !== mandalaId && areaAt(data, next, position);
    setChosen(taken ? (freeAreaPositions(data, next)[0] ?? position) : position);
  }
  const plan = data.plan!;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return setError('Ponle un nombre al área.');
    void save(async (api) => {
      if (!area) return api.addArea(plan.id, mandalaId, position, name.trim(), icon);
      if (name.trim() !== area.name || icon !== area.icon) await api.updateArea(area.id, name.trim(), icon);
      if (moved || place !== area.position) {
        await api.moveArea(area.id, target, place, areaAt(data, target, place)?.id ?? null);
      }
    }, onClose);
  }

  return (
    <Sheet title={area ? 'Editar área' : 'Nueva área'} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <TextField label="Nombre del área" value={name} onChange={setName} maxLength={40} placeholder="Salud" />
        <IconPicker value={icon} onChange={setIcon} />
        {area && <MandalaField data={data} value={target} onChange={chooseMandala} />}
        {area && (
          <label className="field">
            <span>Lugar en el mandala</span>
            <select value={place} onChange={(event) => setChosen(Number(event.target.value))}>
              {SQUARES.map((square) => {
                const other = areaAt(data, target, square);
                return (
                  <option key={square} value={square}>
                    {SQUARE_NAMES[square]}
                    {other && other.id !== area.id ? `: se intercambia con ${other.name}` : ''}
                  </option>
                );
              })}
            </select>
          </label>
        )}
        <ErrorText>{error}</ErrorText>
        <SaveButton busy={busy}>Guardar</SaveButton>
        {area && (
          <button className="link" type="button" onClick={() => onRemove(area.id)}>
            Quitar esta área
          </button>
        )}
      </form>
    </Sheet>
  );
}

export function removeAreaExplanation(data: PlanData, area: Area) {
  const used = data.actions.some((a) => a.areaId === area.id);
  if (!used) return 'No tiene acciones, así que se borrará.';
  const count = actionsIn(data, area).length;
  if (count === 0) return 'Tuvo acciones, así que se archiva y su lugar queda libre. Podrás recuperarla desde Archivadas.';
  const what = count === 1 ? 'la acción' : 'las acciones';
  return `Se archiva junto con ${plural(count, 'acción', 'acciones')} y su lugar queda libre. Podrás recuperar el área y ${what} desde Archivadas.`;
}

export function RemoveAreaSheet({ data, areaId, onClose }: Props & { areaId: string }) {
  const [area] = useState(() => data.areas.find((a) => a.id === areaId && !a.archived));
  const { busy, error, save } = useSave();
  if (!area) return null;

  return (
    <Sheet title="Quitar área" onClose={onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void save((api) => api.removeArea(area.id), onClose);
        }}
      >
        <p className="name">{area.name}</p>
        <p>{removeAreaExplanation(data, area)}</p>
        <ErrorText>{error}</ErrorText>
        <SaveButton busy={busy}>Quitar área</SaveButton>
        <button className="button secondary large" type="button" onClick={onClose}>
          No quitar
        </button>
      </form>
    </Sheet>
  );
}

export function RestoreAreaSheet({ data, areaId, onClose }: Props & { areaId: string }) {
  // As it was when the sheet opened: saving changes it.
  const [opened] = useState(() => {
    const area = data.areas.find((a) => a.id === areaId && a.archived);
    return area && { area, actions: archivedWith(data, area) };
  });
  const [chosen, setChosen] = useState(opened?.area.position ?? 1);
  const [picked, setPicked] = useState(opened?.area.mandalaId ?? '');
  const { busy, error, save } = useSave();
  if (!opened) return null;

  const mandalas = activeMandalas(data);
  const target = mandalas.find((m) => m.id === picked)?.id ?? mandalas[0]?.id ?? '';
  const free = freeAreaPositions(data, target);
  const place = free.find((p) => p === chosen) ?? free[0];

  return (
    <Sheet title="Recuperar área" onClose={onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (place) void save((api) => api.restoreArea(areaId, target, place), onClose);
        }}
      >
        <p className="name">{opened.area.name}</p>
        {opened.actions.length > 0 ? (
          <>
            <p>{opened.actions.length === 1 ? 'Vuelve con esta acción:' : 'Vuelve con estas acciones:'}</p>
            <ul>
              {opened.actions.map((action) => (
                <li className="name" key={action.id}>
                  {action.title}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p>Vuelve sin acciones.</p>
        )}
        <MandalaField data={data} value={target} onChange={setPicked} />
        {place ? (
          <label className="field">
            <span>Lugar en el mandala</span>
            <select value={place} onChange={(event) => setChosen(Number(event.target.value))}>
              {free.map((position) => (
                <option key={position} value={position}>
                  {SQUARE_NAMES[position]}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p>Ya tienes 8 áreas. Quita una para recuperar esta.</p>
        )}
        <ErrorText>{error}</ErrorText>
        {place ? <SaveButton busy={busy}>Recuperar</SaveButton> : null}
      </form>
    </Sheet>
  );
}
