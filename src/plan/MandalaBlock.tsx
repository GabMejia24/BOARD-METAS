import { CURRENT_YEAR } from '@/lib/edition';
import { actionAt, areaAt, GRID, inkLevel, SQUARE_NAMES } from '@/plan/logic';
import type { Action, PlanData } from '@/plan/types';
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
  /** 0 is the centre; 1 to 8 are the areas. */
  block: number;
  /** Icons only, without controls: the phone overview. */
  mini?: boolean;
  selected?: Selection;
  handlers?: TileHandlers;
};

export function MandalaBlock({ data, block, mini = false, selected, handlers }: Props) {
  const editable = data.plan?.status !== 'closed';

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
      return (
        <button
          className="tile goal"
          type="button"
          aria-label={`Meta de ${CURRENT_YEAR}: ${data.plan?.centralGoal || 'sin escribir'}`}
          aria-pressed={selected?.type === 'goal'}
          onClick={handlers?.onGoal}
        >
          <span className="piece">
            <span className="label">{data.plan?.centralGoal || 'Tu meta'}</span>
          </span>
        </button>
      );
    }

    // An area: around the centre, or in the middle of its own block.
    if (block === 0 || square === 0) {
      const position = block === 0 ? square : block;
      const area = areaAt(data, position);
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
      const content = (
        <span className="piece">
          <Icon name={iconName(area.icon)} />
          {!mini && <span className="label">{area.name}</span>}
        </span>
      );
      if (mini) return <span className="tile area">{content}</span>;
      return (
        <button
          className="tile area"
          type="button"
          aria-label={`Área ${area.name}`}
          aria-pressed={selected?.type === 'area' && selected.position === position}
          onClick={() => handlers?.onArea(position)}
        >
          {content}
        </button>
      );
    }

    // Around an area that does not exist there is nothing to add yet.
    const area = areaAt(data, block);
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

    const level = inkLevel(action, data.steps);
    const content = (
      <>
        {level > 0 && !action.completedOn && (
          <span className="ink" style={{ height: `${Math.round(level * 100)}%` }} />
        )}
        <span className="piece">
          {action.completedOn ? <Seal icon={iconName(action.icon)} stamped /> : <Icon name={iconName(action.icon)} />}
          {!mini && <span className="label">{action.title}</span>}
        </span>
      </>
    );
    if (mini) return <span className="tile">{content}</span>;
    return (
      <button
        className="tile"
        type="button"
        aria-label={action.completedOn ? `${action.title}, cumplido` : action.title}
        aria-pressed={selected?.type === 'action' && selected.id === action.id}
        onClick={() => handlers?.onAction(action)}
      >
        {content}
      </button>
    );
  }

  return (
    <div className="block">
      {GRID.map((square) => (
        <div className="cell" key={square}>
          {cell(square)}
        </div>
      ))}
    </div>
  );
}
