import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router';
import { APP_NAME, CURRENT_YEAR } from '@/lib/edition';
import { Detail } from '@/plan/Detail';
import { GuideInvite } from '@/plan/GuideInvite';
import { areaAt, GRID } from '@/plan/logic';
import { MandalaBlock, type Selection, type TileHandlers } from '@/plan/MandalaBlock';
import { PlanGate } from '@/plan/PlanGate';
import { SheetHost } from '@/plan/SheetHost';
import type { PlanData } from '@/plan/types';
import { useSheet } from '@/plan/useSheet';
import { Screen } from '@/screens/Screen';
import { useWide } from '@/ui/useWide';

export function MandalaScreen() {
  const { bloque } = useParams();
  if (bloque !== undefined && !/^[0-8]$/.test(bloque)) return <Navigate to="/mandala" replace />;
  const block = bloque === undefined ? null : Number(bloque);

  return (
    <Screen title="Mandala" heading={APP_NAME}>
      <PlanGate>{(data) => <Mandala data={data} block={block} />}</PlanGate>
    </Screen>
  );
}

const blockName = (data: PlanData, block: number) => {
  if (block === 0) return 'Ver la meta y las áreas';
  const area = areaAt(data, block);
  return area ? `Ampliar ${area.name}` : 'Ampliar un lugar libre';
};

/** Where a block sits in the grid of nine, as the point the zoom grows from. */
function zoomOrigin(block: number) {
  const index = (GRID as readonly number[]).indexOf(block);
  return { '--origin': `${(index % 3) * 50}% ${Math.floor(index / 3) * 50}%` } as CSSProperties;
}

const defaultSelection = (block: number): Selection =>
  block === 0 ? { type: 'goal' } : { type: 'area', position: block };

function Mandala({ data, block }: { data: PlanData; block: number | null }) {
  const wide = useWide();
  const sheets = useSheet();
  const navigate = useNavigate();
  const location = useLocation();
  // The selection belongs to the block it was made in.
  // Another screen can ask to open on one action.
  const [picked, setPicked] = useState<{ block: number | null; selection: Selection } | null>(() => {
    const id = (location.state as { select?: string } | null)?.select;
    return id ? { block, selection: { type: 'action', id } } : null;
  });
  const selection = picked?.block === block ? picked.selection : defaultSelection(block ?? 0);
  const select = (next: Selection) => setPicked({ block, selection: next });
  const aside = useRef<HTMLElement>(null);
  // The block just left, so the whole mandala shrinks back from it.
  const [seen, setSeen] = useState<{ block: number | null; left: number | null }>({ block, left: null });
  if (seen.block !== block) setSeen({ block, left: seen.block });

  useEffect(() => {
    // Between 900 and 1150 px the detail sits under the mandala, out of sight.
    if (!picked || !aside.current || window.matchMedia?.('(min-width: 1150px)').matches) return;
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    aside.current.scrollIntoView?.({ behavior: still ? 'auto' : 'smooth', block: 'nearest' });
  }, [picked]);

  if (!data.plan) return <GuideInvite data={data} />;

  const handlers: TileHandlers = {
    onGoal: () => select({ type: 'goal' }),
    onArea: (position) => {
      // On a phone an area around the centre opens its own block.
      // Replacing the centre keeps Back going to the whole mandala.
      if (!wide && block === 0) void navigate(`/mandala/${position}`, { replace: true, state: location.state });
      else select({ type: 'area', position });
    },
    onAction: (action) => select({ type: 'action', id: action.id }),
    onNewArea: (position) => sheets.show({ type: 'area', position }),
    onNewAction: (areaId, position) => sheets.show({ type: 'newAction', areaId, position }),
  };

  function back() {
    // Returning through history keeps the phone's Back button from reopening the block.
    if ((location.state as { zoomed?: boolean } | null)?.zoomed) void navigate(-1);
    else void navigate('/mandala', { replace: true });
  }

  const archivedButton = [...data.areas, ...data.actions].some((item) => item.archived) && (
    <button className="link" type="button" onClick={() => sheets.show({ type: 'archived' })}>
      Archivadas
    </button>
  );

  return (
    <div className="mandala">
      {data.plan.status === 'preparation' && <GuideInvite data={data} />}
      {data.plan.status === 'closed' && <p className="note">{CURRENT_YEAR} está cerrado. Solo puedes consultarlo.</p>}
      {wide ? (
        <div className="mandala-wide">
          <div className="whole">
            {GRID.map((b) => (
              <MandalaBlock key={b} data={data} block={b} selected={selection} handlers={handlers} />
            ))}
          </div>
          <aside ref={aside}>
            <Detail data={data} selection={selection} show={sheets.show} />
            {archivedButton}
          </aside>
        </div>
      ) : block === null ? (
        <>
          <p className="goal-line">{data.plan.centralGoal}</p>
          <div
            className={seen.left === null ? 'whole mini' : 'whole mini zoom-out'}
            style={seen.left === null ? undefined : zoomOrigin(seen.left)}
          >
            {GRID.map((b) => (
              <Link
                key={b}
                className="block-link"
                to={`/mandala/${b}`}
                state={{ zoomed: true }}
                aria-label={blockName(data, b)}
              >
                <MandalaBlock data={data} block={b} mini />
              </Link>
            ))}
          </div>
          <p className="note">Toca un bloque para verlo de cerca.</p>
          {archivedButton}
        </>
      ) : (
        <div className="zoomed">
          <button className="link" type="button" onClick={back}>
            Volver al mandala
          </button>
          <div key={block} className="zoom-in" style={zoomOrigin(block)}>
            <MandalaBlock data={data} block={block} selected={selection} handlers={handlers} />
          </div>
          <Detail data={data} selection={selection} show={sheets.show} />
        </div>
      )}
      <SheetHost data={data} {...sheets} />
    </div>
  );
}
