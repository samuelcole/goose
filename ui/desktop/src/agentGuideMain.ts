// A site's own guides for agents: /.well-known/agent-guide.json
// (webmachinelearning/webmcp#340) and /llms.txt (llmstxt.org). Fetched once
// when the web pane first opens a page on a site; a page llms.txt links to is
// fetched when the agent asks for it, on the same site only. Main fetches it because the renderer's origin can't read
// another site's files. The request carries no cookies and follows no
// redirects, so it says nothing about the user beyond what any request does;
// what it returns is untrusted text, checked in acp/agentMaps.ts.
import { ipcMain } from 'electron';

export const MAX_GUIDE_BYTES = 64 * 1024;
// llms.txt and the pages it links to are read whole, and split for the agent
// rather than cut (acp/agentMaps.ts splitGuide). Big docs sites' run past 64 KB.
export const MAX_SITE_TEXT_BYTES = 1024 * 1024;
const TIMEOUT_MS = 4000;

// Each file's last copy and ETag, so asking again costs a "not modified"
// reply when it hasn't changed.
const copies = new Map<string, { etag: string; text: string }>();
const MAX_COPIES = 200;

function keepCopy(url: string, etag: string | null, text: string): void {
  if (!etag) return;
  copies.delete(url);
  copies.set(url, { etag, text });
  for (const oldest of copies.keys()) {
    if (copies.size <= MAX_COPIES) break;
    copies.delete(oldest);
  }
}

type FetchLike = (url: string, init: Parameters<typeof fetch>[1]) => Promise<Response>;

// A site without the file usually answers every path with its HTML app, so
// only the expected type counts as an answer.
async function fetchSiteFile(
  origin: string,
  path: string,
  accept: string,
  typeOk: RegExp,
  fetchImpl: FetchLike,
  maxBytes = MAX_GUIDE_BYTES
): Promise<string | null> {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== origin) return null;
  try {
    const url = `${origin}${path}`;
    const copy = copies.get(url);
    const response = await fetchImpl(url, {
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { accept, ...(copy ? { 'if-none-match': copy.etag } : {}) },
    });
    if (response.status === 304 && copy) return copy.text;
    if (!response.ok) return null;
    if (!typeOk.test(response.headers.get('content-type') ?? '')) return null;
    if (Number(response.headers.get('content-length') ?? 0) > maxBytes) return null;
    // Stop reading at the cap rather than buffering whatever the site sends.
    const reader = response.body?.getReader();
    if (!reader) return null;
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    const text = new TextDecoder().decode(Buffer.concat(chunks));
    keepCopy(url, response.headers.get('etag'), text);
    return text;
  } catch {
    return null;
  }
}

export function fetchAgentGuide(origin: string, fetchImpl: FetchLike = fetch) {
  return fetchSiteFile(
    origin,
    '/.well-known/agent-guide.json',
    'application/json',
    /json/i,
    fetchImpl
  );
}

export function fetchLlmsTxt(origin: string, fetchImpl: FetchLike = fetch) {
  return fetchSiteFile(
    origin,
    '/llms.txt',
    'text/markdown, text/plain',
    /^\s*text\/(plain|markdown|x-markdown)\b/i,
    fetchImpl,
    MAX_SITE_TEXT_BYTES
  );
}

/** A page a site's llms.txt links to, loaded as text, and only on the site's own origin. */
export function fetchGuidePage(origin: string, url: string, fetchImpl: FetchLike = fetch) {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return Promise.resolve(null);
  }
  if (target.origin !== origin) return Promise.resolve(null);
  return fetchSiteFile(
    origin,
    `${target.pathname}${target.search}`,
    'text/markdown, text/plain',
    /^\s*text\/(plain|markdown|x-markdown)\b/i,
    fetchImpl,
    MAX_SITE_TEXT_BYTES
  );
}

export function registerAgentGuideIpc(): void {
  ipcMain.handle('agent-maps:fetch-guide-page', (_event, origin: unknown, url: unknown) =>
    typeof origin === 'string' && typeof url === 'string' ? fetchGuidePage(origin, url) : null
  );
  ipcMain.handle('agent-maps:fetch-guide', (_event, origin: string) =>
    fetchAgentGuide(typeof origin === 'string' ? origin : '')
  );
  ipcMain.handle('agent-maps:fetch-llms-txt', (_event, origin: string) =>
    fetchLlmsTxt(typeof origin === 'string' ? origin : '')
  );
}
