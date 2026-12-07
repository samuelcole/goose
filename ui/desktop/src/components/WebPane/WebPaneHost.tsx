import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import type { WebviewTag } from 'electron';
import { getOpenWebPaneIds, noteWebPaneGuest, subscribeToWebPanes } from '../../acp/webPane';

// Must match WEB_PANE_PARTITION in webPaneMain.ts, which refuses any other.
const PARTITION = 'persist:goose-web';

// Where each chat's panel wants its page. The panel can unmount and remount
// (going to Settings and back), but moving or remounting a <webview> reloads
// its page, so the pages live here, in one host that never moves, and follow
// their panel's slot.
const slots = new Map<string, HTMLElement>();
const slotListeners = new Set<() => void>();

export function setWebPaneSlot(sessionId: string, element: HTMLElement | null): void {
  if (element) slots.set(sessionId, element);
  else if (slots.get(sessionId)) slots.delete(sessionId);
  for (const listener of slotListeners) listener();
}

function subscribeToSlots(listener: () => void): () => void {
  slotListeners.add(listener);
  return () => {
    slotListeners.delete(listener);
  };
}

interface Placement {
  top: number;
  left: number;
  width: number;
  height: number;
}

const samePlacement = (a: Placement | null, b: Placement) =>
  a !== null &&
  a.top === b.top &&
  a.left === b.left &&
  a.width === b.width &&
  a.height === b.height;

// A hidden page keeps its last size, so it doesn't reflow (and lose its place)
// every time its chat is switched away from.
function usePlacement(sessionId: string): { placement: Placement | null; visible: boolean } {
  const slot = useSyncExternalStore(subscribeToSlots, () => slots.get(sessionId));
  const [placement, setPlacement] = useState<Placement | null>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!slot) {
      setVisible(false);
      return;
    }
    const update = () => {
      const { top, left, width, height } = slot.getBoundingClientRect();
      if (width <= 0 || height <= 0) {
        setVisible(false);
        return;
      }
      const next = { top, left, width, height };
      setPlacement((previous) => (samePlacement(previous, next) ? previous : next));
      setVisible(true);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(slot);
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [slot]);
  return { placement, visible };
}

function PanePage({ sessionId }: { sessionId: string }) {
  const ref = useRef<HTMLElement>(null);
  const { placement, visible } = usePlacement(sessionId);

  useEffect(() => {
    const webview = ref.current as WebviewTag | null;
    if (!webview) return;
    const report = () => noteWebPaneGuest(sessionId, webview.getWebContentsId());
    try {
      report();
    } catch {
      // Not attached yet; dom-ready reports it.
    }
    webview.addEventListener('dom-ready', report);
    return () => {
      webview.removeEventListener('dom-ready', report);
      noteWebPaneGuest(sessionId, null);
    };
  }, [sessionId]);

  // Hidden pages stay attached, so they keep their state and keep running.
  // The host comes before the routes, so without a z-index the panel (later in
  // the document, with its own background) paints over the page. 1 lifts it
  // over the layout and keeps it under every dialog, menu, popover and toast.
  const style: CSSProperties = {
    position: 'fixed',
    zIndex: 1,
    ...(placement ?? { top: 0, left: 0, width: 0, height: 0 }),
    visibility: visible ? 'visible' : 'hidden',
  };

  return (
    <webview
      ref={ref}
      src="about:blank"
      // eslint-disable-next-line react/no-unknown-property -- a <webview> attribute
      partition={PARTITION}
      style={style}
      data-testid="web-pane-page"
      data-session-id={sessionId}
    />
  );
}

// Sits in the document like the chat does, so dialogs, menus, tooltips and
// toasts stack over the page with no special handling.
export default function WebPaneHost() {
  const sessionIds = useSyncExternalStore(subscribeToWebPanes, getOpenWebPaneIds);
  return (
    <>
      {sessionIds.map((sessionId) => (
        <PanePage key={sessionId} sessionId={sessionId} />
      ))}
    </>
  );
}
