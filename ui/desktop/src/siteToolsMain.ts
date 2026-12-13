// Runs the agent's own site tools (distro/web-panes.md, "Your own site
// tools"). The renderer decides whether a call may run (the acting-level
// gate); this decides where. A tool runs like the site's own scripts: in the
// pane's session, with the user's sign-in, and the browser's CORS is its only
// cross-origin rule (the maintainer's call). Two runners, so they can be
// compared:
//
// - 'page', the default: the pane's own page, so the user watches it work.
// - 'sandbox': a hidden copy of the page the pane shows, so the user's page
//   isn't touched while it works.
//
// Either way the tool runs in an isolated world, apart from the page's own
// scripts, and every request made while it runs is recorded and shown.
//
// A tool saved as reading only runs in neither: it runs in a reader of its
// own, which can read the page and GET from its site but nothing else
// (siteToolReader.ts).
import { BrowserWindow, ipcMain, session, type WebContents } from 'electron';
import {
  MAX_TOOL_RESULT_CHARS,
  readerScript,
  toolScript,
  type SiteRequestRecord,
} from './siteToolsNet';
import { answerReader, readerRun, runInReader, sendRefusal } from './siteToolReader';
import { WEB_PANE_PARTITION, panePageUrl, withPanePage } from './webPaneMain';

export type SiteToolRunner = 'sandbox' | 'page';

export interface SiteToolRunRequest {
  origin: string;
  code: string;
  input: Record<string, unknown>;
  readsOnly?: boolean;
}

export interface SiteToolOutcome {
  ok: boolean;
  value?: string;
  error?: string;
  runner: SiteToolRunner | 'reader';
  requests: SiteRequestRecord[];
}

const RUN_TIMEOUT_MS = 30_000;
const TOOL_WORLD_ID = 1014;
const MAX_RECORDED_REQUESTS = 100;
const PAGE_RESOURCES = new Set([
  'image',
  'stylesheet',
  'script',
  'font',
  'media',
  'object',
  'cspReport',
]);

interface ActiveRun {
  owner: WebContents;
  sessionId: string;
  callId: string;
  requests: SiteRequestRecord[];
  cancel: () => void;
}

const runs = new Map<string, ActiveRun>();
const runKey = (sessionId: string, callId: string) => `${sessionId}\0${callId}`;
// The pages a tool is running in, by their webContents id.
const watched = new Map<number, ActiveRun>();
let watching = false;

function record(run: ActiveRun, entry: SiteRequestRecord): void {
  if (run.requests.length >= MAX_RECORDED_REQUESTS) return;
  run.requests.push(entry);
  if (!run.owner.isDestroyed()) {
    run.owner.send('site-tools:request', run.sessionId, run.callId, entry);
  }
}

// A tool's script runs in the page's top frame. What the page's iframes load
// and send, such as its ads bidding, would read as the tool's own requests.
function inFrame(details: { resourceType?: string; frame?: { parent: unknown } | null }): boolean {
  if (details.resourceType === 'subFrame') return true;
  try {
    return Boolean(details.frame?.parent);
  } catch {
    // The frame is already gone; count the request rather than lose it.
    return false;
  }
}

function watchRequests(): void {
  if (watching) return;
  watching = true;
  const { webRequest } = session.fromPartition(WEB_PANE_PARTITION);
  // What a tool's script can send: fetch and XHR, navigations, beacons and
  // sockets. The page's own images, styles and scripts would bury them.
  const runFor = (details: {
    webContentsId?: number;
    resourceType?: string;
    url: string;
    frame?: { parent: unknown } | null;
  }) =>
    details.webContentsId === undefined ||
    PAGE_RESOURCES.has(details.resourceType ?? '') ||
    inFrame(details) ||
    !/^(https?|wss?):/i.test(details.url)
      ? undefined
      : watched.get(details.webContentsId);
  webRequest.onCompleted((details) => {
    const run = runFor(details);
    if (run) {
      record(run, { method: details.method, url: details.url, status: details.statusCode });
    }
  });
  webRequest.onErrorOccurred((details) => {
    const run = runFor(details);
    if (run) {
      record(run, { method: details.method, url: details.url, failed: details.error });
    }
  });
}

type ScriptResult = { ok: boolean; value?: string; error?: string };

// One tool at a time per page: a page's requests can't be told apart by
// call, so two at once would each show the other's.
const pageQueues = new Map<number, Promise<unknown>>();

function runIn(run: ActiveRun, page: WebContents, script: string): Promise<ScriptResult> {
  const id = page.id;
  const turn = (pageQueues.get(id) ?? Promise.resolve()).then(async () => {
    watched.set(id, run);
    try {
      return (await page.executeJavaScriptInIsolatedWorld(
        TOOL_WORLD_ID,
        [{ code: script }],
        true
      )) as ScriptResult;
    } finally {
      watched.delete(id);
    }
  });
  const settled = turn.catch(() => {});
  pageQueues.set(id, settled);
  void settled.then(() => {
    if (pageQueues.get(id) === settled) pageQueues.delete(id);
  });
  return turn;
}

async function runInSandbox(run: ActiveRun, url: string, script: string): Promise<ScriptResult> {
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      partition: WEB_PANE_PARTITION,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });
  const contents = win.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  run.cancel = () => {
    if (!win.isDestroyed()) win.destroy();
  };
  try {
    await contents.loadURL(url);
    return await runIn(run, contents, script);
  } finally {
    run.cancel();
  }
}

async function runInPage(run: ActiveRun, script: string): Promise<ScriptResult> {
  const result = await withPanePage(run.owner, run.sessionId, (page) => {
    // A stopped run reloads the page, which ends whatever it left running.
    run.cancel = () => {
      if (!page.isDestroyed()) page.reload();
    };
    return runIn(run, page, script);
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
    !Array.isArray(r.input) &&
    (r.readsOnly === undefined || typeof r.readsOnly === 'boolean')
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
  chosen: SiteToolRunner
): Promise<SiteToolOutcome> {
  let runner: SiteToolOutcome['runner'] = chosen;
  if (!isRunRequest(request)) {
    return { ok: false, error: 'Not a site tool call.', runner, requests: [] };
  }
  // A tool runs only for the site on screen, whichever runner it uses.
  const pageUrl = panePageUrl(owner, sessionId);
  if (!pageUrl || originOf(pageUrl) !== request.origin) {
    return {
      ok: false,
      error: `The web pane isn't showing ${request.origin} any more.`,
      runner,
      requests: [],
    };
  }
  watchRequests();
  const run: ActiveRun = { owner, sessionId, callId, requests: [], cancel: () => {} };
  const key = runKey(sessionId, callId);
  runs.set(key, run);
  const reader = request.readsOnly
    ? readerRun(owner, sessionId, request.origin, (entry) => record(run, entry))
    : undefined;
  if (reader) {
    runner = 'reader';
    run.cancel = () => reader.cancel();
  }
  const running = (): Promise<ScriptResult> =>
    reader
      ? runInReader(reader, readerScript(request.code, request.input))
      : chosen === 'page'
        ? runInPage(run, toolScript(request.code, request.input))
        : runInSandbox(run, pageUrl, toolScript(request.code, request.input));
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
      running().catch((error: unknown): ScriptResult => ({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      })),
      timedOut,
    ]);
    // Whatever the tool did next, a reading-only tool that tried to send failed.
    if (reader?.blocked) {
      return { ok: false, error: sendRefusal(reader), runner, requests: run.requests };
    }
    const value = typeof result?.value === 'string' ? result.value : undefined;
    if (value !== undefined && value.length > MAX_TOOL_RESULT_CHARS) {
      return {
        ok: false,
        error: `The tool returned ${value.length.toLocaleString('en-US')} characters, over 1 MB, so nothing was kept: return less, such as one page of results or only the fields needed.`,
        runner,
        requests: run.requests,
      };
    }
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
  ipcMain.handle('site-tools:reader', (event, op: unknown, arg: unknown) =>
    answerReader(event.sender, op, arg)
  );
  ipcMain.handle('site-tools:run', (event, sessionId: string, callId: string, request: unknown) =>
    runSiteTool(event.sender, String(sessionId), String(callId), request, runner())
  );
  ipcMain.handle('site-tools:cancel', (event, sessionId: string, callId: string) => {
    const run = runs.get(runKey(String(sessionId), String(callId)));
    if (run?.owner === event.sender) run.cancel();
  });
}
