import { useEffect, useRef, useState } from 'react';
import { type Clash, clashesWith, type Rated } from '@/plan/conflicts';
import { activeMandalas, mandalaOf } from '@/plan/logic';
import type { PlanData } from '@/plan/types';

/** Resolves to false when the save failed, so the form and its message come back. */
type Proceed = () => Promise<boolean>;

/** What is about to be saved, and what it would clash with. */
type Warning = { id: string; title: string; clashes: Clash[] };

/** Holds a save back once, to say what it would clash with. It never forbids it. */
export function useClashGuard(data: PlanData) {
  const [pending, setPending] = useState<(Warning & { proceed: Proceed }) | null>(null);

  return {
    pending,
    check(draft: Rated, proceed: Proceed) {
      const clashes = clashesWith(data, draft);
      if (clashes.length > 0) setPending({ id: draft.id, title: draft.title, clashes, proceed });
      else void proceed();
    },
    back: () => setPending(null),
    async confirm() {
      if (pending && !(await pending.proceed())) setPending(null);
    },
  };
}

/** The title of an action, with its mandala when there is more than one. */
export function actionName(data: PlanData, id: string) {
  const action = data.actions.find((a) => a.id === id);
  if (!action) return '';
  const mandala = activeMandalas(data).length > 1 ? mandalaOf(data, action)?.name : undefined;
  return mandala ? `«${action.title}» (${mandala})` : `«${action.title}»`;
}

type Props = {
  data: PlanData;
  guard: { pending: Warning | null; back: () => void; confirm: () => unknown };
  busy: boolean;
  /** For a new or renamed habit that repeats one: leave without saving. */
  onUseExisting?: () => void;
};

export function ClashNotice({ data, guard, busy, onUseExisting }: Props) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const notice = ref.current!;
    const dialog = notice.closest('dialog');
    notice.focus();
    return () => dialog?.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
  }, []);

  const { id, title, clashes } = guard.pending!;
  const repeated = clashes.some((clash) => clash.type === 'repeated');

  return (
    <div className="stack clash-notice" ref={ref} tabIndex={-1} role="group" aria-label="Aviso de choque">
      <h3>Antes de guardar</h3>
      <ul className="clashes">
        {clashes.map((clash, i) => (
          <li key={i}>
            {clash.type !== 'overload' && (
              <p className="name">
                <b>
                  «{title}» choca con {actionName(data, clash.ids.find((other) => other !== id)!)}
                </b>
              </p>
            )}
            <p>{clash.reason}</p>
          </li>
        ))}
      </ul>
      <button className="button large" type="button" disabled={busy} onClick={() => void guard.confirm()}>
        {busy ? 'Guardando' : 'Guardar igual'}
      </button>
      {repeated && onUseExisting && (
        <button className="button secondary large" type="button" disabled={busy} onClick={onUseExisting}>
          Usar el que ya tengo
        </button>
      )}
      <button className="button secondary large" type="button" disabled={busy} onClick={guard.back}>
        Volver
      </button>
    </div>
  );
}
