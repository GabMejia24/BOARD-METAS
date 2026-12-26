import { Icon, type IconName } from '@/ui/icons';

type Props = {
  icon: IconName;
  stamped: boolean;
  /** Pass true only right after the user stamps, never when loading saved marks. */
  animate?: boolean;
};

export function Seal({ icon, stamped, animate = false }: Props) {
  return (
    <span className={stamped && animate ? 'mark stamping' : 'mark'} aria-hidden="true">
      <span className={stamped ? 'seal' : 'slot'}>
        <Icon name={icon} />
      </span>
    </span>
  );
}
