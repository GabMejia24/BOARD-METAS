import { useState } from 'react';
import { ClashNotice } from '@/plan/ClashNotice';
import { clashesWith } from '@/plan/conflicts';
import { AREA_EXAMPLES } from '@/plan/examples';
import { ErrorText } from '@/plan/fields';
import { freeSquares } from '@/plan/logic';
import { createExample, exampleDraft, examplesOf } from '@/plan/suggestions';
import type { PlanData } from '@/plan/types';
import { useSave } from '@/plan/useSave';
import { Sheet } from '@/ui/Sheet';

type Props = { data: PlanData; areaId: string; kind: 'habit' | 'objective'; title: string; onClose: () => void };

/** A suggestion of the guide that clashes with something: the same warning, before it is added. */
export function SuggestionSheet({ data, areaId, kind, title, onClose }: Props) {
  // As it was when the sheet opened: once saved, the new action would clash with itself.
  const [opened] = useState(() => {
    const example = AREA_EXAMPLES.flatMap(examplesOf).find((e) => e.kind === kind && e.title === title);
    return example && { example, clashes: clashesWith(data, exampleDraft(example)) };
  });
  const { busy, error, save } = useSave();
  const area = data.areas.find((a) => a.id === areaId && !a.archived);
  if (!opened || !area) return null;

  return (
    <Sheet title={kind === 'habit' ? 'Nuevo hábito' : 'Nuevo objetivo'} onClose={onClose}>
      <div className="stack">
        <ClashNotice
          data={data}
          guard={{
            pending: { id: 'new', title, clashes: opened.clashes },
            back: onClose,
            confirm: () => {
              const square = freeSquares(data, area)[0];
              if (square) void save((api) => createExample(api, areaId, square, opened.example), onClose);
            },
          }}
          busy={busy}
          onUseExisting={onClose}
        />
        <ErrorText>{error}</ErrorText>
      </div>
    </Sheet>
  );
}
