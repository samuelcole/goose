import { useEffect, useRef } from 'react';
import { openWebPaneByUser } from '../../acp/webPane';
import { AppEvents } from '../../constants/events';
import type { FixedExtensionEntry } from '../ConfigContext';
import { createSession } from '../../sessions';
import { getEffectiveWorkingDir } from '../../utils/workingDir';

function isWebLink(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

// A link from another app, with Skink as the default browser, starts a new
// chat with the page in its web pane. It is the user's own navigation, so the
// pane opens through the user's channel.
export function useWebLinksFromOtherApps(
  navigate: (to: string) => void,
  extensions: FixedExtensionEntry[]
): void {
  const latest = useRef({ navigate, extensions });
  latest.current = { navigate, extensions };

  useEffect(() => {
    return window.electron.onOpenWebLink(async (url) => {
      if (!isWebLink(url)) return;
      try {
        const { navigate, extensions } = latest.current;
        const session = await createSession(await getEffectiveWorkingDir(), {
          allExtensions: extensions,
        });
        void openWebPaneByUser(session.id, url);
        window.dispatchEvent(new CustomEvent(AppEvents.SESSION_CREATED));
        window.dispatchEvent(
          new CustomEvent(AppEvents.ADD_ACTIVE_SESSION, { detail: { sessionId: session.id } })
        );
        navigate(`/pair?${new URLSearchParams({ resumeSessionId: session.id })}`);
      } catch (error) {
        console.error('Failed to open a link from another app:', error);
      }
    });
  }, []);
}
