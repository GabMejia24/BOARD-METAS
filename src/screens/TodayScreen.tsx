import { useEffect, useState } from 'react';
import { Screen } from '@/screens/Screen';

const weekdayFormat = new Intl.DateTimeFormat('es', { weekday: 'long' });
const dayFormat = new Intl.DateTimeFormat('es', { day: 'numeric', month: 'long' });

/** The current date, kept fresh when an open app crosses midnight or comes back to the front. */
function useToday() {
  const [today, setToday] = useState(() => new Date());

  useEffect(() => {
    const refresh = () => setToday(new Date());
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  return today;
}

export function TodayScreen() {
  const today = useToday();
  const weekday = weekdayFormat.format(today);

  return (
    <Screen
      title="Hoy"
      heading={
        <>
          {weekday.charAt(0).toUpperCase() + weekday.slice(1)} <br />
          {dayFormat.format(today)}
        </>
      }
    >
      <p className="card empty">Aquí verás los hábitos que tocan hoy y los objetivos que se acercan.</p>
    </Screen>
  );
}
