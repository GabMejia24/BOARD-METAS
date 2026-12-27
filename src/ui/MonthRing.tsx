import type { MonthState } from '@/plan/types';

const MONTHS = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
];

const WORDS: Record<MonthState, string> = { lit: 'cumplido', open: 'pendiente', none: 'sin nada previsto' };

/** A point of the ring, in degrees clockwise from the top. */
const point = (degrees: number) => {
  const radians = ((degrees - 90) * Math.PI) / 180;
  return `${(50 + 42 * Math.cos(radians)).toFixed(2)} ${(50 + 42 * Math.sin(radians)).toFixed(2)}`;
};

/** Twelve segments, one per month. Lit ones are also thicker, so colour is not the only signal. */
export function MonthRing({ months }: { months: MonthState[] }) {
  const lit = months.filter((m) => m === 'lit').length;
  return (
    <div className="ring">
      <svg viewBox="0 0 100 100" aria-hidden="true">
        {months.map((month, i) => (
          <path key={i} className={month} d={`M${point(i * 30 + 6)}A42 42 0 0 1 ${point(i * 30 + 24)}`} />
        ))}
        <text x="50" y="59">
          {lit}
        </text>
      </svg>
      <ul className="visually-hidden" aria-label="Meses">
        {months.map((month, i) => (
          <li key={i}>
            {MONTHS[i]}, {WORDS[month]}
          </li>
        ))}
      </ul>
    </div>
  );
}
