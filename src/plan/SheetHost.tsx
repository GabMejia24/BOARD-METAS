import { type ReactNode, useRef } from 'react';
import { FrequencySheet, MoveSheet, RemoveSheet, RestoreSheet } from '@/plan/sheets/ActionSheets';
import { ArchivedSheet } from '@/plan/sheets/ArchivedSheet';
import { AreaSheet, RemoveAreaSheet, RestoreAreaSheet } from '@/plan/sheets/AreaSheets';
import { EditActionSheet } from '@/plan/sheets/EditActionSheet';
import { GoalSheet } from '@/plan/sheets/GoalSheet';
import { NewActionSheet } from '@/plan/sheets/NewActionSheet';
import { ClashesSheet, LinkSheet } from '@/plan/sheets/ClashSheets';
import { CloseYearSheet } from '@/plan/sheets/CloseYearSheet';
import { CompleteSheet } from '@/plan/sheets/CompleteSheet';
import { NewMandalaSheet, RemoveMandalaSheet } from '@/plan/sheets/MandalaSheets';
import { PauseSheet } from '@/plan/sheets/PauseSheet';
import { PointsSheet } from '@/plan/sheets/PointsSheet';
import { ArchivedRewardsSheet, RedeemSheet } from '@/plan/sheets/RedeemSheets';
import { RewardSheet } from '@/plan/sheets/RewardSheet';
import { SuggestionSheet } from '@/plan/sheets/SuggestionSheet';
import type { Action, PlanData } from '@/plan/types';
import type { SheetRequest, useSheet } from '@/plan/useSheet';

/** Keeps the last value seen: a sheet must stay up while the thing it just deleted disappears. */
function WithAction({ data, id, children }: { data: PlanData; id: string; children: (action: Action) => ReactNode }) {
  const found = data.actions.find((a) => a.id === id);
  const last = useRef(found);
  if (found) last.current = found;
  return last.current ? children(last.current) : null;
}

type Props = { data: PlanData } & ReturnType<typeof useSheet>;

export function SheetHost({ data, sheet, show, close }: Props) {
  // The closing sheet opens only over an active year, and stays up to close itself once closed.
  // One left in the history, maybe by another account, is not mounted.
  const closing = useRef(false);
  if (sheet?.type !== 'closeYear') closing.current = false;
  else if (data.plan?.status === 'active') closing.current = true;
  // The one of the marks belongs to the frame around the screens.
  if (!sheet || sheet.type === 'sync') return null;
  if (sheet.type === 'closeYear') {
    if (!closing.current || !data.plan) return null;
  }
  // Nothing of a closed year is edited; only the vision, and the archive and points can be read.
  else if (data.plan?.status === 'closed' && !['goal', 'archived', 'points'].includes(sheet.type)) return null;
  return <Content key={JSON.stringify(sheet)} data={data} sheet={sheet} show={show} close={close} />;
}

function Content({ data, sheet, show, close }: Props & { sheet: SheetRequest }) {
  const forAction = (id: string, render: (action: Action) => ReactNode) => (
    <WithAction data={data} id={id}>
      {render}
    </WithAction>
  );

  switch (sheet.type) {
    case 'goal':
      return (
        <GoalSheet
          data={data}
          mandalaId={sheet.mandalaId}
          onClose={close}
          onArchive={() => show({ type: 'removeMandala', mandalaId: sheet.mandalaId })}
        />
      );
    case 'newMandala':
      return <NewMandalaSheet data={data} onClose={close} />;
    case 'removeMandala':
      return <RemoveMandalaSheet data={data} mandalaId={sheet.mandalaId} onClose={close} />;
    case 'clashes':
      return <ClashesSheet data={data} onClose={close} />;
    case 'link':
      return forAction(sheet.actionId, (action) => <LinkSheet data={data} action={action} onClose={close} />);
    case 'area':
      return (
        <AreaSheet
          data={data}
          mandalaId={sheet.mandalaId}
          position={sheet.position}
          onClose={close}
          onRemove={(areaId) => show({ type: 'removeArea', areaId })}
        />
      );
    case 'removeArea':
      return <RemoveAreaSheet data={data} areaId={sheet.areaId} onClose={close} />;
    case 'suggestion':
      return <SuggestionSheet data={data} areaId={sheet.areaId} kind={sheet.kind} title={sheet.title} onClose={close} />;
    case 'newAction':
      return <NewActionSheet data={data} areaId={sheet.areaId} position={sheet.position} onClose={close} />;
    case 'editAction':
      return forAction(sheet.actionId, (action) => <EditActionSheet data={data} action={action} onClose={close} />);
    case 'frequency':
      return forAction(sheet.actionId, (action) => (
        <FrequencySheet data={data} action={action} proposal={sheet.proposal} onClose={close} />
      ));
    case 'move':
      return forAction(sheet.actionId, (action) => <MoveSheet data={data} action={action} onClose={close} />);
    case 'remove':
      return forAction(sheet.actionId, (action) => <RemoveSheet data={data} action={action} onClose={close} />);
    case 'restore':
      return forAction(sheet.actionId, (action) => <RestoreSheet data={data} action={action} onClose={close} />);
    case 'archived':
      return (
        <ArchivedSheet
          data={data}
          areaId={sheet.areaId}
          onClose={close}
          onRestore={(actionId) => show({ type: 'restore', actionId })}
          onRestoreArea={(areaId) => show({ type: 'restoreArea', areaId })}
        />
      );
    case 'restoreArea':
      return <RestoreAreaSheet data={data} areaId={sheet.areaId} onClose={close} />;
    case 'reward':
      return <RewardSheet data={data} rewardId={sheet.rewardId} onClose={close} />;
    case 'redeem':
      return <RedeemSheet data={data} rewardId={sheet.rewardId} onClose={close} />;
    case 'archivedRewards':
      return <ArchivedRewardsSheet data={data} onClose={close} />;
    case 'points':
      return <PointsSheet data={data} onClose={close} />;
    case 'sync':
      return null;
    case 'closeYear':
      return <CloseYearSheet data={data} onClose={close} />;
    case 'complete':
      return forAction(sheet.actionId, (action) => <CompleteSheet data={data} action={action} onClose={close} />);
    case 'pause':
      return forAction(sheet.actionId, (action) => <PauseSheet data={data} action={action} onClose={close} />);
  }
}
