import { act, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCountUp, useDirection } from '@/ui/motion';
import { Sheet } from '@/ui/Sheet';

let reduced = false;
const ghost = () => document.querySelector('.sheet-ghost');

/** jsdom has no animations; this is how the app tells that a browser does. */
function animating(on: boolean) {
  if (on) Element.prototype.animate = () => ({}) as Animation;
  else delete (Element.prototype as { animate?: unknown }).animate;
}

beforeEach(() => {
  reduced = false;
  animating(true);
  vi.stubGlobal('matchMedia', () => ({ matches: reduced }));
});
afterEach(() => {
  animating(false);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  ghost()?.remove();
});

function Sheets({ which }: { which: string | null }) {
  return (
    which && (
      <Sheet key={which} title={which} onClose={() => {}}>
        <input aria-label="Nombre" defaultValue="" />
      </Sheet>
    )
  );
}

describe('a closing sheet', () => {
  it('leaves at once, and a lifeless copy animates out', async () => {
    const { rerender } = render(<Sheets which="Uno" />);
    screen.getByLabelText<HTMLInputElement>('Nombre').value = 'Escrito';
    rerender(<Sheets which={null} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await act(async () => {});
    expect(ghost()).toHaveAttribute('inert');
    expect(ghost()).toHaveAttribute('aria-hidden', 'true');
    expect(ghost()!.querySelector('input')!.value).toBe('Escrito');
    expect(ghost()!.querySelector('[id]')).toBeNull();
    ghost()!.querySelector('.sheet-ghost-panel')!.dispatchEvent(new Event('animationend', { bubbles: true }));
    expect(ghost()).toBeNull();
  });

  it('is removed even if the end is never reported', async () => {
    vi.useFakeTimers();
    const { rerender } = render(<Sheets which="Uno" />);
    rerender(<Sheets which={null} />);
    await act(async () => {});
    expect(ghost()).not.toBeNull();
    vi.advanceTimersByTime(500);
    expect(ghost()).toBeNull();
  });

  it.each([
    ['less movement is asked for', () => (reduced = true)],
    ['the browser cannot animate', () => animating(false)],
  ])('just goes when %s', async (_, arrange) => {
    arrange();
    const { rerender } = render(<Sheets which="Uno" />);
    rerender(<Sheets which={null} />);
    await act(async () => {});
    expect(ghost()).toBeNull();
  });

  it('is not copied when another takes its place, which does not come in again', async () => {
    const { rerender } = render(<Sheets which="Uno" />);
    rerender(<Sheets which="Dos" />);
    await act(async () => {});
    expect(ghost()).toBeNull();
    expect(screen.getByRole('dialog')).toHaveClass('swapped');
  });

  it('still comes in under StrictMode', async () => {
    render(
      <StrictMode>
        <Sheets which="Uno" />
      </StrictMode>,
    );
    await act(async () => {});
    expect(screen.getByRole('dialog')).not.toHaveClass('swapped');
    expect(ghost()).toBeNull();
  });
});

function Count({ value }: { value: number }) {
  return <p data-testid="count">{useCountUp(value)}</p>;
}

describe('the count of points', () => {
  const shown = () => Number(screen.getByTestId('count').textContent);
  let frames: FrameRequestCallback[] = [];
  const frame = (at: number) => act(() => frames.splice(0).forEach((run) => run(at)));

  beforeEach(() => {
    frames = [];
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => frames.push(run));
    vi.stubGlobal('cancelAnimationFrame', () => (frames = []));
    vi.spyOn(performance, 'now').mockReturnValue(0);
  });
  afterEach(() => vi.restoreAllMocks());

  it('goes up and down to the new value, also when it changes on the way', () => {
    const { rerender } = render(<Count value={100} />);
    expect(shown()).toBe(100);
    rerender(<Count value={200} />);
    expect(shown()).toBe(100);
    frame(160);
    expect(shown()).toBeGreaterThan(100);
    expect(shown()).toBeLessThan(200);
    const reached = shown();
    rerender(<Count value={50} />);
    expect(shown()).toBe(reached);
    frame(1000);
    expect(shown()).toBe(50);
    expect(frames).toHaveLength(0);
  });

  it('jumps when less movement is asked for', () => {
    reduced = true;
    const { rerender } = render(<Count value={100} />);
    rerender(<Count value={200} />);
    expect(shown()).toBe(200);
    expect(frames).toHaveLength(0);
  });
});

it('knows which way a step was reached', () => {
  function Step({ step }: { step: number }) {
    return <p data-testid="way">{useDirection(step)}</p>;
  }
  const { rerender } = render(<Step step={2} />);
  const way = () => screen.getByTestId('way').textContent;
  expect(way()).toBe('');
  rerender(<Step step={3} />);
  expect(way()).toBe('forward');
  rerender(<Step step={3} />);
  expect(way()).toBe('forward');
  rerender(<Step step={1} />);
  expect(way()).toBe('back');
});

