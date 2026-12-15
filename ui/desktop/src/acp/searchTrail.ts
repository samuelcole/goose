// What a chat searched for, and what it did with the results: which page it
// opened from which search and rank, and whether it pointed at that page
// (status 'cited', shown to the user), only opened it (status 'opened'), or
// never reached it (status 'failed'). Kept in this renderer's own storage,
// like savedWebPanes.ts, never sent to goose or anywhere else, and forgotten
// with the chat (acpDeleteSession).
//
// A page is linked to a search by its address: the model is never asked to
// name the search it came from, so pointing and opening need no change, and
// nothing here depends on the model saying anything it doesn't already say.
//
// Each search and page is also tagged with the id of the user message whose
// turn produced it (searchTrailForTurn), so the research-journey view under
// one answer shows only what that answer's own turn did, not the whole
// chat's history.
import type { WebSearchRequest, WebSearchResponse } from '../skink/search/otariSearch';

export interface SearchTrailResult {
  rank: number;
  title: string;
  url: string;
  snippet: string;
  date?: string;
}

export interface SearchTrailEntry {
  searchId: string;
  query: string;
  searchTool?: string;
  results: SearchTrailResult[];
  turnId?: string;
}

export type SearchTrailPageStatus = 'opened' | 'cited' | 'failed';

/** Plain-word reasons a page never showed: a sign-in or bot wall, or the site answered an error. */
export type SearchTrailFailureReason = 'blocked' | 'not found';

export interface SearchTrailPage {
  // The address as the search gave it.
  url: string;
  // Where the pane landed, when a redirect took it somewhere else.
  landedUrl?: string;
  searchId: string;
  rank: number;
  status: SearchTrailPageStatus;
  // Set only when status is 'failed'.
  reason?: SearchTrailFailureReason;
  // The literal text the agent pointed at, only when it pointed by exact
  // text. A ref is never kept here: refs are for the tools, never the user.
  quotedText?: string;
  turnId?: string;
}

export interface SearchTrail {
  searches: SearchTrailEntry[];
  pages: SearchTrailPage[];
}

const STORAGE_KEY = 'skink.searchTrail';
const MAX_SEARCHES = 20;
const MAX_PAGES = 60;
const EMPTY: SearchTrail = { searches: [], pages: [] };

// The user message id of the turn each session is currently running, if any.
// Tags new trail entries so a later render can show just one turn's work.
const currentTurnBySession = new Map<string, string>();

export function startSearchTrailTurn(sessionId: string, turnId: string): void {
  currentTurnBySession.set(sessionId, turnId);
}

export function endSearchTrailTurn(sessionId: string): void {
  currentTurnBySession.delete(sessionId);
}

function isSearchTrail(value: unknown): value is SearchTrail {
  return (
    !!value &&
    typeof value === 'object' &&
    Array.isArray((value as SearchTrail).searches) &&
    Array.isArray((value as SearchTrail).pages)
  );
}

function readAll(): Record<string, SearchTrail> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(
        (entry): entry is [string, SearchTrail] => isSearchTrail(entry[1])
      )
    );
  } catch {
    return {};
  }
}

function writeAll(all: Record<string, SearchTrail>): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
}

/** The record for one chat: every search it ran, and every page it reached from one. */
export function searchTrailFor(sessionId: string): SearchTrail {
  return readAll()[sessionId] ?? EMPTY;
}

/** Just the slice of one chat's trail that one turn (one user message's id) produced. */
export function searchTrailForTurn(sessionId: string, turnId: string): SearchTrail {
  const trail = searchTrailFor(sessionId);
  return {
    searches: trail.searches.filter((s) => s.turnId === turnId),
    pages: trail.pages.filter((p) => p.turnId === turnId),
  };
}

/** A search the agent ran. Only fields the provider actually gave are kept: never invented. */
export function recordSearch(
  sessionId: string,
  request: WebSearchRequest,
  response: WebSearchResponse
): void {
  const all = readAll();
  const trail = all[sessionId] ?? { searches: [], pages: [] };
  const turnId = currentTurnBySession.get(sessionId);
  trail.searches = [
    ...trail.searches,
    {
      searchId: response.searchId,
      query: request.query,
      searchTool: response.search_tool,
      results: response.results.map((r) => ({
        rank: r.rank,
        title: r.title,
        url: r.url,
        snippet: r.snippet,
        ...(r.date !== undefined ? { date: r.date } : {}),
      })),
      ...(turnId !== undefined ? { turnId } : {}),
    },
  ].slice(-MAX_SEARCHES);
  all[sessionId] = trail;
  writeAll(all);
}

/**
 * Finds the most recent search whose results named either address, and
 * whether a page there is already recorded. Shared by notePageOpened and
 * notePageFailed, which only differ in the page they record once linked.
 */
function linkToSearch(
  trail: SearchTrail,
  requestedUrl: string,
  landedUrl: string
): { url: string; rank: number; searchId: string } | null {
  for (let i = trail.searches.length - 1; i >= 0; i--) {
    const results = trail.searches[i].results;
    const hit =
      results.find((r) => r.url === requestedUrl) ?? results.find((r) => r.url === landedUrl);
    if (!hit) continue;
    return { url: hit.url, rank: hit.rank, searchId: trail.searches[i].searchId };
  }
  return null;
}

/**
 * A page the agent opened, by the address it asked for and the one the pane
 * landed on (a redirect can add `www.` or a trailing slash). Linked to the
 * most recent search whose results named either address; a page the agent
 * reached some other way (a typed address, a link on another page) is never
 * recorded, since it didn't come from a search.
 */
export function notePageOpened(
  sessionId: string,
  requestedUrl: string,
  landedUrl = requestedUrl
): void {
  const all = readAll();
  const trail = all[sessionId];
  if (!trail) return;
  const link = linkToSearch(trail, requestedUrl, landedUrl);
  if (!link) return;
  if (trail.pages.some((p) => p.url === link.url && p.searchId === link.searchId)) return;
  const turnId = currentTurnBySession.get(sessionId);
  const page: SearchTrailPage = {
    url: link.url,
    ...(landedUrl !== link.url ? { landedUrl } : {}),
    searchId: link.searchId,
    rank: link.rank,
    status: 'opened',
    ...(turnId !== undefined ? { turnId } : {}),
  };
  trail.pages = [...trail.pages, page].slice(-MAX_PAGES);
  all[sessionId] = trail;
  writeAll(all);
}

/**
 * A page the agent opened from a search but that never showed: a sign-in or
 * bot wall ('blocked'), or the site answered an error ('not found'). Linked
 * the same way as a successful open, so the journey view can show it as a
 * dead end under the search that led there.
 */
export function notePageFailed(
  sessionId: string,
  requestedUrl: string,
  landedUrl: string,
  reason: SearchTrailFailureReason
): void {
  const all = readAll();
  const trail = all[sessionId];
  if (!trail) return;
  const link = linkToSearch(trail, requestedUrl, landedUrl);
  if (!link) return;
  if (trail.pages.some((p) => p.url === link.url && p.searchId === link.searchId)) return;
  const turnId = currentTurnBySession.get(sessionId);
  const page: SearchTrailPage = {
    url: link.url,
    ...(landedUrl !== link.url ? { landedUrl } : {}),
    searchId: link.searchId,
    rank: link.rank,
    status: 'failed',
    reason,
    ...(turnId !== undefined ? { turnId } : {}),
  };
  trail.pages = [...trail.pages, page].slice(-MAX_PAGES);
  all[sessionId] = trail;
  writeAll(all);
}

/**
 * The agent pointed at the page the pane shows: cited, not only opened. The
 * latest page opened at that address is the one pointed at, so when two
 * searches offered the same address, the later open is cited. A page never
 * linked to a search (notePageOpened found no match) stays unrecorded, and a
 * page already recorded as a dead end (notePageFailed) stays one: a stray
 * point against a bot-check or error page it technically rendered mustn't
 * contradict the reason already shown for it. quotedText is kept only when
 * the point used the literal passage, never a ref: a ref is for the tools,
 * never the user.
 */
export function notePagePointed(sessionId: string, url: string, quotedText?: string): void {
  const all = readAll();
  const trail = all[sessionId];
  if (!trail) return;
  let index = trail.pages.length - 1;
  while (index >= 0 && (trail.pages[index].landedUrl ?? trail.pages[index].url) !== url) index--;
  if (index < 0 || trail.pages[index].status !== 'opened') return;
  trail.pages = trail.pages.map((p, i) =>
    i === index
      ? { ...p, status: 'cited' as const, ...(quotedText !== undefined ? { quotedText } : {}) }
      : p
  );
  all[sessionId] = trail;
  writeAll(all);
}

/** Deletes a chat's whole trail. Called when the chat itself is deleted. */
export function forgetSearchTrail(sessionId: string): void {
  const all = readAll();
  if (!(sessionId in all)) return;
  delete all[sessionId];
  writeAll(all);
}
