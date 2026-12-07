import { createContext, useContext, type MouseEvent, type ReactNode } from 'react';
import { openWebPaneByUser } from '../../acp/webPane';

// The chat whose web pane a link in its messages opens in. Outside a chat
// (announcements, recipe dialogs) there is none, and links go to the system.
const WebPaneLinkSession = createContext<string | null>(null);

export function WebPaneLinks({
  sessionId,
  children,
}: {
  sessionId: string | null;
  children: ReactNode;
}) {
  return <WebPaneLinkSession.Provider value={sessionId}>{children}</WebPaneLinkSession.Provider>;
}

const isWebUrl = (href: string) => {
  try {
    const { protocol } = new URL(href);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
};

/**
 * Opens a clicked web link in the chat's web pane, and says whether it did.
 * A modifier click (Cmd, Ctrl or Shift) leaves it for the system browser, as
 * does any link that isn't a web page.
 */
export function useOpenLinkInWebPane(): (href: string, event: MouseEvent) => boolean {
  const sessionId = useContext(WebPaneLinkSession);
  return (href, event) => {
    if (!sessionId || event.metaKey || event.ctrlKey || event.shiftKey || !isWebUrl(href)) {
      return false;
    }
    void openWebPaneByUser(sessionId, href);
    return true;
  };
}
