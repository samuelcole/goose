import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import LoadingGoose from './LoadingGoose';
import { ChatState } from '../types/chatState';
import { IntlTestWrapper } from '../i18n/test-utils';

const developerModeState = vi.hoisted(() => ({ enabled: false }));

vi.mock('../skink/developerMode', () => ({
  useDeveloperMode: () => ({ enabled: developerModeState.enabled, setEnabled: vi.fn() }),
}));

vi.mock('./FlyingBird', () => ({ default: () => <div data-testid="goose-flying-bird" /> }));
vi.mock('./GooseLogo', () => ({ default: () => <div data-testid="goose-logo" /> }));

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

  it.each([false, true])(
    "shows the skink, never goose's bird or logo, in every chat state (Developer mode %s)",
    (developerMode) => {
      developerModeState.enabled = developerMode;
      for (const chatState of Object.values(ChatState)) {
        const { unmount } = render(<LoadingGoose chatState={chatState} />, {
          wrapper: IntlTestWrapper,
        });

        expect(screen.queryByTestId('goose-flying-bird')).toBeNull();
        expect(screen.queryByTestId('goose-logo')).toBeNull();
        if (chatState === ChatState.Streaming || chatState === ChatState.Idle) {
          expect(screen.getByTestId('skink-logo')).toBeInTheDocument();
        }
        unmount();
      }
    }
  );
});
