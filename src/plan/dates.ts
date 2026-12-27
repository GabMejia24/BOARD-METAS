import { useEffect, useState } from 'react';

// Dates are YYYY-MM-DD strings. Arithmetic goes through UTC, so no time zone can shift a day.

const toTime = (date: string) => {
  const [year, month, day] = date.split('-').map(Number);
  return Date.UTC(year!, month! - 1, day!);
};

export const deviceTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

export function todayIn(timeZone: string, now = new Date()) {
  let parts: Intl.DateTimeFormatPart[];
  const options = { year: 'numeric', month: '2-digit', day: '2-digit' } as const;
  try {
    parts = new Intl.DateTimeFormat('en-US', { ...options, timeZone }).formatToParts(now);
  } catch {
    // A zone this device does not know.
    parts = new Intl.DateTimeFormat('en-US', options).formatToParts(now);
  }
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export const daysBetween = (from: string, to: string) => Math.round((toTime(to) - toTime(from)) / 86_400_000);

export const addDays = (date: string, days: number) => new Date(toTime(date) + days * 86_400_000).toISOString().slice(0, 10);

/** 1 is Monday, 7 is Sunday. */
export const isoWeekday = (date: string) => new Date(toTime(date)).getUTCDay() || 7;

export const mondayOf = (date: string) => addDays(date, 1 - isoWeekday(date));

const dayFormat = new Intl.DateTimeFormat('es', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const weekdayFormat = new Intl.DateTimeFormat('es', { weekday: 'long', timeZone: 'UTC' });
const yearFormat = new Intl.DateTimeFormat('es', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

export const formatDay = (date: string) => dayFormat.format(toTime(date));
export const formatWeekday = (date: string) => weekdayFormat.format(toTime(date));
export const formatFull = (date: string) => yearFormat.format(toTime(date));

/** Today in that zone, kept fresh when an open app crosses midnight or comes back to the front. */
export function useToday(timeZone: string) {
  const [, setTick] = useState(0);

  useEffect(() => {
    const refresh = () => setTick((tick) => tick + 1);
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  return todayIn(timeZone);
}
