import type { CSSProperties } from 'react';
import { CURRENT_YEAR } from '@/lib/edition';
import { actionAt, areaAt, barRatio, GRID, inkLevel, percent, SQUARE_NAMES } from '@/plan/logic';
import { useLightOnce } from '@/plan/useLightOnce';
import type { Action, Mandala, PlanData } from '@/plan/types';
import { Icon } from '@/ui/icons';
import { iconName } from '@/ui/iconName';
import { Seal } from '@/ui/Seal';

export type Selection = { type: 'goal' } | { type: 'area'; position: number } | { type: 'action'; id: string };

export type TileHandlers = {
  onGoal: () => void;
  onArea: (position: number) => void;
  onAction: (action: Action) => void;
  onNewArea: (position: number) => void;
  onNewAction: (areaId: string, position: number) => void;
};

type Props = {
  data: PlanData;
  mandala: Mandala;
  /** 0 is the centre; 1 to 8 are the areas. */
  block: number;
  /** Icons only, without controls: the phone overview. */
  mini?: boolean;
  selected?: Selection;
  handlers?: TileHandlers;
};

/** A thin bar at the foot of a tile, clear of its text. */
function Meter({ ratio }: { ratio: number | null | undefined }) {
  // Always there, so it can grow from nothing; hidden while there is nothing to show.
  return (
    <span className={ratio ? 'meter' : 'meter none'} aria-hidden="true">
      <span style={{ transform: `scaleX(${barRatio(ratio ?? 0)})` }} />
    </span>
  );
}

export function MandalaBlock({ data, mandala, block, mini = false, selected, handlers }: Props) {
  const editable = data.plan?.status !== 'closed';
  const around = block === 0 ? undefined : areaAt(data, mandala.id, block);
  const completed = data.progress?.areas.some((a) => a.areaId === around?.id && a.complete) ?? false;
  const lighting = useLightOnce(completed && !mini ? around!.id : null);

  function cell(square: number) {
    // Centre of the whole mandala.
    if (block === 0 && square === 0) {
      if (mini) {
        return (
          <span className="tile goal">
            <span className="piece">
              <Icon name="estrella" />
            </span>
          </span>
        );
      }
      const reached = data.progress?.mandalas.find((m) => m.mandalaId === mandala.id)?.progress;
      return (
        <button
          className="tile goal"
          type="button"
          aria-label={`Meta de ${CURRENT_YEAR}: ${mandala.goal || 'sin escribir'}${reached ? `, avance ${percent(reached)}` : ''}`}
          aria-pressed={selected?.type === 'goal'}
          onClick={handlers?.onGoal}
        >
          <span className="piece">
            <span className="label">{mandala.goal || 'Tu meta'}</span>
          </span>
          <Meter ratio={reached} />
        </button>
      );
    }

    // An area: around the centre, or in the middle of its own block.
    if (block === 0 || square === 0) {
      const position = block === 0 ? square : block;
      const area = areaAt(data, mandala.id, position);
      if (!area) {
        if (mini || !editable) return <span className="tile empty">{editable ? '+' : ''}</span>;
        return (
          <button
            className="tile empty"
            type="button"
            aria-label={`Añadir área: ${SQUARE_NAMES[position]!.toLowerCase()}`}
            onClick={() => handlers?.onNewArea(position)}
          >
            +
          </button>
        );
      }
      const reached = data.progress?.areas.find((a) => a.areaId === area.id);
      const tile = reached?.complete ? 'tile area complete' : 'tile area';
      const content = (
        <>
          <span className="piece">
            <Icon name={iconName(area.icon)} />
            {!mini && <span className="label">{area.name}</span>}
          </span>
          <Meter ratio={reached?.progress} />
        </>
      );
      if (mini) return <span className={tile}>{content}</span>;
      const words = reached?.complete ? ', completa' : reached?.progress ? `, avance ${percent(reached.progress)}` : '';
      return (
        <button
          className={tile}
          type="button"
          aria-label={`Área ${area.name}${words}`}
          aria-pressed={selected?.type === 'area' && selected.position === position}
          onClick={() => handlers?.onArea(position)}
        >
          {content}
        </button>
      );
    }

    // Around an area that does not exist there is nothing to add yet.
    const area = areaAt(data, mandala.id, block);
    const action = area && actionAt(data, area, square);
    if (!action) {
      if (!area || !editable) return <span className="tile empty" />;
      if (mini) return <span className="tile empty">+</span>;
      return (
        <button
          className="tile empty"
          type="button"
          aria-label={`Añadir en ${area.name}: ${SQUARE_NAMES[square]!.toLowerCase()}`}
          onClick={() => handlers?.onNewAction(area.id, square)}
        >
          +
        </button>
      );
    }

    const { level, sealed } = inkLevel(data, action);
    const won = sealed ? (action.kind === 'habit' ? 'sello ganado' : 'cumplido') : '';
    const content = (
      <>
        {!sealed && <span className="ink" style={{ transform: `scaleY(${barRatio(level)})` }} />}
        <span className="piece">
          {sealed ? <Seal icon={iconName(action.icon)} stamped /> : <Icon name={iconName(action.icon)} />}
          {!mini && <span className="label">{action.title}</span>}
        </span>
      </>
    );
    if (mini) return <span className="tile">{content}</span>;
    return (
      <button
        className="tile"
        type="button"
        aria-label={[action.title, won || (level > 0 && percent(level))].filter(Boolean).join(', ')}
        aria-pressed={selected?.type === 'action' && selected.id === action.id}
        onClick={() => handlers?.onAction(action)}
      >
        {content}
      </button>
    );
  }

  return (
    <div className={lighting ? 'block lighting' : 'block'}>
      {GRID.map((square) => (
        // Its turn in a spiral that ends in the centre.
        <div className="cell" key={square} style={lighting ? ({ '--turn': square || 9 } as CSSProperties) : undefined}>
          {cell(square)}
        </div>
      ))}
    </div>
  );
}
