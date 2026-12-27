import { formatNumber } from '@/plan/logic';
import { useCountUp } from '@/ui/motion';

/** The balance in a screen header; it opens where the points come from. */
type Props = {
  balance: number;
  /** Worked out without the server. */
  estimated?: boolean;
  onClick: () => void;
};

export function PointsButton({ balance, estimated = false, onClick }: Props) {
  const shown = useCountUp(balance);
  const word = (value: number) => (value === 1 ? 'punto' : 'puntos');
  return (
    // The name carries the final figure, so the count is never read out number by number.
    <button
      className="points"
      type="button"
      aria-label={`${formatNumber(balance)} ${word(balance)}${estimated ? ', estimado' : ''}`}
      onClick={onClick}
    >
      <b>{formatNumber(shown)}</b> {word(shown)}
      {estimated && <small>estimado</small>}
    </button>
  );
}
