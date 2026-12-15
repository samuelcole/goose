// What a chat searched for, and what it did with the results: which page it
// opened from which search and rank, and whether it pointed at that page
// (status 'cited', shown to the user) or only opened it (status 'opened'). Kept
// in this renderer's own storage, like savedWebPanes.ts, never sent to goose
// or anywhere else, and forgotten with the chat (acpDeleteSession).
//
// A page is linked to a search by its address: the model is never asked to
// name the search it came from, so pointing and opening need no change, and
// nothing here depends on the model saying anything it doesn't already say.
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
}

export type SearchTrailPageStatus = 'opened' | 'cited';

export interface SearchTrailPage {
  // The address as the search gave it.
  url: string;
  // Where the pane landed, when a redirect took it somewhere else.
  landedUrl?: string;
  searchId: string;
  rank: number;
  status: SearchTrailPageStatus;
}

export interface SearchTrail {
  searches: SearchTrailEntry[];
  pages: SearchTrailPage[];
}

const STORAGE_KEY = 'skink.searchTrail';
const MAX_SEARCHES = 20;
const MAX_PAGES = 60;
const EMPTY: SearchTrail = { searches: [], pages: [] };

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

/** A search the agent ran. Only fields the provider actually gave are kept: never invented. */
export function recordSearch(
  sessionId: string,
  request: WebSearchRequest,
  response: WebSearchResponse
): void {
  const all = readAll();
  const trail = all[sessionId] ?? { searches: [], pages: [] };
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
    },
  ].slice(-MAX_SEARCHES);
  all[sessionId] = trail;
  writeAll(all);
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
  for (let i = trail.searches.length - 1; i >= 0; i--) {
    const results = trail.searches[i].results;
    const hit =
      results.find((r) => r.url === requestedUrl) ?? results.find((r) => r.url === landedUrl);
    if (!hit) continue;
    const searchId = trail.searches[i].searchId;
    if (trail.pages.some((p) => p.url === hit.url && p.searchId === searchId)) return;
    const page: SearchTrailPage = {
      url: hit.url,
      ...(landedUrl !== hit.url ? { landedUrl } : {}),
      searchId,
      rank: hit.rank,
      status: 'opened',
    };
    trail.pages = [...trail.pages, page].slice(-MAX_PAGES);
    all[sessionId] = trail;
    writeAll(all);
    return;
  }
}

/**
 * The agent pointed at the page the pane shows: cited, not only opened. The
 * latest page opened at that address is the one pointed at, so when two
 * searches offered the same address, the later open is cited. A page never
 * linked to a search (notePageOpened found no match) stays unrecorded.
 */
export function notePagePointed(sessionId: string, url: string): void {
  const all = readAll();
  const trail = all[sessionId];
  if (!trail) return;
  let index = trail.pages.length - 1;
  while (index >= 0 && (trail.pages[index].landedUrl ?? trail.pages[index].url) !== url) index--;
  if (index < 0 || trail.pages[index].status === 'cited') return;
  trail.pages = trail.pages.map((p, i) => (i === index ? { ...p, status: 'cited' as const } : p));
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
