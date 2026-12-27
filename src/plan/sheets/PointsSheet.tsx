import { useCallback, useEffect, useRef, useState } from 'react';
import { formatDay } from '@/plan/dates';
import { ErrorText } from '@/plan/fields';
import { formatNumber, plural } from '@/plan/logic';
import { errorMessage } from '@/plan/messages';
import { usePlan } from '@/plan/PlanProvider';
import type { PlanData, PointsItem, PointsWeek } from '@/plan/types';
import { iconName } from '@/ui/iconName';
import { Icon } from '@/ui/icons';
import { Sheet } from '@/ui/Sheet';

const signed = (points: number) => (points > 0 ? `+${formatNumber(points)}` : formatNumber(points));

function detail(item: PointsItem) {
  if (item.kind === 'redemption') return `Canjeado el ${formatDay(item.date)}`;
  if (item.kind === 'objective') return `Objetivo cumplido el ${formatDay(item.date)}`;
  const marks = plural(item.marks, 'marca', 'marcas');
  return item.bonus > 0 ? `${marks} y ${formatNumber(item.bonus)} de extra` : marks;
}

export function PointsSheet({ data, onClose }: { data: PlanData; onClose: () => void }) {
  const { read } = usePlan();
  const [history, setHistory] = useState<PointsWeek[] | null>(null);
  const [failed, setFailed] = useState('');
  const planId = data.plan!.id;
  const { balance, earned, spent } = data.progress!.points;

  const newest = useRef(0);

  // The shown list stays while it is asked again; only the newest answer counts.
  const ask = useCallback(() => {
    const own = ++newest.current;
    setFailed('');
    read((api) => api.loadPointsHistory(planId)).then(
      (weeks) => own === newest.current && setHistory(weeks),
      (reason) => own === newest.current && setFailed(errorMessage(reason)),
    );
  }, [read, planId]);

  // Asked again with every new reading of the plan, so it agrees with the balance.
  useEffect(ask, [ask, data.progress]);

  return (
    <Sheet title="Tus puntos" onClose={onClose}>
      <div className="stack">
        <p className="balance">
          <b>{formatNumber(balance)}</b> puntos para gastar
        </p>
        <p className="muted">
          Ganados: {formatNumber(earned)} · Gastados: {formatNumber(spent)}
        </p>
        <p className="callout">
          Cada marca que cuenta para tu meta de la semana da 10 puntos. Cumplir la semana completa da 20 más, si tuvo al
          menos 4 días. Un objetivo da 50, 150 o 400 según su tamaño.
        </p>
        {failed && (
          <>
            <ErrorText>{failed}</ErrorText>
            <button className="button secondary large" type="button" onClick={ask}>
              Volver a intentar
            </button>
          </>
        )}
        {history === null ? (
          !failed && <p role="status">Cargando tu historial</p>
        ) : history.length === 0 ? (
          <p className="muted">Aquí verás lo que ganes cada semana.</p>
        ) : (
          history.map((week) => (
            <section key={week.weekStart}>
              <h3 className="week-title">
                <span>Semana del {formatDay(week.weekStart)}</span>
                <span>{signed(week.total)}</span>
              </h3>
              <ul className="rows list-card">
                {week.items.map((item, i) => (
                  <li key={i}>
                    <Icon name={item.kind === 'redemption' ? 'navPremios' : iconName(item.icon)} />
                    <span className="what">
                      <span className="name">{item.title}</span>
                      <small>{detail(item)}</small>
                    </span>
                    <span className="amount">{signed(item.points)}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </Sheet>
  );
}
