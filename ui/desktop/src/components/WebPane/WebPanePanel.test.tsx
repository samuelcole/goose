import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IntlTestWrapper } from '../../i18n/test-utils';

const paneStore = vi.hoisted(() => {
  const open = { url: 'https://tale.fyi/read/1', title: 'Chapter one', canGoBack: false };
  let pane: typeof open | undefined = open;
  const listeners = new Set<() => void>();
  return {
    get: () => pane,
    set(next: 'open' | 'closed') {
      pane = next === 'open' ? open : undefined;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});

vi.mock('../../acp/webPane', () => ({
  getWebPane: () => paneStore.get(),
  subscribeToWebPanes: paneStore.subscribe,
  closeWebPane: vi.fn(),
}));

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    disconnect() {}
  }
);

Object.defineProperty(window, 'electron', {
  value: {
    on: vi.fn(),
    off: vi.fn(),
    webPane: { setBounds: vi.fn().mockResolvedValue(undefined), navigate: vi.fn() },
    pages: { setTools: vi.fn().mockResolvedValue(undefined) },
  },
  writable: true,
});

const registry = await import('../../acp/pagesRegistry');
const { default: WebPanePanel } = await import('./WebPanePanel');
const { NavigationProvider, useNavigationContext } = await import('../Layout/NavigationContext');

function NavState() {
  return (
    <span data-testid="nav-state">
      {useNavigationContext().isNavExpanded ? 'expanded' : 'collapsed'}
    </span>
  );
}

function startPageCall(sessionId: string, cancelled: string[]) {
  registry.setDocumentTools(
    sessionId,
    'doc-1',
    'tale.fyi page',
    [{ name: 'point_at', description: 'points at a passage' }],
    {
      call: () => new Promise<{ text: string }>(() => {}),
      cancel: (callId) => cancelled.push(callId),
    },
    'https://tale.fyi'
  );
  let pending!: ReturnType<typeof registry.handleCall>;
  act(() => {
    pending = registry.handleCall(sessionId, 'call-1', 'tale_fyi_page__point_at', {}, 'doc-1');
  });
  return pending;
}

describe('WebPanePanel', () => {
  beforeEach(() => {
    registry.resetPagesRegistryForTests();
    localStorage.clear();
    act(() => paneStore.set('open'));
  });

  it('shows no agent activity or stop control while the agent is not working in the page', () => {
    render(<WebPanePanel sessionId="s1" onStop={vi.fn()} />, { wrapper: IntlTestWrapper });
    expect(screen.queryByTestId('web-pane-activity')).not.toBeInTheDocument();
  });

  it('shows what the agent is doing in the page while a page call is in flight', () => {
    render(<WebPanePanel sessionId="s1" onStop={vi.fn()} />, { wrapper: IntlTestWrapper });
    void startPageCall('s1', []);
    expect(screen.getByTestId('web-pane-activity')).toHaveTextContent('point_at');
    expect(screen.getByText('Agent: point_at')).toHaveAttribute('title', 'Agent: point_at');
  });

  it('stop ends the turn first, then the page call in flight, and the activity clears', async () => {
    const stopOrder: string[] = [];
    const onStop = vi.fn(() => stopOrder.push('turn'));
    const cancelled: string[] = [];
    const push = cancelled.push.bind(cancelled);
    cancelled.push = (...ids: string[]) => {
      stopOrder.push('page');
      return push(...ids);
    };
    render(<WebPanePanel sessionId="s1" onStop={onStop} />, { wrapper: IntlTestWrapper });
    const pending = startPageCall('s1', cancelled);

    await act(async () => {
      fireEvent.click(screen.getByTestId('web-pane-stop'));
      await pending;
    });

    expect(onStop).toHaveBeenCalledTimes(1);
    expect([...cancelled]).toEqual(['call-1']);
    expect(stopOrder).toEqual(['turn', 'page']);
    await expect(pending).resolves.toMatchObject({ isError: true });
    expect(screen.queryByTestId('web-pane-activity')).not.toBeInTheDocument();
  });

  it('gives the page the main surface: the pane grows to fill the row', () => {
    const { container } = render(<WebPanePanel sessionId="s1" onStop={vi.fn()} />, {
      wrapper: IntlTestWrapper,
    });
    const pane = container.firstElementChild as HTMLElement;
    expect(pane).toHaveClass('flex-1');
    expect(pane).not.toHaveClass('basis-1/2');
  });

  it("folds the app's sidebar away while a page is open, and brings it back when the page closes", () => {
    act(() => paneStore.set('closed'));
    render(
      <NavigationProvider>
        <NavState />
        <WebPanePanel sessionId="s1" onStop={vi.fn()} />
      </NavigationProvider>,
      { wrapper: IntlTestWrapper }
    );
    expect(screen.getByTestId('nav-state')).toHaveTextContent('expanded');

    act(() => paneStore.set('open'));
    expect(screen.getByTestId('nav-state')).toHaveTextContent('collapsed');

    act(() => paneStore.set('closed'));
    expect(screen.getByTestId('nav-state')).toHaveTextContent('expanded');
  });

  it('leaves the sidebar collapsed after the page closes if it was collapsed before', () => {
    localStorage.setItem('navigation_expanded', 'false');
    act(() => paneStore.set('closed'));
    render(
      <NavigationProvider>
        <NavState />
        <WebPanePanel sessionId="s1" onStop={vi.fn()} />
      </NavigationProvider>,
      { wrapper: IntlTestWrapper }
    );
    act(() => paneStore.set('open'));
    act(() => paneStore.set('closed'));
    expect(screen.getByTestId('nav-state')).toHaveTextContent('collapsed');
  });
});
