// A site's own MCP server (`site_<host>`, attached by webPane.ts) can return
// an MCP App frame. The frame is the site's code, so it gets less than an
// installed extension's: it shows only while that site's server is attached
// and the site holds its expose grant, it calls only its own server's tools
// (through the relay, so the level gate applies, with a receipt for each),
// its messages become a draft the user sends or not, and it can neither
// update the model's context nor offer tools to the agent.
// Maintainer's decision, 2026-12-11.
import { useMemo, useSyncExternalStore } from 'react';
import { AppEvents } from '../constants/events';
import { extensionKeyFor } from './extensionKey';
import { hasGrant, subscribeToGrants } from './pageGrants';
import { getSiteServer, subscribeToWebPanes } from './webPane';

export type FrameOwner =
  { kind: 'installed' } | { kind: 'site'; site: string; origin: string | null };

const SITE_PREFIX = 'site_';

/**
 * Whose frame this is. Any extension whose key starts with `site_` counts as
 * a site's, even when no such server is attached now (an old chat, or after
 * the pane moved on), so it never gets an installed extension's reach.
 */
export function frameOwner(
  sessionId: string | null | undefined,
  extensionName: string
): FrameOwner {
  const key = extensionKeyFor(extensionName);
  if (!key.startsWith(SITE_PREFIX)) return { kind: 'installed' };
  const site = extensionName.slice(SITE_PREFIX.length) || extensionName;
  const server = sessionId ? getSiteServer(sessionId) : undefined;
  const live = !!sessionId && server?.key === key && hasGrant(sessionId, server.origin);
  return { kind: 'site', site, origin: live && server ? server.origin : null };
}

function subscribe(listener: () => void): () => void {
  const offGrants = subscribeToGrants(listener);
  const offPanes = subscribeToWebPanes(listener);
  return () => {
    offGrants();
    offPanes();
  };
}

export function useFrameOwner(
  sessionId: string | null | undefined,
  extensionName: string
): FrameOwner {
  const snapshot = useSyncExternalStore(subscribe, () =>
    JSON.stringify(frameOwner(sessionId, extensionName))
  );
  return useMemo(() => JSON.parse(snapshot) as FrameOwner, [snapshot]);
}

export interface ChatDraft {
  sessionId: string;
  text: string;
}

/** Puts text in the chat box of `sessionId` for the user to send or not. */
export function suggestChatDraft(sessionId: string, text: string): void {
  window.dispatchEvent(
    new CustomEvent<ChatDraft>(AppEvents.CHAT_DRAFT, { detail: { sessionId, text } })
  );
}
