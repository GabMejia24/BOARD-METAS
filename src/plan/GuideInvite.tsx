import { Link } from 'react-router';
import { CURRENT_YEAR } from '@/lib/edition';
import type { PlanData } from '@/plan/types';

/** Shown until the year is active. */
export function GuideInvite({ data }: { data: PlanData }) {
  const started = data.plan !== null || data.vision !== '';
  return (
    <div className="card invite">
      <h2>{started ? `Tu ${CURRENT_YEAR} está a medio preparar` : `Prepara tu ${CURRENT_YEAR}`}</h2>
      <p className="muted">
        {started ? 'Sigue donde lo dejaste.' : 'Seis pasos cortos. Puedes salir y seguir cuando quieras.'}
      </p>
      <Link className="button large as-link" to="/guia">
        {started ? 'Continuar la guía' : 'Empezar la guía'}
      </Link>
    </div>
  );
}
