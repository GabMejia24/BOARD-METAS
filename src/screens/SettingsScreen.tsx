import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useAuth } from '@/auth/AuthProvider';
import { usePlan } from '@/plan/PlanProvider';
import { forgetDevice } from '@/push/device';
import { ReminderSettings } from '@/push/ReminderSettings';
import { Screen } from '@/screens/Screen';

export function SettingsScreen() {
  const { signOut, userId } = useAuth();
  const { read } = usePlan();
  const navigate = useNavigate();
  const [leaving, setLeaving] = useState(false);

  async function leave() {
    setLeaving(true);
    // While the session is still open: it is needed to remove this device. It never fails.
    await read((api) => forgetDevice(api, userId!));
    // So the next sign in starts at Hoy.
    await navigate('/', { replace: true });
    signOut();
  }

  return (
    <Screen title="Ajustes">
      <ReminderSettings />
      <div className="card">
        <button className="button secondary large" type="button" disabled={leaving} onClick={() => void leave()}>
          Salir de la sesión
        </button>
      </div>
    </Screen>
  );
}
