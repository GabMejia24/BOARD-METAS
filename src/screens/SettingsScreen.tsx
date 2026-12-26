import { useNavigate } from 'react-router';
import { useAuth } from '@/auth/AuthProvider';
import { Screen } from '@/screens/Screen';

export function SettingsScreen() {
  const { signOut } = useAuth();
  const navigate = useNavigate();

  async function leave() {
    // So the next sign in starts at Hoy.
    await navigate('/', { replace: true });
    signOut();
  }

  return (
    <Screen title="Ajustes">
      <div className="card">
        <p className="muted">Aquí estarán los ajustes de tu cuenta.</p>
        <button className="button secondary large" type="button" onClick={() => void leave()}>
          Salir de la sesión
        </button>
      </div>
    </Screen>
  );
}
