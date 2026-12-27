import { formatNumber } from '@/plan/logic';
import { useCountUp } from '@/ui/motion';

/** The balance in a screen header; it opens where the points come from. */
export function PointsButton({ balance, onClick }: { balance: number; onClick: () => void }) {
  const shown = useCountUp(balance);
  const word = (value: number) => (value === 1 ? 'punto' : 'puntos');
  return (
    // The name carries the final figure, so the count is never read out number by number.
    <button className="points" type="button" aria-label={`${formatNumber(balance)} ${word(balance)}`} onClick={onClick}>
      <b>{formatNumber(shown)}</b> {word(shown)}
    </button>
  );
}
