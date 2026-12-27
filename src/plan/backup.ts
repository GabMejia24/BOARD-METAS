import type { PlanApi } from '@/plan/api';
import { todayIn, deviceTimeZone } from '@/plan/dates';

/** The browser never says whether the file was actually saved. */
export const COPY_SENT = 'Copia enviada a descargar. Comprueba que está en tus descargas.';

export const COPY_FAILED = 'No se pudo descargar la copia. Revisa tu conexión y vuelve a intentarlo.';

/** Saves the whole account to a file on this device and notes when. Throws if there is no file. */
export async function downloadBackup(api: Pick<PlanApi, 'exportBackup' | 'noteBackup'>) {
  const backup = await api.exportBackup();
  const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `mi-plan-${todayIn(deviceTimeZone())}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  // Some browsers read the address after the click returns.
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  // The file is already there: failing to note it only brings the reminder back.
  await api.noteBackup().catch(() => {});
}
