import { useEffect } from 'react';
import { useNavigate } from 'react-router';
import { useAuth } from '@/auth/AuthProvider';
import { appUrl } from '@/lib/appUrl';
import { usePlan } from '@/plan/PlanProvider';
import { restoreDevice } from '@/push/device';

/** The route for an address the service worker asked to open, or null if it is not of this app. */
export function appRoute(url: string): string | null {
  try {
    const address = new URL(url, appUrl()).href;
    return address.startsWith(appUrl()) ? `/${address.slice(appUrl().length)}` : null;
  } catch {
    return null;
  }
}

/** What reminders need while the app is open: follow a tapped one and keep this device registered. */
export function ReminderLinks() {
  const navigate = useNavigate();
  const { read } = usePlan();
  const { userId } = useAuth();

  useEffect(() => {
    const worker = navigator.serviceWorker;
    if (!worker) return;
    const follow = (event: MessageEvent) => {
      const data = event.data as { type?: unknown; url?: unknown } | null;
      if (data?.type !== 'open-app' || typeof data.url !== 'string') return;
      const route = appRoute(data.url);
      if (route !== null) void navigate(route);
    };
    worker.addEventListener('message', follow);
    worker.startMessages?.();
    return () => worker.removeEventListener('message', follow);
  }, [navigate]);

  useEffect(() => {
    if (!userId) return;
    const restore = () => void read((api) => restoreDevice(api, userId));
    restore();
    window.addEventListener('online', restore);
    return () => window.removeEventListener('online', restore);
  }, [read, userId]);

  return null;
}
