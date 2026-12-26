import { CURRENT_YEAR, LAST_YEAR } from '@/lib/edition';
import { Screen } from '@/screens/Screen';

const LATER = Array.from({ length: LAST_YEAR - CURRENT_YEAR }, (_, i) => CURRENT_YEAR + 1 + i);

export function YearsScreen() {
  return (
    <Screen title="Mis años">
      <p className="intro">Cada año guarda su propio plan.</p>
      <div className="current-year">
        <b>{CURRENT_YEAR}</b>
        <span>Tu plan de ahora</span>
      </div>
      <h2 className="group">Más adelante</h2>
      <ul className="years">
        {LATER.map((year) => (
          <li key={year}>
            {year}
            <em>Aún no empieza</em>
          </li>
        ))}
      </ul>
      <p className="note">{`Cuando cierres ${CURRENT_YEAR} podrás preparar ${CURRENT_YEAR + 1} desde cero.`}</p>
    </Screen>
  );
}
