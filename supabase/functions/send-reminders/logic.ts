// Decisions of send-reminders that need neither Deno nor the network.
import { type Level, phrase, type Situation } from './phrases.ts';

// The same pattern as public.is_push_endpoint in 0005: the server only sends
// requests to the push services of the known browsers.
const PUSH_ENDPOINT =
  /^https:\/\/(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)+notify\.windows\.com|([a-z0-9-]+\.)*push\.apple\.com)(:443)?\/[!-~]*$/;

export const isPushEndpoint = (endpoint: unknown): endpoint is string =>
  typeof endpoint === 'string' && endpoint.length <= 2048 && PUSH_ENDPOINT.test(endpoint);

export interface HabitFacts {
  title: string;
  streak: number;
  unit: 'days' | 'weeks';
  at_risk: boolean;
  missed: number;
}

/** One row of claim_reminders. */
export type Claim = {
  log_id: string;
  device_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  level: Level;
  ref: string;
  date: string;
  /** When it stops being worth sending. */
  expires_at: string;
} & (
  | { kind: 'habit'; facts: HabitFacts }
  | { kind: 'closing'; facts: { mandala: string; done: number; total: number; pending: HabitFacts[] } }
  | { kind: 'comeback'; facts: { title: string; idle: number } }
);

export interface Notice {
  title: string;
  body: string;
  tag: string;
  /** Relative to the app: empty is Hoy. */
  url: string;
  /** The push_devices record it is for, and until when it is worth showing: the worker checks both. */
  device: string;
  expires_at: string;
}

/** A long title would push the rest of the sentence off the notification. */
const short = (text: string) => (text.length > 40 ? `${text.slice(0, 39).trimEnd()}…` : text);

const streakText = (habit: HabitFacts) => {
  const word = habit.unit === 'weeks' ? 'semana' : 'día';
  return `${habit.streak} ${word}${habit.streak === 1 ? '' : 's'}`;
};

const habitSituation = (habit: HabitFacts): Situation =>
  habit.at_risk ? 'streak_risk' : habit.missed >= 2 ? 'missed' : 'pending';

const habitSlots = (habit: HabitFacts) => ({
  habit: short(habit.title),
  streak: streakText(habit),
  missed: habit.missed,
});

export function compose(claim: Claim): Notice {
  const say = (title: string, situation: Situation, slots: Record<string, string | number>): Notice => ({
    title,
    body: phrase(claim.level, situation, claim.date, claim.ref, slots),
    tag: `${claim.kind}-${claim.ref}`,
    url: '',
    device: claim.device_id,
    expires_at: claim.expires_at,
  });

  if (claim.kind === 'comeback') {
    const { title, idle } = claim.facts;
    return say(short(title), 'comeback', { habit: short(title), days: idle });
  }
  if (claim.kind === 'habit') {
    return say(short(claim.facts.title), habitSituation(claim.facts), habitSlots(claim.facts));
  }

  const { mandala, done, total, pending } = claim.facts;
  const left = pending.length;
  const slots = { done, total, left };
  const risk = pending.find((habit) => habit.at_risk);
  if (risk) return say(mandala, 'streak_risk', { ...slots, ...habitSlots(risk) });
  const only = left === 1 ? pending[0] : undefined;
  if (only) {
    return say(mandala, only.missed >= 2 ? 'missed' : 'closing_one', { ...slots, ...habitSlots(only) });
  }
  return say(mandala, done * 2 < total ? 'closing_low' : 'closing_some', slots);
}

export const testNotice = (level: Level, date: string, device: string, expiresAt: Date): Notice => ({
  title: 'Notificación de prueba',
  body: phrase(level, 'test', date, device),
  tag: 'test',
  url: '',
  device,
  expires_at: expiresAt.toISOString(),
});

/** Whole seconds left before the deadline; 0 or less means too late. */
export const secondsLeft = (expiresAt: string, now: Date) =>
  Math.floor((Date.parse(expiresAt) - now.getTime()) / 1000);

/** The options of web-push. The VAPID subject identifies the sender: the project itself. */
export const pushOptions = (projectUrl: string, keys: { publicKey: string; privateKey: string }, ttl: number) => ({
  vapidDetails: { subject: projectUrl, ...keys },
  // The push service drops what it could not deliver in this time.
  TTL: ttl,
  urgency: 'high' as const,
});

/**
 * What to do with the answer of a push service. Gone: the browser no longer has
 * that subscription. Retry: it did not take it, and may at the next run.
 */
export type Outcome = 'sent' | 'gone' | 'retry' | 'failed';

export function outcome(status: number): Outcome {
  if (status >= 200 && status < 300) return 'sent';
  if (status === 404 || status === 410) return 'gone';
  if (status === 429 || status >= 500) return 'retry';
  // Redirects too: they are never followed.
  return 'failed';
}

const ORIGINS = /^(https:\/\/gabmejia24\.github\.io|http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?)$/;

export function corsHeaders(origin: string | null): Record<string, string> {
  if (!origin || !ORIGINS.test(origin)) return { Vary: 'Origin' };
  return {
    Vary: 'Origin',
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info, x-region, x-supabase-api-version',
  };
}
