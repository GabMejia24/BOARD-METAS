import { useCallback, useEffect, useState } from 'react';
import { COPY_SENT } from '@/plan/backup';
import { deviceTimeZone, formatFull, todayIn } from '@/plan/dates';
import { ErrorText } from '@/plan/fields';
import { usePlan } from '@/plan/PlanProvider';
import { useBackup } from '@/plan/useBackup';
import { useOnline } from '@/ui/useOnline';

/** "Copia de seguridad" in Ajustes. */
export function BackupCard() {
  const { read } = usePlan();
  const online = useOnline();
  /** Undefined while unknown: not the same as never having made one. */
  const [last, setLast] = useState<string | null | undefined>(undefined);
  const load = useCallback(() => {
    read((api) => api.lastBackup()).then(setLast, () => {});
  }, [read]);
  useEffect(load, [load, online]);
  const [sent, setSent] = useState(false);
  const downloaded = useCallback(() => {
    setSent(true);
    load();
  }, [load]);
  const { busy, error, download } = useBackup(downloaded);

  return (
    <section className="card" aria-labelledby="backup-title">
      <h2 id="backup-title">Copia de seguridad</h2>
      {last !== undefined && (
        <p>{last ? `Última copia: ${formatFull(todayIn(deviceTimeZone(), new Date(last)))}.` : 'Todavía no has hecho ninguna.'}</p>
      )}
      <p className="muted">Contiene tus metas. Guárdala en un lugar tuyo.</p>
      {!online && <p className="muted">Sin conexión. Para descargar la copia necesitas conexión.</p>}
      <ErrorText>{error}</ErrorText>
      <button className="button secondary large" type="button" disabled={busy || !online} onClick={() => void download()}>
        {busy ? 'Descargando' : 'Descargar copia'}
      </button>
      {sent && !error && !busy && <p role="status">{COPY_SENT}</p>}
    </section>
  );
}
