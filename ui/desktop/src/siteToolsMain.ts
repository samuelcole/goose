// Runs the agent's own site tools (distro/web-panes.md, "Your own site
// tools"). The renderer decides whether a call may run (the acting-level
// gate); this decides where it runs and what it can reach. Two runners, so
// they can be compared:
//
// - 'sandbox': a hidden window of its own, at the site's address, where every
//   request goes through siteFetch (siteToolsNet.ts), sent with the pane's
//   cookies only if it stays on the tool's site. Its proxy is a closed port,
//   so anything that isn't intercepted (WebRTC, DNS prefetch) goes nowhere.
// - 'page': in the pane's own page, in an isolated world, so the user watches
//   it work. While it runs, the pane's requests that leave the site are
//   cancelled. Weaker by design: what the tool leaves in the page outlives
//   the run, and the page's own scripts can carry it off later.
import { BrowserWindow, ipcMain, session, type Session, type WebContents } from 'electron';
import {
  MAX_TOOL_RESULT_CHARS,
  sameSite,
  siteFetch,
  siteName,
  toolScript,
  type SiteRequestRecord,
} from './siteToolsNet';
import { WEB_PANE_PARTITION, panePageUrl, withPanePage } from './webPaneMain';

export type SiteToolRunner = 'sandbox' | 'page';

export interface SiteToolRunRequest {
  origin: string;
  code: string;
  input: Record<string, unknown>;
}

export interface SiteToolOutcome {
  ok: boolean;
  value?: string;
  error?: string;
  runner: SiteToolRunner;
  requests: SiteRequestRecord[];
}

const RUN_TIMEOUT_MS = 30_000;
const TOOL_WORLD_ID = 1014;
const BOOT_PATH = '/.well-known/skink-site-tool';
const DEAD_PROXY = 'http://127.0.0.1:9';
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);
const MAX_RECORDED_REQUESTS = 100;

interface ActiveRun {
  owner: WebContents;
  sessionId: string;
  callId: string;
  origin: string;
  requests: SiteRequestRecord[];
  cancel: () => void;
}

const runs = new Map<string, ActiveRun>();
const runKey = (sessionId: string, callId: string) => `${sessionId}\0${callId}`;

function record(run: ActiveRun, entry: SiteRequestRecord): void {
  if (run.requests.length >= MAX_RECORDED_REQUESTS) return;
  run.requests.push(entry);
  if (!run.owner.isDestroyed()) {
    run.owner.send('site-tools:request', run.sessionId, run.callId, entry);
  }
}

function runsFor(origin: string): ActiveRun[] {
  return [...runs.values()].filter((run) => run.origin === origin);
}

function corsHeaders(request: Request, siteOrigin: string): Record<string, string> {
  const from = request.headers.get('origin');
  if (!from || !sameSite(from, siteOrigin)) return {};
  return {
    'access-control-allow-origin': from,
    'access-control-allow-credentials': 'true',
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, HEAD',
    'access-control-allow-headers': request.headers.get('access-control-request-headers') ?? '*',
    vary: 'origin',
  };
}

async function answerSandboxRequest(siteOrigin: string, request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.origin === siteOrigin && url.pathname === BOOT_PATH) {
    return new Response('<!doctype html><title>site tool</title>', {
      headers: { 'content-type': 'text/html' },
    });
  }
  const cors = corsHeaders(request, siteOrigin);
  if (request.method === 'OPTIONS' && sameSite(request.url, siteOrigin)) {
    return new Response(null, { status: 204, headers: cors });
  }
  const active = runsFor(siteOrigin);
  const paneSession = session.fromPartition(WEB_PANE_PARTITION);
  const result = await siteFetch(
    siteOrigin,
    {
      url: request.url,
      method: request.method,
      headers: Object.fromEntries(request.headers),
      body:
        request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.text(),
    },
    (target, init) => paneSession.fetch(target, init),
    (entry) => active.forEach((run) => record(run, entry))
  );
  if ('error' in result) {
    return new Response(result.error, {
      status: result.status ? 502 : 403,
      headers: { 'content-type': 'text/plain', ...cors },
    });
  }
  return new Response(NULL_BODY_STATUSES.has(result.status) ? null : result.text, {
    status: result.status,
    headers: { 'content-type': result.contentType, ...cors },
  });
}

const sandboxes = new Map<string, Promise<Session>>();

// One in-memory session per site, so its interceptor knows the site it holds
// requests to. It never has cookies of its own: the pane's are added by
// siteFetch, on the host's side.
function sandboxSession(siteOrigin: string): Promise<Session> {
  let ready = sandboxes.get(siteOrigin);
  if (!ready) {
    ready = (async () => {
      const ses = session.fromPartition(`skink-site-tool:${siteOrigin}`);
      await ses.setProxy({ proxyRules: DEAD_PROXY, proxyBypassRules: '' });
      ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
      ses.setPermissionCheckHandler(() => false);
      const answer = (request: Request) => answerSandboxRequest(siteOrigin, request);
      ses.protocol.handle('https', answer);
      ses.protocol.handle('http', answer);
      ses.protocol.handle('file', () => new Response(null, { status: 403 }));
      ses.webRequest.onBeforeRequest((details, callback) => {
        callback({ cancel: !/^(https?|data|blob):/i.test(details.url) });
      });
      return ses;
    })();
    sandboxes.set(siteOrigin, ready);
  }
  return ready;
}

type ScriptResult = { ok: boolean; value?: string; error?: string };

async function runInSandbox(run: ActiveRun, script: string): Promise<ScriptResult> {
  const ses = await sandboxSession(run.origin);
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      session: ses,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
      images: false,
      backgroundThrottling: false,
    },
  });
  const contents = win.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  run.cancel = () => {
    if (!win.isDestroyed()) win.destroy();
  };
  try {
    await contents.loadURL(new URL(BOOT_PATH, run.origin).href);
    return (await contents.executeJavaScript(script, true)) as ScriptResult;
  } finally {
    run.cancel();
  }
}

// The pane's requests, held to the site while a tool runs in its page.
const pageGuards = new Map<number, ActiveRun>();
let pageGuardInstalled = false;

function installPageGuard(): void {
  if (pageGuardInstalled) return;
  pageGuardInstalled = true;
  session.fromPartition(WEB_PANE_PARTITION).webRequest.onBeforeRequest((details, callback) => {
    if (pageGuards.size === 0) return callback({});
    // A request with no page behind it (a service worker's) is held to every
    // running tool's site, since it can't be told apart.
    const guards =
      details.webContentsId !== undefined
        ? [pageGuards.get(details.webContentsId)].filter((g): g is ActiveRun => !!g)
        : [...pageGuards.values()];
    if (guards.length === 0 || !/^(https?|wss?):/i.test(details.url)) return callback({});
    const asWeb = details.url.replace(/^ws/i, 'http');
    const outside = guards.find((run) => !sameSite(asWeb, run.origin));
    if (!outside) {
      for (const run of guards) record(run, { method: details.method, url: details.url });
      return callback({});
    }
    record(outside, {
      method: details.method,
      url: details.url,
      blocked: `Blocked: this tool may only reach ${siteName(outside.origin)}.`,
    });
    callback({ cancel: true });
  });
}

async function runInPage(run: ActiveRun, script: string): Promise<ScriptResult> {
  const result = await withPanePage(run.owner, run.sessionId, async (page) => {
    pageGuards.set(page.id, run);
    // A run that's stopped reloads the page, which ends whatever it left running.
    run.cancel = () => {
      if (!page.isDestroyed()) page.reload();
    };
    try {
      return (await page.executeJavaScriptInIsolatedWorld(
        TOOL_WORLD_ID,
        [{ code: script }],
        true
      )) as ScriptResult;
    } finally {
      pageGuards.delete(page.id);
    }
  });
  return result ?? { ok: false, error: 'The web pane closed.' };
}

function isRunRequest(value: unknown): value is SiteToolRunRequest {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.origin === 'string' &&
    typeof r.code === 'string' &&
    typeof r.input === 'object' &&
    r.input !== null &&
    !Array.isArray(r.input)
  );
}

function originOf(url: string | undefined): string | undefined {
  try {
    return url ? new URL(url).origin : undefined;
  } catch {
    return undefined;
  }
}

export async function runSiteTool(
  owner: WebContents,
  sessionId: string,
  callId: string,
  request: unknown,
  runner: SiteToolRunner
): Promise<SiteToolOutcome> {
  if (!isRunRequest(request)) {
    return { ok: false, error: 'Not a site tool call.', runner, requests: [] };
  }
  // A tool runs only for the site on screen, whichever runner it uses.
  if (originOf(panePageUrl(owner, sessionId)) !== request.origin) {
    return {
      ok: false,
      error: `The web pane isn't showing ${request.origin} any more.`,
      runner,
      requests: [],
    };
  }
  const run: ActiveRun = {
    owner,
    sessionId,
    callId,
    origin: request.origin,
    requests: [],
    cancel: () => {},
  };
  const key = runKey(sessionId, callId);
  runs.set(key, run);
  const script = toolScript(request.code, request.input);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<ScriptResult>((resolve) => {
    timer = setTimeout(() => {
      run.cancel();
      resolve({
        ok: false,
        error: `The tool didn't finish within ${RUN_TIMEOUT_MS / 1000} seconds.`,
      });
    }, RUN_TIMEOUT_MS);
  });
  try {
    const result = await Promise.race([
      (runner === 'page' ? runInPage(run, script) : runInSandbox(run, script)).catch(
        (error: unknown): ScriptResult => ({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        })
      ),
      timedOut,
    ]);
    const value =
      typeof result?.value === 'string' ? result.value.slice(0, MAX_TOOL_RESULT_CHARS) : undefined;
    return {
      ok: result?.ok === true,
      ...(value !== undefined ? { value } : {}),
      ...(result?.ok ? {} : { error: String(result?.error ?? 'The tool failed.') }),
      runner,
      requests: run.requests,
    };
  } finally {
    clearTimeout(timer);
    runs.delete(key);
  }
}

export function registerSiteToolsIpc(runner: () => SiteToolRunner): void {
  installPageGuard();
  ipcMain.handle('site-tools:run', (event, sessionId: string, callId: string, request: unknown) =>
    runSiteTool(event.sender, String(sessionId), String(callId), request, runner())
  );
  ipcMain.handle('site-tools:cancel', (event, sessionId: string, callId: string) => {
    const run = runs.get(runKey(String(sessionId), String(callId)));
    if (run?.owner === event.sender) run.cancel();
  });
}
