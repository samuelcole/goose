import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { AppEvents } from '../../constants/events';

const createSession = vi.fn();
const openWebPaneByUser = vi.fn();
vi.mock('../../sessions', () => ({ createSession: (...a: unknown[]) => createSession(...a) }));
vi.mock('../../acp/webPane', () => ({
  openWebPaneByUser: (...a: unknown[]) => openWebPaneByUser(...a),
}));
vi.mock('../../utils/workingDir', () => ({ getEffectiveWorkingDir: async () => '/home/dir' }));

import { useWebLinksFromOtherApps } from './useWebLinksFromOtherApps';

type Listener = (url: string) => void;

describe('useWebLinksFromOtherApps', () => {
  let listener: Listener | undefined;

  beforeEach(() => {
    listener = undefined;
    createSession.mockResolvedValue({ id: 'new-session' });
    openWebPaneByUser.mockResolvedValue(true);
    (window.electron as unknown as { onOpenWebLink: unknown }).onOpenWebLink = vi.fn(
      (cb: Listener) => {
        listener = cb;
        return () => {
          listener = undefined;
        };
      }
    );
  });

  afterEach(() => {
    vi.clearAllMocks();
    delete (window.electron as unknown as { onOpenWebLink?: unknown }).onOpenWebLink;
  });

  it('starts a new chat with the page in its web pane', async () => {
    const navigate = vi.fn();
    const added = vi.fn();
    window.addEventListener(AppEvents.ADD_ACTIVE_SESSION, added);
    renderHook(() => useWebLinksFromOtherApps(navigate, []));

    listener!('https://example.com/from-mail');

    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(createSession).toHaveBeenCalledWith('/home/dir', { allExtensions: [] });
    expect(openWebPaneByUser).toHaveBeenCalledWith('new-session', 'https://example.com/from-mail');
    expect(navigate).toHaveBeenCalledWith('/pair?resumeSessionId=new-session');
    expect((added.mock.calls[0][0] as CustomEvent).detail).toEqual({ sessionId: 'new-session' });
    window.removeEventListener(AppEvents.ADD_ACTIVE_SESSION, added);
  });

  it('starts nothing for a link that is not a web page', async () => {
    const navigate = vi.fn();
    renderHook(() => useWebLinksFromOtherApps(navigate, []));

    listener!('file:///etc/passwd');

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(createSession).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('stops listening when unmounted', () => {
    const { unmount } = renderHook(() => useWebLinksFromOtherApps(vi.fn(), []));
    unmount();
    expect(listener).toBeUndefined();
  });
});
