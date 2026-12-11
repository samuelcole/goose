import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScurryingSkink } from '../ScurryingSkink';

function frameTransform() {
  return (screen.getByTestId('skink-logo').parentElement as HTMLElement).style.transform;
}

function setReducedMotion(reduce: boolean) {
  window.matchMedia = vi
    .fn()
    .mockReturnValue({ matches: reduce }) as unknown as typeof window.matchMedia;
}

describe('ScurryingSkink', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('wiggles side to side', () => {
    setReducedMotion(false);
    render(<ScurryingSkink cycleInterval={100} />);

    const seen = [frameTransform()];
    for (let i = 0; i < 3; i++) {
      act(() => vi.advanceTimersByTime(100));
      seen.push(frameTransform());
    }

    expect(seen).toEqual(['rotate(0deg)', 'rotate(-8deg)', 'rotate(0deg)', 'rotate(8deg)']);
  });

  it('holds still and upright when the user asks for reduced motion', () => {
    setReducedMotion(true);
    render(<ScurryingSkink cycleInterval={100} />);

    for (let i = 0; i < 4; i++) {
      act(() => vi.advanceTimersByTime(100));
      expect(frameTransform()).toBe('rotate(0deg)');
    }
  });
});
