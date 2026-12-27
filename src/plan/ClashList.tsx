import { actionName } from '@/plan/ClashNotice';
import type { Clash } from '@/plan/conflicts';
import { ErrorText } from '@/plan/fields';
import { usePlan } from '@/plan/PlanProvider';
import type { PlanData } from '@/plan/types';
import { useSave } from '@/plan/useSave';

type Props = {
  data: PlanData;
  clashes: Clash[];
  /** Seen from this action, only the other side of each pair is named. */
  from?: string;
};

export function ClashList({ data, clashes, from }: Props) {
  const { announce } = usePlan();
  const { busy, error, save } = useSave();
  const editable = data.plan?.status !== 'closed';

  return (
    <>
      <ul className="clashes">
        {clashes.map((clash) => {
          if (clash.type === 'overload') {
            return (
              <li key={clash.reason}>
                <p>{clash.reason}</p>
              </li>
            );
          }
          const names = clash.ids.filter((id) => id !== from).map((id) => actionName(data, id));
          return (
            <li key={clash.ids.join(' ')}>
              <p className="name">
                <b>{names.join(' y ')}</b>
              </p>
              <p className="muted">{clash.reason}</p>
              {editable && (
                <button
                  className="link"
                  type="button"
                  disabled={busy}
                  aria-label={`No chocan: ${names.join(' y ')}`}
                  onClick={() =>
                    void save(
                      (api) => api.setActionLink(clash.ids[0], clash.ids[1], 'ok'),
                      () => announce('Ya no se avisará de este choque.'),
                    )
                  }
                >
                  No chocan
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <ErrorText>{error}</ErrorText>
    </>
  );
}
