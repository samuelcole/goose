// The agent's web search, in Otari's search shape (mozilla-ai/otari,
// `SearchRequest` and `SearchResponse` in src/gateway/schemas/tools.py), so a
// search server that speaks it can stand in later. Runs in the main process:
// the Otari key never reaches the renderer or the model.
import { randomBytes } from 'node:crypto';

export interface SearchKey {
  api: string;
  key: string;
}

export interface WebSearchRequest {
  query: string;
  maxResults?: number;
}

export interface WebSearchResult {
  rank: number;
  title: string;
  url: string;
  snippet: string;
  date?: string;
}

export interface WebSearchResponse {
  object: 'search';
  searchId: string;
  search_tool?: string;
  results: WebSearchResult[];
}

export type WebSearchOutcome =
  | { ok: true; response: WebSearchResponse }
  | { ok: false; reason: 'unavailable' | 'refused' | 'busy' | 'failed' | 'invalid'; error: string };

export const MAX_SNIPPET_CHARS = 600;
const MAX_TITLE_CHARS = 200;
const DEFAULT_RESULTS = 5;
const MAX_RESULTS = 10;
const SEARCH_TIMEOUT_MS = 20_000;

type Fetch = (url: string, init: NonNullable<Parameters<typeof fetch>[1]>) => Promise<Response>;

// Answer cards a provider wrote itself, and search engines' click redirects:
// neither is a page the agent can open and cite.
function isSourcePage(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  const host = url.hostname.toLowerCase();
  if (host === 'cards.keenable.ai') return false;
  if (/(^|\.)duckduckgo\.com$/.test(host) && /^\/(l|go)\//.test(url.pathname)) return false;
  if (/(^|\.)google\.[a-z.]+$/.test(host) && url.pathname === '/url') return false;
  if (/(^|\.)bing\.com$/.test(host) && url.pathname.startsWith('/ck/')) return false;
  return true;
}

function clip(text: string, limit: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > limit ? `${flat.slice(0, limit).trimEnd()}…` : flat;
}

function toResults(raw: unknown, limit: number): WebSearchResult[] {
  if (!Array.isArray(raw)) return [];
  const results: WebSearchResult[] = [];
  for (const item of raw) {
    if (results.length === limit) break;
    if (!item || typeof item !== 'object') continue;
    const { title, url, snippet, date } = item as Record<string, unknown>;
    if (typeof url !== 'string' || !isSourcePage(url)) continue;
    const result: WebSearchResult = {
      rank: results.length + 1,
      title: clip(typeof title === 'string' ? title : '', MAX_TITLE_CHARS),
      url,
      snippet: clip(typeof snippet === 'string' ? snippet : '', MAX_SNIPPET_CHARS),
    };
    if (typeof date === 'string' && date.trim()) result.date = date.trim();
    results.push(result);
  }
  return results;
}

const UNAVAILABLE =
  "Web search isn't set up: it needs Skink to be signed in to Otari (Settings, Models).";

export async function searchWithOtari(
  request: WebSearchRequest,
  keys: SearchKey[],
  fetch: Fetch = globalThis.fetch
): Promise<WebSearchOutcome> {
  const query = typeof request.query === 'string' ? request.query.trim() : '';
  if (!query) return { ok: false, reason: 'invalid', error: 'Give a query to search for.' };
  const otari = keys[0];
  if (!otari) return { ok: false, reason: 'unavailable', error: UNAVAILABLE };

  const asked = Number.isInteger(request.maxResults) ? request.maxResults! : DEFAULT_RESULTS;
  const maxResults = Math.min(Math.max(asked, 1), MAX_RESULTS);

  let response: Response;
  try {
    response = await fetch(`${otari.api}/search`, {
      method: 'POST',
      headers: { authorization: `Bearer ${otari.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ query, max_results: maxResults }),
      signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, reason: 'failed', error: "Couldn't reach Otari to search. Try again." };
  }

  // Otari's error text is never passed on: only its status, in plain words.
  if ([401, 402, 403].includes(response.status)) {
    return {
      ok: false,
      reason: 'refused',
      error: `Otari refused the search (${response.status}): the sign-in may have expired, or the account has no search budget left.`,
    };
  }
  if (response.status === 429) {
    return { ok: false, reason: 'busy', error: 'Search is busy. Try again shortly.' };
  }
  if (!response.ok) {
    return { ok: false, reason: 'failed', error: `Otari's search failed (${response.status}).` };
  }

  let body: Record<string, unknown>;
  try {
    body = (await response.json()) as Record<string, unknown>;
  } catch {
    return { ok: false, reason: 'failed', error: "Otari's search sent something unreadable." };
  }
  const searchTool = typeof body.search_tool === 'string' ? body.search_tool : undefined;
  return {
    ok: true,
    response: {
      object: 'search',
      searchId: `s-${randomBytes(4).toString('hex')}`,
      ...(searchTool ? { search_tool: searchTool } : {}),
      results: toResults(body.results, maxResults),
    },
  };
}
