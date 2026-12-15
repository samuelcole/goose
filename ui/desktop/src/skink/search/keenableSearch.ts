// Web search without Otari: Keenable's free public endpoint, which needs no
// key. It logs each query with the app's name, and allows 1,000 searches an
// hour per IP address. Skink uses it only when it isn't signed in to Otari.
import {
  NO_QUERY,
  SEARCH_TIMEOUT_MS,
  searchQuery,
  searchResponse,
  type Fetch,
  type WebSearchOutcome,
  type WebSearchRequest,
} from './otariSearch';

export const KEENABLE_SEARCH_URL = 'https://api.keenable.ai/v1/search/public';

export async function searchWithKeenable(
  request: WebSearchRequest,
  fetch: Fetch = globalThis.fetch
): Promise<WebSearchOutcome> {
  const asked = searchQuery(request);
  if (!asked) return NO_QUERY;
  let response: Response;
  try {
    response = await fetch(KEENABLE_SEARCH_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-keenable-title': 'Skink' },
      body: JSON.stringify({ query: asked.query, max_results: asked.maxResults }),
      signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, reason: 'failed', error: "Couldn't reach Keenable to search." };
  }
  return searchResponse(response, 'Keenable', asked.maxResults, {
    searchTool: 'keenable',
    dateField: 'published_at',
  });
}
