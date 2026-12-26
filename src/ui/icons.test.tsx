import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ICON_NAMES, Icon } from './icons';

// Iconos del boceto: 37 de IC y 4 de navegación (ICO).
const MOCKUP_ICON_COUNT = 41;

describe('Icon', () => {
  it('lista todos los iconos del boceto', () => {
    expect(ICON_NAMES).toHaveLength(MOCKUP_ICON_COUNT);
  });

  it.each(ICON_NAMES)('renderiza %s con al menos una forma', (name) => {
    const { container } = render(<Icon name={name} />);
    const svg = container.querySelector('svg');
    expect(svg).not.toBeNull();
    expect(svg?.querySelector('path, circle, rect')).not.toBeNull();
  });

  it('se oculta a lectores de pantalla sin título', () => {
    const { container } = render(<Icon name="navHoy" />);
    const svg = container.querySelector('svg');
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(svg).not.toHaveAttribute('role');
    expect(svg).not.toHaveAttribute('aria-label');
  });

  it('expone un nombre accesible con título', () => {
    const { getByRole } = render(<Icon name="cafe" title="Café" />);
    const svg = getByRole('img', { name: 'Café' });
    expect(svg.tagName.toLowerCase()).toBe('svg');
    expect(svg).not.toHaveAttribute('aria-hidden');
  });
});
