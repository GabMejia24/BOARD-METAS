import { useState } from 'react';
import { ErrorText } from '@/plan/fields';
import {
  actionsArchivedWith,
  activeMandalas,
  archivedWith,
  areasArchivedWith,
  hasHistory,
  MAX_MANDALAS,
  plural,
} from '@/plan/logic';
import type { Action, PlanData } from '@/plan/types';
import { useSave } from '@/plan/useSave';
import { Icon } from '@/ui/icons';
import { iconName } from '@/ui/iconName';
import { Sheet } from '@/ui/Sheet';

type Props = {
  data: PlanData;
  areaId?: string;
  onClose: () => void;
  onRestore: (actionId: string) => void;
  onRestoreArea: (areaId: string) => void;
};

export function ArchivedSheet({ data, areaId, onClose, onRestore, onRestoreArea }: Props) {
  const [confirming, setConfirming] = useState('');
  const { busy, error, save } = useSave();
  const editable = data.plan?.status !== 'closed';
  // Opened from one area, only its actions are of interest.
  const mandalas = areaId ? [] : data.mandalas.filter((m) => m.archived);
  // What went away with a mandala comes back with it, so it is not listed apart.
  const together = new Set(mandalas.flatMap((m) => [...areasArchivedWith(data, m), ...actionsArchivedWith(data, m)]).map((x) => x.id));
  const actions = data.actions.filter((a) => a.archived && !together.has(a.id) && (!areaId || a.areaId === areaId));
  const areas = areaId ? [] : data.areas.filter((a) => a.archived && !together.has(a.id));
  const full = activeMandalas(data).length >= MAX_MANDALAS;
  const several = data.mandalas.length > 1;
  const mandalaName = (id: string | undefined) => data.mandalas.find((m) => m.id === id)?.name;

  const remove = (action: Action) => {
    if (confirming !== action.id) return setConfirming(action.id);
    void save(
      (api) => api.deleteAction(action.id),
      () => setConfirming(''),
    );
  };

  return (
    <Sheet title="Archivadas" onClose={onClose}>
      <div className="stack">
        {mandalas.length > 0 && (
          <>
            <h3>Mandalas</h3>
            {editable && full && <p className="muted">Ya tienes 4 mandalas. Archiva uno para recuperar otro.</p>}
            <ul className="rows">
              {mandalas.map((mandala) => (
                <li key={mandala.id}>
                  <Icon name={iconName(mandala.icon)} />
                  <span className="what">
                    <span className="name">{mandala.name}</span>
                    <small>
                      Vuelve con {plural(areasArchivedWith(data, mandala).length, 'área', 'áreas')} y{' '}
                      {plural(actionsArchivedWith(data, mandala).length, 'acción', 'acciones')}
                    </small>
                  </span>
                  {editable && !full && (
                    <span className="row-buttons">
                      <button
                        className="link"
                        type="button"
                        disabled={busy}
                        aria-label={`Recuperar el mandala ${mandala.name}`}
                        onClick={() => void save((api) => api.restoreMandala(mandala.id))}
                      >
                        Recuperar
                      </button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
        {areas.length > 0 && (
          <>
            <h3>Áreas</h3>
            <ul className="rows">
              {areas.map((area) => (
                <li key={area.id}>
                  <Icon name={iconName(area.icon)} />
                  <span className="what">
                    <span className="name">{area.name}</span>
                    <small>
                      {several && `${mandalaName(area.mandalaId)} · `}Vuelve con{' '}
                      {plural(archivedWith(data, area).length, 'acción', 'acciones')}
                    </small>
                  </span>
                  {editable && (
                    <span className="row-buttons">
                      <button
                        className="link"
                        type="button"
                        aria-label={`Recuperar el área ${area.name}`}
                        onClick={() => onRestoreArea(area.id)}
                      >
                        Recuperar
                      </button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
        {mandalas.length + areas.length > 0 && <h3>Acciones</h3>}
        {actions.length === 0 && <p className="muted">No tienes acciones archivadas.</p>}
        <ul className="rows">
          {actions.map((action) => (
            <li key={action.id}>
              <Icon name={iconName(action.icon)} />
              <span className="what">
                <span className="name">{action.title}</span>
                <small>{data.areas.find((a) => a.id === action.areaId)?.name}</small>
              </span>
              {editable && (
                <span className="row-buttons">
                  <button
                    className="link"
                    type="button"
                    aria-label={`Recuperar ${action.title}`}
                    onClick={() => onRestore(action.id)}
                  >
                    Recuperar
                  </button>
                  {!hasHistory(data, action) && (
                    <button
                      className="link"
                      type="button"
                      disabled={busy}
                      aria-label={confirming === action.id ? `Sí, borrar ${action.title}` : `Borrar ${action.title}`}
                      onClick={() => remove(action)}
                    >
                      {confirming === action.id ? 'Sí, borrar del todo' : 'Borrar'}
                    </button>
                  )}
                </span>
              )}
            </li>
          ))}
        </ul>
        <ErrorText>{error}</ErrorText>
      </div>
    </Sheet>
  );
}
