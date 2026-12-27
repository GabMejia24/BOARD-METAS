import { activeMandalas } from '@/plan/logic';
import type { PlanData } from '@/plan/types';

/** Which mandala something goes to. With only one there is nothing to choose. */
export function MandalaField({
  data,
  value,
  onChange,
}: {
  data: PlanData;
  value: string;
  onChange: (id: string) => void;
}) {
  const mandalas = activeMandalas(data);
  if (mandalas.length < 2) return null;
  return (
    <label className="field">
      <span>Mandala</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        {mandalas.map((mandala) => (
          <option key={mandala.id} value={mandala.id}>
            {mandala.name}
          </option>
        ))}
      </select>
    </label>
  );
}
