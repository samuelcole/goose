// The network rules for the agent's own site tools (distro/web-panes.md,
// "Your own site tools"). A tool may reach only the registrable domain
// (eTLD+1, from the Public Suffix List) of the site it belongs to. The host
// checks every request and every redirect here, whatever the tool's code says.
// Kept free of Electron so the rules can be tested on their own.
import { parse } from 'tldts';

export const MAX_SITE_RESPONSE_BYTES = 512 * 1024;
export const MAX_REDIRECTS = 5;
export const SITE_FETCH_TIMEOUT_MS = 15_000;
export const MAX_TOOL_RESULT_CHARS = 20_000;

// Private suffixes count as suffixes, so two people's pages on a shared host
// (one.github.io, two.github.io) are different sites.
function registrableDomain(hostname: string): string | null {
  const parsed = parse(hostname, { allowPrivateDomains: true });
  return parsed.isIp ? null : parsed.domain;
}

function webUrl(value: string, base?: string): URL | null {
  try {
    const url = new URL(value, base);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}

/** Whether `target` is on the same site (eTLD+1) as `siteOrigin`. */
export function sameSite(target: string, siteOrigin: string): boolean {
  const url = webUrl(target);
  const site = webUrl(siteOrigin);
  if (!url || !site) return false;
  if (site.protocol === 'https:' && url.protocol !== 'https:') return false;
  const domain = registrableDomain(site.hostname);
  // An address with no registrable domain (an IP, localhost) is only itself.
  if (!domain) return url.origin === site.origin;
  return registrableDomain(url.hostname) === domain;
}

export function siteName(siteOrigin: string): string {
  const site = webUrl(siteOrigin);
  if (!site) return siteOrigin;
  return registrableDomain(site.hostname) ?? site.host;
}

export interface SiteRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

export type SiteResponse =
  { status: number; contentType: string; text: string } | { error: string; status?: number };

export interface SiteRequestRecord {
  method: string;
  url: string;
  status?: number;
  blocked?: string;
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

// A tool's cookies are the pane's, added by the host; a tool can't set its own.
const DROPPED_HEADERS = new Set(['cookie', 'cookie2', 'host', 'content-length']);

function requestHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    const lower = name.toLowerCase();
    // sec- and proxy- headers are the browser's own; it sets them again.
    if (typeof value !== 'string' || DROPPED_HEADERS.has(lower) || /^(sec|proxy)-/.test(lower))
      continue;
    out[name] = value;
  }
  return out;
}

async function readCapped(response: Response): Promise<string | null> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_SITE_RESPONSE_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(all);
}

/**
 * Sends one request from a site tool, with the pane's cookies, if it stays on
 * the tool's site. Redirects are followed here, one hop at a time, so each
 * hop is checked too.
 */
export async function siteFetch(
  siteOrigin: string,
  request: SiteRequest,
  fetchImpl: FetchLike,
  record: (entry: SiteRequestRecord) => void,
  signal?: AbortSignal
): Promise<SiteResponse> {
  let method = (request.method ?? 'GET').toUpperCase();
  let body = request.body;
  const headers = requestHeaders(request.headers);
  const first = webUrl(request.url, siteOrigin);
  let url = first?.href ?? request.url;
  const site = siteName(siteOrigin);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!sameSite(url, siteOrigin)) {
      const blocked =
        hop === 0
          ? `Blocked: this tool may only reach ${site}.`
          : `Blocked: ${site} redirected to another site, which this tool may not reach.`;
      record({ method, url, blocked });
      return { error: blocked };
    }
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method,
        headers,
        body: method === 'GET' || method === 'HEAD' ? undefined : body,
        redirect: 'manual',
        credentials: 'include',
        signal: signal ?? AbortSignal.timeout(SITE_FETCH_TIMEOUT_MS),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      record({ method, url, blocked: message });
      return { error: `The request to ${site} failed: ${message}` };
    }
    record({ method, url, status: response.status });
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel().catch(() => {});
      url = webUrl(location, url)?.href ?? location;
      if (
        response.status === 303 ||
        ((response.status === 301 || response.status === 302) && method === 'POST')
      ) {
        method = 'GET';
        body = undefined;
      }
      continue;
    }
    const text = await readCapped(response);
    if (text === null) {
      return {
        status: response.status,
        error: `The answer from ${site} was too large (over ${MAX_SITE_RESPONSE_BYTES / 1024} KB).`,
      };
    }
    return {
      status: response.status,
      contentType: response.headers.get('content-type') ?? '',
      text,
    };
  }
  return { error: `${site} redirected too many times.` };
}

/**
 * The script that runs one call of a site tool: the tool's code is the body of
 * an async function of `input`. The value comes back as JSON text, so only
 * data crosses back, never a live object.
 */
export function toolScript(code: string, input: unknown): string {
  return `(async () => {
  const input = ${JSON.stringify(input ?? {})};
  try {
    const value = await (async (input) => {
${code}
    })(input);
    return { ok: true, value: JSON.stringify(value === undefined ? null : value) };
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error) };
  }
})()`;
}
