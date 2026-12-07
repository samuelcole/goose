import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { IntlTestWrapper } from '../../i18n/test-utils';

const store = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let pane: { url: string } | undefined;
  return {
    get: () => pane,
    set(next: { url: string } | undefined) {
      pane = next;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});

const openBlankWebPane = vi.fn((_sessionId: string) => store.set({ url: '' }));
vi.mock('../../acp/webPane', () => ({
  getWebPane: store.get,
  subscribeToWebPanes: store.subscribe,
  openBlankWebPane,
}));

const { default: OpenWebPaneButton } = await import('./OpenWebPaneButton');

describe('OpenWebPaneButton', () => {
  it('opens the chat its pane, empty, and steps aside while the pane is open', () => {
    render(<OpenWebPaneButton sessionId="s1" />, { wrapper: IntlTestWrapper });

    fireEvent.click(screen.getByTestId('web-pane-open'));

    expect(openBlankWebPane).toHaveBeenCalledWith('s1');
    expect(screen.queryByTestId('web-pane-open')).toBeNull();

    act(() => store.set(undefined));
    expect(screen.getByTestId('web-pane-open')).toBeTruthy();
  });
});
