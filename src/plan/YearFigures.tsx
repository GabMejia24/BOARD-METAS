import { formatNumber } from '@/plan/logic';
import type { YearSummary } from '@/plan/types';

export function YearFigures({ summary }: { summary: YearSummary }) {
  const figures: [string, string][] = [
    ['Veces marcadas', formatNumber(summary.marks)],
    ['Metas semanales cumplidas', formatNumber(summary.completeWeeks)],
    ['Meses cumplidos', formatNumber(summary.monthsLit)],
    ['Sellos del año', formatNumber(summary.seals)],
    ['Objetivos cumplidos', `${summary.objectivesDone} de ${summary.objectivesTotal}`],
    ['Puntos ganados', formatNumber(summary.earned)],
    ['Puntos canjeados', formatNumber(summary.spent)],
    ['Premios canjeados', formatNumber(summary.redemptions)],
    ['Puntos sin canjear', formatNumber(summary.balance)],
  ];

  return (
    <dl className="figures">
      {figures.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
