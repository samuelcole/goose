import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import LoadingGoose from './LoadingGoose';
import { ChatState } from '../types/chatState';
import { IntlTestWrapper } from '../i18n/test-utils';

const developerModeState = vi.hoisted(() => ({ enabled: false }));

vi.mock('../skink/developerMode', () => ({
  useDeveloperMode: () => ({ enabled: developerModeState.enabled, setEnabled: vi.fn() }),
}));

describe('LoadingGoose', () => {
  beforeEach(() => {
    developerModeState.enabled = false;
  });

  it("doesn't name the product when Developer mode is off", () => {
    render(<LoadingGoose chatState={ChatState.Streaming} />, { wrapper: IntlTestWrapper });

    expect(screen.getByTestId('loading-indicator')).toHaveTextContent('Working on it…');
    expect(screen.getByTestId('loading-indicator')).not.toHaveTextContent(/goose/i);
  });

  it("keeps goose's status text when Developer mode is on", () => {
    developerModeState.enabled = true;
    render(<LoadingGoose chatState={ChatState.Streaming} />, { wrapper: IntlTestWrapper });

    expect(screen.getByTestId('loading-indicator')).toHaveTextContent('goose is working on it…');
  });

  it('shows a message it is given as is', () => {
    render(<LoadingGoose chatState={ChatState.Streaming} message="Compacting…" />, {
      wrapper: IntlTestWrapper,
    });

    expect(screen.getByTestId('loading-indicator')).toHaveTextContent('Compacting…');
  });
});
