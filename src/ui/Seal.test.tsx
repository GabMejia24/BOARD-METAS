import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Seal } from '@/ui/Seal';

const mark = (stamped: boolean, animate?: boolean) =>
  render(<Seal icon="luna" stamped={stamped} animate={animate} />).container.firstElementChild!;

describe('Seal', () => {
  it('shows an empty slot with the icon until stamped', () => {
    const element = mark(false);
    expect(element.querySelector('.slot svg')).not.toBeNull();
    expect(element.querySelector('.seal')).toBeNull();
  });

  it('shows the icon inside the seal once stamped, without moving', () => {
    const element = mark(true);
    expect(element.querySelector('.seal svg')).not.toBeNull();
    expect(element).not.toHaveClass('stamping');
  });

  it('animates only when asked to', () => {
    expect(mark(true, true)).toHaveClass('stamping');
    expect(mark(false, true)).not.toHaveClass('stamping');
  });
});
