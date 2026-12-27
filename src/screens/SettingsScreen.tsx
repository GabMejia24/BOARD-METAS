import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useAuth } from '@/auth/AuthProvider';
import { createMarkQueue } from '@/offline/queue';
import { BackupCard } from '@/plan/BackupCard';
import { plural } from '@/plan/logic';
import { usePlan } from '@/plan/PlanProvider';
import { forgetDevice } from '@/push/device';
import { ReminderSettings } from '@/push/ReminderSettings';
import { Screen } from '@/screens/Screen';
import { Sheet } from '@/ui/Sheet';

/** How long signing out waits for the marks to be sent before asking. */
const SEND_WAIT_MS = 5000;

export function SettingsScreen() {
  const { signOut, userId } = useAuth();
  const { read, sendMarks } = usePlan();
  const navigate = useNavigate();
  const [leaving, setLeaving] = useState(false);
  /** How many marks would be lost, while that is being asked. */
  const [losing, setLosing] = useState<{ pending: number; refused: number } | null>(null);

  async function leave(anyway = false) {
    setLeaving(true);
    if (!anyway) {
      await Promise.race([sendMarks(), new Promise((resolve) => window.setTimeout(resolve, SEND_WAIT_MS))]);
      // Read from the device, where another tab may have added some.
      const queue = createMarkQueue(userId!);
      const pending = queue.pending().length;
      const refused = queue.rejected().length;
      if (pending + refused > 0) {
        setLosing({ pending, refused });
        setLeaving(false);
        return;
      }
    }
    setLosing(null);
    // While the session is still open: it is needed to remove this device. It never fails.
    if (navigator.onLine) await read((api) => forgetDevice(api, userId!));
    // So the next sign in starts at Hoy.
    await navigate('/', { replace: true });
    signOut();
  }

  return (
    <Screen title="Ajustes">
      <ReminderSettings />
      <BackupCard />
      <div className="card">
        <button className="button secondary large" type="button" disabled={leaving} onClick={() => void leave()}>
          Salir de la sesión
        </button>
      </div>
      {losing && (
        <Sheet title="¿Salir de todas formas?" onClose={() => setLosing(null)}>
          <div className="stack">
            {losing.pending > 0 && (
              <p>
                {plural(losing.pending, 'marca no se pudo enviar', 'marcas no se pudieron enviar')}. Si sales ahora,{' '}
                {losing.pending === 1 ? 'se perderá' : 'se perderán'}.
              </p>
            )}
            {losing.refused > 0 && (
              <p>
                También se borrará el aviso de{' '}
                {plural(losing.refused, 'marca que no se guardó', 'marcas que no se guardaron')}.
              </p>
            )}
            <button className="button large" type="button" onClick={() => void leave(true)}>
              Salir y perderlas
            </button>
            <button className="button secondary large" type="button" onClick={() => setLosing(null)}>
              Quedarme
            </button>
          </div>
        </Sheet>
      )}
    </Screen>
  );
}
