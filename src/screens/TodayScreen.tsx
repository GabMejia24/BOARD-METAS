import { CURRENT_YEAR } from '@/lib/edition';
import { deviceTimeZone, formatDay, formatWeekday, useToday } from '@/plan/dates';
import { GuideInvite } from '@/plan/GuideInvite';
import { activeActions, capitalize, frequencyState, frequencyWords } from '@/plan/logic';
import { PlanGate } from '@/plan/PlanGate';
import { usePlan } from '@/plan/PlanProvider';
import type { PlanData } from '@/plan/types';
import { Screen } from '@/screens/Screen';
import { iconName } from '@/ui/iconName';
import { Seal } from '@/ui/Seal';

export function TodayScreen() {
  const { state } = usePlan();
  const zone = (state.status === 'ready' && state.data.plan?.timezone) || deviceTimeZone();
  const today = useToday(zone);

  return (
    <Screen
      title="Hoy"
      heading={
        <>
          {capitalize(formatWeekday(today))} <br />
          {formatDay(today)}
        </>
      }
    >
      <PlanGate>{(data) => <Today data={data} today={today} />}</PlanGate>
    </Screen>
  );
}

function Today({ data, today }: { data: PlanData; today: string }) {
  const status = data.plan?.status;
  if (status === 'closed') {
    return <p className="card empty">{CURRENT_YEAR} está cerrado. Puedes consultarlo en el mandala.</p>;
  }
  if (status !== 'active') return <GuideInvite data={data} />;

  const habits = activeActions(data).filter((a) => a.kind === 'habit');

  return (
    <>
      <h2 className="group">Tus hábitos</h2>
      {habits.length === 0 ? (
        <p className="card empty">Todavía no tienes hábitos. Puedes añadirlos desde el mandala.</p>
      ) : (
        <ul className="rows list-card">
          {habits.map((habit) => {
            const { current } = frequencyState(data.schedules, habit.id, today);
            return (
              <li key={habit.id}>
                <Seal icon={iconName(habit.icon)} stamped={false} />
                <span className="what">
                  <span className="name">{habit.title}</span>
                  {current && <small>{frequencyWords(current.frequency)}</small>}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <p className="note">Marcar tus hábitos llega en la próxima actualización.</p>
    </>
  );
}
