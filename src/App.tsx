import { useCallback, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import type { AuthLink } from '@/auth/authLink';
import { AuthProvider, type Client, useAuth } from '@/auth/AuthProvider';
import { NewPasswordScreen } from '@/auth/NewPasswordScreen';
import { createSafeStorage, createSessionGuard, type SessionGuard } from '@/auth/sessionGuard';
import { SignInScreen } from '@/auth/SignInScreen';
import { authStorageKey } from '@/auth/storageKey';
import type { Config } from '@/lib/config';
import type { DataClient } from '@/plan/api';
import { PlanProvider } from '@/plan/PlanProvider';
import { ReminderLinks } from '@/push/ReminderLinks';
import { GuideScreen } from '@/screens/GuideScreen';
import { MandalaScreen } from '@/screens/MandalaScreen';
import { ReviewScreen } from '@/screens/ReviewScreen';
import { RewardsScreen } from '@/screens/RewardsScreen';
import { SettingsScreen } from '@/screens/SettingsScreen';
import { SetupScreen } from '@/screens/SetupScreen';
import { TodayScreen } from '@/screens/TodayScreen';
import { VisionScreen } from '@/screens/VisionScreen';
import { YearsScreen } from '@/screens/YearsScreen';
import { Shell } from '@/shell/Shell';

export type AppProps = {
  config: Config;
  client?: Client & DataClient;
  link?: AuthLink;
  allowSignup?: boolean;
  sessions?: SessionGuard;
};

export function App({ config, client, ...props }: AppProps) {
  if (!config.ok) return <SetupScreen missing={config.missing} />;
  if (!client) throw new Error('A configured app needs a client');

  return <ConnectedApp url={config.url} client={client} {...props} />;
}

type ConnectedProps = Omit<AppProps, 'config' | 'client'> & { url: string; client: Client & DataClient };

function ConnectedApp({ url, client, link, sessions, allowSignup = false }: ConnectedProps) {
  const [guard] = useState(() => sessions ?? createSessionGuard(createSafeStorage(), authStorageKey(url)));

  return (
    <AuthProvider client={client} recoveryLink={link?.recovery} failedLink={link?.error} sessions={guard}>
      <BrowserRouter basename={import.meta.env.BASE_URL}>
        <Screens client={client} allowSignup={allowSignup} />
      </BrowserRouter>
    </AuthProvider>
  );
}

function Screens({ client, allowSignup }: { client: Client & DataClient; allowSignup: boolean }) {
  const { status, userId } = useAuth();
  /** Whether requests would go out as this account right now. Without a network they would not. */
  const signedIn = useCallback(async () => {
    try {
      const { data } = await client.auth.getSession();
      return data.session?.user.id === userId;
    } catch {
      return false;
    }
  }, [client, userId]);

  if (status === 'loading') {
    return (
      <main className="loading">
        <p role="status">Cargando</p>
      </main>
    );
  }
  if (status === 'signedOut') return <SignInScreen allowSignup={allowSignup} />;
  if (status === 'recovering') return <NewPasswordScreen key={userId} />;

  // Keyed by account, so nothing of one person's plan reaches the next.
  return (
    <PlanProvider key={userId} client={client} userId={userId!} signedIn={signedIn}>
      <ReminderLinks />
      <Routes>
        <Route element={<Shell />}>
          <Route path="/" element={<TodayScreen />} />
          <Route path="/guia" element={<GuideScreen />} />
          <Route path="/mandala" element={<MandalaScreen />} />
          <Route path="/mandala/:bloque" element={<MandalaScreen />} />
          <Route path="/premios" element={<RewardsScreen />} />
          <Route path="/revision" element={<ReviewScreen />} />
          <Route path="/anos" element={<YearsScreen />} />
          <Route path="/vision" element={<VisionScreen />} />
          <Route path="/ajustes" element={<SettingsScreen />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </PlanProvider>
  );
}
