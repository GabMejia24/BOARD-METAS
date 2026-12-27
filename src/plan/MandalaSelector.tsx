import { Link } from 'react-router';
import type { Mandala } from '@/plan/types';
import { Icon } from '@/ui/icons';
import { iconName } from '@/ui/iconName';

type Props = {
  mandalas: Mandala[];
  current: string;
  /** Missing when nothing can be created, as in a closed year. */
  onNew?: () => void;
};

export function MandalaSelector({ mandalas, current, onNew }: Props) {
  if (mandalas.length < 2) {
    return onNew ? (
      <div className="selector">
        <button className="link" type="button" onClick={onNew}>
          Nuevo mandala
        </button>
      </div>
    ) : null;
  }
  return (
    <nav className="selector" aria-label="Tus mandalas">
      {mandalas.map((mandala) => (
        // Replaced, like a tab: Back leaves the screen instead of walking through every switch.
        <Link
          key={mandala.id}
          to={{ pathname: '/mandala', search: `?m=${mandala.id}` }}
          replace
          aria-current={mandala.id === current ? 'true' : undefined}
        >
          <Icon name={iconName(mandala.icon)} />
          <span>{mandala.name}</span>
        </Link>
      ))}
      {onNew && (
        <button className="link" type="button" aria-label="Nuevo mandala" onClick={onNew}>
          Nuevo
        </button>
      )}
    </nav>
  );
}
