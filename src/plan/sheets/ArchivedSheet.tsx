import { useState } from 'react';
import { ErrorText } from '@/plan/fields';
import { archivedWith, hasHistory, plural } from '@/plan/logic';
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
  const actions = data.actions.filter((a) => a.archived && (!areaId || a.areaId === areaId));
  // Opened from one area, only its actions are of interest.
  const areas = areaId ? [] : data.areas.filter((a) => a.archived);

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
        {areas.length > 0 && (
          <>
            <h3>Áreas</h3>
            <ul className="rows">
              {areas.map((area) => (
                <li key={area.id}>
                  <Icon name={iconName(area.icon)} />
                  <span className="what">
                    <span className="name">{area.name}</span>
                    <small>Vuelve con {plural(archivedWith(data, area).length, 'acción', 'acciones')}</small>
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
            <h3>Acciones</h3>
          </>
        )}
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
