import { StrictMode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IntlTestWrapper } from '../../i18n/test-utils';
import * as gate from '../../acp/actionGate';

const paneStore = vi.hoisted(() => {
  const open: { url: string; title: string; canGoBack: boolean; loading?: boolean } = {
    url: 'https://tale.fyi/read/1',
    title: 'Chapter one',
    canGoBack: false,
  };
  const panes = new Map<string, typeof open>([['s1', open]]);
  const listeners = new Set<() => void>();
  let ids = [...panes.keys()];
  return {
    get: (sessionId: string) => panes.get(sessionId),
    ids: () => {
      if (ids.join() !== [...panes.keys()].join()) ids = [...panes.keys()];
      return ids;
    },
    set(next: 'open' | 'blank' | 'loading' | 'closed' | 'elsewhere', sessionId = 's1') {
      if (next === 'open') panes.set(sessionId, open);
      else if (next === 'elsewhere')
        panes.set(sessionId, { ...open, url: 'https://elsewhere.example/', title: 'Elsewhere' });
      else if (next === 'loading') panes.set(sessionId, { ...open, loading: true });
      else if (next === 'blank') panes.set(sessionId, { url: '', title: '', canGoBack: false });
      else panes.delete(sessionId);
      listeners.forEach((listener) => listener());
    },
    reset() {
      panes.clear();
      panes.set('s1', open);
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});

vi.mock('../../acp/webPane', () => ({
  getWebPane: (sessionId: string) => paneStore.get(sessionId),
  getOpenWebPaneIds: paneStore.ids,
  noteWebPaneGuest: vi.fn(),
  subscribeToWebPanes: paneStore.subscribe,
  closeWebPane: vi.fn(),
  openWebPaneByUser: vi.fn(async () => true),
}));

vi.mock('../../acp/handPaneBack', () => ({ handPaneBackToAgent: vi.fn(async () => {}) }));

// jsdom has no layout: the panel's body reports a fixed box, and an element
// inside a display:none chat reports none, as in Chromium.
vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
  this: HTMLElement
) {
  const laidOut = this.dataset.testid === 'web-pane-body' && this.isConnected;
  return laidOut
    ? window.DOMRect.fromRect({ x: 300, y: 48, width: 640, height: 600 })
    : window.DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 });
});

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
    webPane: { navigate: vi.fn() },
    pages: { setTools: vi.fn().mockResolvedValue(undefined) },
  },
  writable: true,
});

const registry = await import('../../acp/pagesRegistry');
const paneControl = await import('../../acp/paneControl');
const { handPaneBackToAgent } = await import('../../acp/handPaneBack');
const { openWebPaneByUser } = await import('../../acp/webPane');
const { default: WebPanePanel, resetSidebarFoldForTests } = await import('./WebPanePanel');
const { default: WebPaneHost } = await import('./WebPaneHost');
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
    [
      {
        name: 'point_at',
        description: 'points at a passage',
        // Read-only, so the level gate lets it run without asking.
        annotations: { readOnlyHint: true },
      },
    ],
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
    gate.resetActionGateForTests();
    paneStore.reset();
    resetSidebarFoldForTests();
    localStorage.clear();
    vi.mocked(openWebPaneByUser).mockClear();
    act(() => paneStore.set('open'));
    paneControl.resetPaneControlForTests();
    // These calls stand for the agent's, in a turn the user started.
    paneControl.letAgentDrivePane('s1', 'turn');
  });

  it('shows no agent activity or stop control while the agent is not working in the page', () => {
    render(<WebPanePanel sessionId="s1" isActive onStop={vi.fn()} />, { wrapper: IntlTestWrapper });
    expect(screen.queryByTestId('web-pane-activity')).not.toBeInTheDocument();
  });

  it('shows what the agent is doing in the page while a page call is in flight', () => {
    render(<WebPanePanel sessionId="s1" isActive onStop={vi.fn()} />, { wrapper: IntlTestWrapper });
    void startPageCall('s1', []);
    expect(screen.getByTestId('web-pane-activity')).toHaveTextContent('point_at');
    expect(screen.getByText('Agent: point_at')).toHaveAttribute('title', 'Agent: point_at');
  });

  it("shows each request one of the agent's own tools makes", async () => {
    const levels = await import('../../acp/siteLevels');
    levels.setOverallPrefs({ ceiling: 4 });
    levels.changeLevel('s1', 'https://tale.fyi', 4, 'user');
    registry.setYourSiteTools(
      's1',
      'site-tools:s1',
      'tale.fyi yours',
      [{ name: 'find_passages', description: 'finds passages', annotations: {} }],
      { call: () => new Promise<{ text: string }>(() => {}), cancel: () => {} },
      'https://tale.fyi'
    );
    render(<WebPanePanel sessionId="s1" isActive onStop={vi.fn()} />, { wrapper: IntlTestWrapper });
    act(() => {
      void registry.callYourSiteTool('s1', 'call-9', 'find_passages', {});
    });
    const label = await screen.findByTestId('web-pane-activity-label');
    expect(label).toHaveTextContent('Agent: its own tool find_passages');
    act(() =>
      registry.noteSiteToolRequest('call-9', {
        kind: 'read',
        host: 'api.tale.fyi',
        path: '/search',
      })
    );
    expect(label).toHaveTextContent('while it runs: reading api.tale.fyi/search');
    act(() =>
      registry.noteSiteToolRequest('call-9', { kind: 'send', host: 'other.example', path: '/x' })
    );
    expect(label).toHaveTextContent('while it runs: sending to other.example/x');
    levels.resetSiteLevelsForTests();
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
    render(<WebPanePanel sessionId="s1" isActive onStop={onStop} />, { wrapper: IntlTestWrapper });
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

  it('places the page over its panel, in the document, so app dialogs draw over it and it stays live', async () => {
    render(
      <>
        <WebPanePanel sessionId="s1" isActive onStop={vi.fn()} />
        <WebPaneHost />
      </>,
      { wrapper: IntlTestWrapper }
    );
    const page = screen.getByTestId('web-pane-page');
    expect(page.tagName).toBe('WEBVIEW');
    expect(page).toHaveAttribute('partition', 'persist:goose-web');
    expect(page).toHaveStyle({ top: '48px', left: '300px', width: '640px', height: '600px' });
    expect(page).toHaveStyle({ visibility: 'visible' });
    // The host renders before the routes, so without its own layer the panel
    // paints over the page; 1 sits under every dialog, menu and toast (z-50+).
    expect(page).toHaveStyle({ position: 'fixed', zIndex: '1' });

    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    await act(async () => {
      document.body.appendChild(dialog);
    });
    expect(screen.getByTestId('web-pane-page')).toBe(page);
    expect(page).toHaveStyle({ visibility: 'visible' });
    // A portal mounts after the app's content, so it paints over the page.
    expect(page.compareDocumentPosition(dialog) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    dialog.remove();
  });

  it('keeps the same page, hidden, while its panel is away (Settings and back), so it never reloads', async () => {
    const app = (onChat: boolean) => (
      <>
        {onChat && <WebPanePanel sessionId="s1" isActive onStop={vi.fn()} />}
        <WebPaneHost />
      </>
    );
    const { rerender } = render(app(true), { wrapper: IntlTestWrapper });
    const page = screen.getByTestId('web-pane-page');

    rerender(app(false));
    expect(screen.getByTestId('web-pane-page')).toBe(page);
    expect(page).toHaveStyle({ visibility: 'hidden', width: '640px' });

    rerender(app(true));
    expect(screen.getByTestId('web-pane-page')).toBe(page);
    expect(page).toHaveStyle({ visibility: 'visible' });
  });

  it('shows the level beside the page while the agent is asking to act', async () => {
    render(<WebPanePanel sessionId="s1" isActive onStop={vi.fn()} />, { wrapper: IntlTestWrapper });
    expect(screen.getByTestId('acting-level')).toHaveTextContent('Act with my OK');
    let asked: ReturnType<typeof gate.askApproval> | undefined;
    await act(async () => {
      asked = gate.askApproval({
        kind: 'actions',
        sessionId: 's1',
        origin: 'https://tale.fyi',
        actions: [{ tool: 'publish', args: {}, destructive: true }],
      });
    });
    expect(screen.getByTestId('acting-level')).toHaveTextContent('Act with my OK');
    await act(async () => asked!.withdraw());
  });

  it('gives the page the main surface: the pane grows to fill the row', () => {
    const { container } = render(<WebPanePanel sessionId="s1" isActive onStop={vi.fn()} />, {
      wrapper: IntlTestWrapper,
    });
    const pane = container.firstElementChild as HTMLElement;
    expect(pane).toHaveClass('flex-1');
    expect(pane).not.toHaveClass('basis-1/2');
  });

  it("folds the app's sidebar away while a page is open, and brings it back when the page closes", async () => {
    act(() => paneStore.set('closed'));
    render(
      <NavigationProvider>
        <NavState />
        <WebPanePanel sessionId="s1" isActive onStop={vi.fn()} />
      </NavigationProvider>,
      { wrapper: IntlTestWrapper }
    );
    expect(screen.getByTestId('nav-state')).toHaveTextContent('expanded');

    act(() => paneStore.set('open'));
    expect(screen.getByTestId('nav-state')).toHaveTextContent('collapsed');

    await act(async () => paneStore.set('closed'));
    expect(screen.getByTestId('nav-state')).toHaveTextContent('expanded');
  });

  it('leaves the sidebar collapsed after the page closes if it was collapsed before', () => {
    localStorage.setItem('navigation_expanded', 'false');
    act(() => paneStore.set('closed'));
    render(
      <NavigationProvider>
        <NavState />
        <WebPanePanel sessionId="s1" isActive onStop={vi.fn()} />
      </NavigationProvider>,
      { wrapper: IntlTestWrapper }
    );
    act(() => paneStore.set('open'));
    act(() => paneStore.set('closed'));
    expect(screen.getByTestId('nav-state')).toHaveTextContent('collapsed');
  });

  it("doesn't fold the sidebar for a page opened in a chat in the background", () => {
    render(
      <NavigationProvider>
        <NavState />
        <WebPanePanel sessionId="s2" isActive={false} onStop={vi.fn()} />
      </NavigationProvider>,
      { wrapper: IntlTestWrapper }
    );
    act(() => paneStore.set('open', 's2'));
    expect(screen.getByTestId('nav-state')).toHaveTextContent('expanded');
  });

  it('keeps the sidebar folded while switching between chats that both have a page open', async () => {
    act(() => paneStore.set('closed', 's1'));
    // Every open chat stays mounted, and their effects run in this order, so
    // switching each way covers both the leaving and the arriving chat going first.
    const chats = (active: string) => (
      <NavigationProvider>
        <NavState />
        <WebPanePanel sessionId="s2" isActive={active === 's2'} onStop={vi.fn()} />
        <WebPanePanel sessionId="s1" isActive={active === 's1'} onStop={vi.fn()} />
      </NavigationProvider>
    );
    const { rerender } = render(chats('s1'), { wrapper: IntlTestWrapper });
    const nav = () => screen.getByTestId('nav-state');

    await act(async () => paneStore.set('open', 's1'));
    expect(nav()).toHaveTextContent('collapsed');
    await act(async () => paneStore.set('open', 's2'));

    await act(async () => rerender(chats('s2')));
    expect(nav()).toHaveTextContent('collapsed');
    await act(async () => rerender(chats('s1')));
    expect(nav()).toHaveTextContent('collapsed');
    await act(async () => rerender(chats('s2')));

    await act(async () => paneStore.set('closed', 's1'));
    expect(nav()).toHaveTextContent('collapsed');

    await act(async () => rerender(chats('s1')));
    expect(nav()).toHaveTextContent('expanded');
  });

  it("doesn't save the fold as the user's sidebar preference", () => {
    act(() => paneStore.set('closed'));
    render(
      <NavigationProvider>
        <NavState />
        <WebPanePanel sessionId="s1" isActive onStop={vi.fn()} />
      </NavigationProvider>,
      { wrapper: IntlTestWrapper }
    );
    act(() => paneStore.set('open'));
    expect(screen.getByTestId('nav-state')).toHaveTextContent('collapsed');
    expect(localStorage.getItem('navigation_expanded')).toBe('true');
  });

  it('leaves a sidebar the user reopens while the page is up open, including after the page closes', async () => {
    act(() => paneStore.set('closed'));
    function ReopenSidebar() {
      const { setIsNavExpanded } = useNavigationContext();
      return <button onClick={() => setIsNavExpanded(true)}>reopen</button>;
    }
    render(
      <NavigationProvider>
        <NavState />
        <ReopenSidebar />
        <WebPanePanel sessionId="s1" isActive onStop={vi.fn()} />
      </NavigationProvider>,
      { wrapper: IntlTestWrapper }
    );
    act(() => paneStore.set('open'));
    expect(screen.getByTestId('nav-state')).toHaveTextContent('collapsed');

    fireEvent.click(screen.getByText('reopen'));
    await act(async () => paneStore.set('open'));
    expect(screen.getByTestId('nav-state')).toHaveTextContent('expanded');

    await act(async () => paneStore.set('closed'));
    expect(screen.getByTestId('nav-state')).toHaveTextContent('expanded');
  });

  it("keeps the user's own sidebar choice made while the page was up when the page closes", async () => {
    act(() => paneStore.set('closed'));
    function ToggleSidebar() {
      const { isNavExpanded, setIsNavExpanded } = useNavigationContext();
      return <button onClick={() => setIsNavExpanded(!isNavExpanded)}>toggle</button>;
    }
    render(
      <NavigationProvider>
        <NavState />
        <ToggleSidebar />
        <WebPanePanel sessionId="s1" isActive onStop={vi.fn()} />
      </NavigationProvider>,
      { wrapper: IntlTestWrapper }
    );
    act(() => paneStore.set('open'));
    fireEvent.click(screen.getByText('toggle'));
    fireEvent.click(screen.getByText('toggle'));
    expect(screen.getByTestId('nav-state')).toHaveTextContent('collapsed');

    await act(async () => paneStore.set('closed'));
    expect(screen.getByTestId('nav-state')).toHaveTextContent('collapsed');
    expect(localStorage.getItem('navigation_expanded')).toBe('false');
  });

  it('folds and restores the sidebar under StrictMode, which runs effects twice', async () => {
    act(() => paneStore.set('closed'));
    render(
      <StrictMode>
        <NavigationProvider>
          <NavState />
          <WebPanePanel sessionId="s1" isActive onStop={vi.fn()} />
        </NavigationProvider>
      </StrictMode>,
      { wrapper: IntlTestWrapper }
    );
    await act(async () => paneStore.set('open'));
    expect(screen.getByTestId('nav-state')).toHaveTextContent('collapsed');
    await act(async () => paneStore.set('closed'));
    expect(screen.getByTestId('nav-state')).toHaveTextContent('expanded');
  });

  it('shows the address and goes where the user types, as the user', () => {
    render(<WebPanePanel sessionId="s1" isActive onStop={() => {}} />, {
      wrapper: IntlTestWrapper,
    });
    const address = screen.getByTestId('web-pane-address') as HTMLInputElement;
    expect(address.value).toBe('https://tale.fyi/read/1');

    fireEvent.change(address, { target: { value: 'amtrak.com' } });
    fireEvent.keyDown(address, { key: 'Enter' });

    expect(openWebPaneByUser).toHaveBeenCalledWith('s1', 'https://amtrak.com/');
  });

  it("goes nowhere, and says so, for an address that isn't a web page", () => {
    render(<WebPanePanel sessionId="s1" isActive onStop={() => {}} />, {
      wrapper: IntlTestWrapper,
    });
    const address = screen.getByTestId('web-pane-address');

    fireEvent.change(address, { target: { value: 'javascript:alert(1)' } });
    fireEvent.keyDown(address, { key: 'Enter' });

    expect(openWebPaneByUser).not.toHaveBeenCalled();
    expect(address.getAttribute('aria-invalid')).toBe('true');
  });

  it('puts the address back when the user presses Escape', () => {
    render(<WebPanePanel sessionId="s1" isActive onStop={() => {}} />, {
      wrapper: IntlTestWrapper,
    });
    const address = screen.getByTestId('web-pane-address') as HTMLInputElement;

    fireEvent.change(address, { target: { value: 'amtrak' } });
    fireEvent.keyDown(address, { key: 'Escape' });

    expect(address.value).toBe('https://tale.fyi/read/1');
    expect(address.getAttribute('aria-invalid')).not.toBe('true');
  });

  it('opens empty with the address field focused, and nothing to go back to or reload', () => {
    act(() => paneStore.set('blank'));
    render(<WebPanePanel sessionId="s1" isActive onStop={() => {}} />, {
      wrapper: IntlTestWrapper,
    });

    const address = screen.getByTestId('web-pane-address') as HTMLInputElement;
    expect(address.value).toBe('');
    expect(document.activeElement).toBe(address);
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeDisabled();
  });

  it('shows that the page is loading, and stops when it has', () => {
    render(<WebPanePanel sessionId="s1" isActive onStop={() => {}} />, {
      wrapper: IntlTestWrapper,
    });
    expect(screen.queryByTestId('web-pane-loading')).toBeNull();

    act(() => paneStore.set('loading'));
    expect(screen.getByTestId('web-pane-loading')).toBeTruthy();

    act(() => paneStore.set('open'));
    expect(screen.queryByTestId('web-pane-loading')).toBeNull();
  });
});

describe('a question waiting in the chat', () => {
  it('points from the pane to the question in the chat, instead of asking over the page', async () => {
    const pageGrants = await import('../../acp/pageGrants');
    pageGrants.resetPageGrantsForTests();
    paneStore.reset();
    pageGrants.noteUngrantedOffer('s1', 'https://tale.fyi');
    render(<WebPanePanel sessionId="s1" isActive onStop={vi.fn()} />, { wrapper: IntlTestWrapper });
    expect(screen.getByTestId('web-pane-question-pointer')).toHaveAccessibleName(
      'Answer in the chat'
    );
    expect(screen.queryByText(/offers tools to the agent/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Always' })).toBeNull();

    act(() => pageGrants.dismissOffer('s1'));
    expect(screen.queryByTestId('web-pane-question-pointer')).toBeNull();
  });

  it("brings this chat's question into view and focuses it, not another chat's", async () => {
    const pageGrants = await import('../../acp/pageGrants');
    const { PendingQuestions } = await import('../PendingQuestions/PendingQuestions');
    pageGrants.resetPageGrantsForTests();
    paneStore.reset();
    pageGrants.noteUngrantedOffer('s1', 'https://tale.fyi');
    pageGrants.noteUngrantedOffer('s2', 'https://other.example');
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    render(
      <>
        <PendingQuestions sessionId="s2" />
        <PendingQuestions sessionId="s1" />
        <WebPanePanel sessionId="s1" isActive onStop={vi.fn()} />
      </>,
      { wrapper: IntlTestWrapper }
    );
    fireEvent.click(screen.getByTestId('web-pane-question-pointer'));
    const mine = document.querySelector('[data-pending-questions="s1"]')!;
    expect(scrolled).toEqual([mine]);
    expect(mine).toContainElement(document.activeElement as HTMLElement);
  });
});

describe('the frame that shows the agent may drive the pane', () => {
  const frame = () => screen.getByTestId('web-pane-frame');

  beforeEach(async () => {
    const levels = await import('../../acp/siteLevels');
    levels.resetSiteLevelsForTests();
    paneControl.resetPaneControlForTests();
    paneStore.reset();
    localStorage.clear();
    act(() => paneStore.set('open'));
  });

  it('is off while no turn the user started is running', () => {
    render(<WebPanePanel sessionId="s1" isActive onStop={vi.fn()} />, { wrapper: IntlTestWrapper });
    expect(frame()).toHaveAttribute('data-agent-driving', 'false');
  });

  it('shows while the agent may drive the pane, and goes when the user takes it', () => {
    render(<WebPanePanel sessionId="s1" isActive onStop={vi.fn()} />, { wrapper: IntlTestWrapper });
    act(() => paneControl.letAgentDrivePane('s1', 'turn'));
    expect(frame()).toHaveAttribute('data-agent-driving', 'true');

    act(() =>
      paneControl.takePaneFromAgent('s1', { kind: 'click', url: 'https://tale.fyi/read/1', at: 0 })
    );
    expect(frame()).toHaveAttribute('data-agent-driving', 'false');
  });

  it('goes when the turn ends', () => {
    render(<WebPanePanel sessionId="s1" isActive onStop={vi.fn()} />, { wrapper: IntlTestWrapper });
    act(() => paneControl.letAgentDrivePane('s1', 'turn'));
    act(() => paneControl.endAgentTurnOnPane('s1'));
    expect(frame()).toHaveAttribute('data-agent-driving', 'false');
  });

  it.each([1, 2] as const)(
    "doesn't show at level %i, where the agent only shows or points",
    async (ceiling) => {
      const levels = await import('../../acp/siteLevels');
      levels.setOriginPrefs('https://tale.fyi', { ceiling, askBeforeRaising: true });
      render(<WebPanePanel sessionId="s1" isActive onStop={vi.fn()} />, {
        wrapper: IntlTestWrapper,
      });
      act(() => paneControl.letAgentDrivePane('s1', 'turn'));
      expect(frame()).toHaveAttribute('data-agent-driving', 'false');
    }
  );

  it('follows the level as the user changes it', async () => {
    const levels = await import('../../acp/siteLevels');
    render(<WebPanePanel sessionId="s1" isActive onStop={vi.fn()} />, { wrapper: IntlTestWrapper });
    act(() => paneControl.letAgentDrivePane('s1', 'turn'));
    act(() => levels.setOriginPrefs('https://tale.fyi', { ceiling: 1, askBeforeRaising: true }));
    expect(frame()).toHaveAttribute('data-agent-driving', 'false');
  });

  it("doesn't show on a blank pane", () => {
    act(() => paneStore.set('blank'));
    render(<WebPanePanel sessionId="s1" isActive onStop={vi.fn()} />, { wrapper: IntlTestWrapper });
    act(() => paneControl.letAgentDrivePane('s1', 'turn'));
    expect(frame()).toHaveAttribute('data-agent-driving', 'false');
  });

  it('follows the pane to a site where the agent only shows the way', async () => {
    const levels = await import('../../acp/siteLevels');
    levels.setOriginPrefs('https://elsewhere.example', { ceiling: 1, askBeforeRaising: true });
    render(<WebPanePanel sessionId="s1" isActive onStop={vi.fn()} />, { wrapper: IntlTestWrapper });
    act(() => paneControl.letAgentDrivePane('s1', 'turn'));
    expect(frame()).toHaveAttribute('data-agent-driving', 'true');

    act(() => paneStore.set('elsewhere'));
    expect(frame()).toHaveAttribute('data-agent-driving', 'false');
  });
});

describe('handing the pane back after the user took it', () => {
  const scroll = { kind: 'scroll' as const, url: 'https://tale.fyi/read/1', at: 0 };
  const pill = () => screen.queryByTestId('web-pane-hand-back');

  beforeEach(async () => {
    const levels = await import('../../acp/siteLevels');
    levels.resetSiteLevelsForTests();
    paneControl.resetPaneControlForTests();
    paneStore.reset();
    localStorage.clear();
    vi.mocked(handPaneBackToAgent).mockClear();
    act(() => paneStore.set('open'));
  });

  function renderPanel() {
    render(<WebPanePanel sessionId="s1" isActive onStop={vi.fn()} />, { wrapper: IntlTestWrapper });
  }

  it('offers it quietly in the toolbar once the user takes the pane mid-turn', () => {
    renderPanel();
    act(() => paneControl.letAgentDrivePane('s1', 'turn'));
    expect(pill()).not.toBeInTheDocument();

    act(() => paneControl.takePaneFromAgent('s1', scroll));
    expect(pill()).toBeInTheDocument();
    expect(pill()).toHaveTextContent(/you took over/i);
    expect(screen.getByRole('button', { name: /hand back/i })).toBeInTheDocument();
  });

  it('hands the pane back when the user asks', () => {
    renderPanel();
    act(() => paneControl.letAgentDrivePane('s1', 'turn'));
    act(() => paneControl.takePaneFromAgent('s1', scroll));

    fireEvent.click(screen.getByRole('button', { name: /hand back/i }));
    expect(handPaneBackToAgent).toHaveBeenCalledWith('s1');
  });

  it('fades out when the turn ends, and can no longer be pressed while it does', () => {
    vi.useFakeTimers();
    try {
      renderPanel();
      act(() => paneControl.letAgentDrivePane('s1', 'turn'));
      act(() => paneControl.takePaneFromAgent('s1', scroll));
      act(() => paneControl.endAgentTurnOnPane('s1'));

      expect(pill()).toHaveClass('animate-out', 'fade-out', 'fill-mode-forwards');
      expect(pill()).toHaveAttribute('aria-hidden', 'true');
      expect(pill()?.querySelector('button')).toBeDisabled();

      act(() => vi.advanceTimersByTime(500));
      expect(pill()).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('fades out after the user hands the pane back', () => {
    vi.useFakeTimers();
    try {
      renderPanel();
      act(() => paneControl.letAgentDrivePane('s1', 'turn'));
      act(() => paneControl.takePaneFromAgent('s1', scroll));
      expect(pill()).toHaveClass('animate-in', 'fade-in', 'duration-500');

      act(() => paneControl.letAgentDrivePane('s1', 'handBack'));
      expect(pill()).toHaveClass('animate-out', 'fade-out', 'fill-mode-forwards');
      act(() => vi.advanceTimersByTime(500));
      expect(pill()).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("isn't offered when the user browses between turns", () => {
    renderPanel();
    act(() => paneControl.takePaneFromAgent('s1', scroll));
    expect(pill()).not.toBeInTheDocument();
  });

  it.each([1, 2] as const)(
    "isn't offered at level %i, where the agent doesn't drive",
    async (ceiling) => {
      const levels = await import('../../acp/siteLevels');
      levels.setOriginPrefs('https://tale.fyi', { ceiling, askBeforeRaising: true });
      renderPanel();
      act(() => paneControl.letAgentDrivePane('s1', 'turn'));
      act(() => paneControl.takePaneFromAgent('s1', scroll));
      expect(pill()).not.toBeInTheDocument();
    }
  );
});
