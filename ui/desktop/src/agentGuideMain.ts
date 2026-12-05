// A site's own guide for agents, at /.well-known/agent-guide.json
// (webmachinelearning/webmcp#340). Fetched once when the web pane first opens
// a page on a site. Main fetches it because the renderer's origin can't read
// another site's files. The request carries no cookies and follows no
// redirects, so it says nothing about the user beyond what any request does;
// what it returns is untrusted text, checked in acp/agentMaps.ts.
import { ipcMain } from 'electron';

export const MAX_GUIDE_BYTES = 64 * 1024;
const TIMEOUT_MS = 4000;

type FetchLike = (url: string, init: Parameters<typeof fetch>[1]) => Promise<Response>;

export async function fetchAgentGuide(
  origin: string,
  fetchImpl: FetchLike = fetch
): Promise<string | null> {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== origin) return null;
  try {
    const response = await fetchImpl(`${origin}/.well-known/agent-guide.json`, {
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { accept: 'application/json' },
    });
    if (!response.ok) return null;
    if (!/json/i.test(response.headers.get('content-type') ?? '')) return null;
    const body = await response.text();
    return new TextEncoder().encode(body).length > MAX_GUIDE_BYTES ? null : body;
  } catch {
    return null;
  }
}

export function registerAgentGuideIpc(): void {
  ipcMain.handle('agent-maps:fetch-guide', (_event, origin: string) =>
    fetchAgentGuide(typeof origin === 'string' ? origin : '')
  );
}
