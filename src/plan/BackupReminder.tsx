import { useCallback, useEffect, useState } from 'react';
import { accountKeys, deviceStore } from '@/offline/deviceStore';
import { daysBetween, todayIn } from '@/plan/dates';
import { ErrorText } from '@/plan/fields';
import { usePlan } from '@/plan/PlanProvider';
import type { PlanData } from '@/plan/types';
import { useBackup } from '@/plan/useBackup';
import { useOnline } from '@/ui/useOnline';

const AFTER_DAYS = 30;
const SNOOZE_DAYS = 7;

/** A quiet notice in Hoy when more than a month has gone by without a copy. */
export function BackupReminder({ data, userId }: { data: PlanData; userId: string }) {
  const { read } = usePlan();
  const online = useOnline();
  const { plan, progress } = data;
  const zone = plan?.timezone ?? 'UTC';
  const today = progress?.today ?? '';
  const startsOn = plan?.startsOn ?? '';
  const started = plan?.status === 'active' && startsOn !== '' && today >= startsOn;
  // Undefined until the server has answered: nothing is claimed before.
  const [last, setLast] = useState<string | null | undefined>(undefined);
  const [hidden, setHidden] = useState(() => {
    const until = deviceStore.get(accountKeys.snooze(userId));
    return until !== null && Date.now() < Number(until);
  });
  const dismiss = useCallback(() => setHidden(true), []);
  const { busy, error, download } = useBackup(dismiss);

  useEffect(() => {
    if (!started || !online || hidden) return;
    read((api) => api.lastBackup()).then(setLast, () => {});
  }, [read, started, online, hidden]);

  if (hidden || !started || !online || last === undefined) return null;
  const since = last ? todayIn(zone, new Date(last)) : startsOn;
  if (daysBetween(since, today) <= AFTER_DAYS) return null;

  function snooze() {
    deviceStore.set(accountKeys.snooze(userId), String(Date.now() + SNOOZE_DAYS * 86_400_000));
    setHidden(true);
  }

  return (
    <div className="card backup-reminder">
      <p>{last ? 'Hace más de un mes de tu última copia de seguridad.' : 'Todavía no tienes una copia de seguridad.'}</p>
      <ErrorText>{error}</ErrorText>
      <div className="backup-buttons">
        <button className="link" type="button" disabled={busy} onClick={() => void download()}>
          {busy ? 'Descargando' : 'Descargar'}
        </button>
        <button className="link" type="button" onClick={snooze}>
          Ahora no
        </button>
      </div>
    </div>
  );
}
