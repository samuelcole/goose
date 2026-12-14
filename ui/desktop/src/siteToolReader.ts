// Runs a tool the agent saved as reading only (distro/web-panes.md, "Your own
// site tools"). Its code never runs in the user's page. It runs in a hidden,
// sandboxed window of its own, with no network and none of the user's
// sign-in, and reaches out only through the calls answered here:
//
// - page, snapshot, selection: read the pane's live page, as the user sees it
//   now, through Skink's own fixed scripts in an isolated world;
// - fetch: GET or HEAD to the tool's own site, with the user's sign-in, and
//   redirects held to that site.
//
// Anything else it tries to send fails the run. So "reads only" isn't the
// agent's claim about its code: it's all the reader can do.
import path from 'node:path';
import { BrowserWindow, net, session, type ClientRequest, type WebContents } from 'electron';
import { WEB_PANE_PARTITION, panePage } from './webPaneMain';
import type { SiteRequestRecord } from './siteToolsNet';

// Not `persist:`: kept in memory, and never the pane's, so it holds no sign-in.
const READER_PARTITION = 'skink-site-tool-reader';
const READER_WORLD_ID = 1015;
const MAX_SNAPSHOT_CHARS = 5 * 1024 * 1024;
const MAX_FETCH_BYTES = 10 * 1024 * 1024;
const MAX_FETCHES = 100;
// Who's asking, and as whom, is the browser's to say, never the tool's.
const HELD_HEADERS =
  /^(cookie2?|set-cookie|origin|host|referer|content-length|connection|keep-alive|transfer-encoding|upgrade|te|trailer|expect|via|date|proxy-.*|sec-.*|user-agent|x-forwarded-.*|x-real-ip|forwarded|from)$/i;
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/;

export interface ReaderRun {
  owner: WebContents;
  sessionId: string;
  origin: string;
  record: (entry: SiteRequestRecord) => void;
  // The first thing it tried to send, which fails the run whatever it does next.
  blocked?: string;
  cancel: () => void;
  fetches: number;
  inFlight: Set<ClientRequest>;
}

export interface ReaderResult {
  ok: boolean;
  value?: string;
  error?: string;
}

export function readerRun(
  owner: WebContents,
  sessionId: string,
  origin: string,
  record: (entry: SiteRequestRecord) => void
): ReaderRun {
  return { owner, sessionId, origin, record, cancel: () => {}, fetches: 0, inFlight: new Set() };
}

// The running readers, by their window's webContents id.
const readers = new Map<number, ReaderRun>();
let prepared: Promise<void> | undefined;

function block(run: ReaderRun, method: string, url: string): void {
  run.record({ method, url, failed: 'blocked' });
  run.blocked ??= `${method} ${url}`;
}

export function sendRefusal(run: ReaderRun): string {
  return [
    `This tool is saved as reading only, and it tried to send: ${run.blocked}.`,
    'Nothing was sent, and the run failed.',
    `A reading-only tool can read the page and GET or HEAD from ${run.origin}, nothing else.`,
    'If it has to send, save it again without readsOnly, so the user is asked before it runs.',
  ].join(' ');
}

// webRequest never sees WebRTC: its STUN and TURN traffic goes around it. So
// the reader's WebRTC may only go through a proxy (the window's policy), and
// its proxy leads nowhere, which also keeps its host names from being looked
// up. Nothing else needs the proxy: every other request is cancelled above it.
const NO_PROXY = 'http://127.0.0.1:9';

// Every run waits on the same preparation, so none starts before the proxy is set.
function prepare(): Promise<void> {
  prepared ??= prepareReaderSession();
  return prepared;
}

async function prepareReaderSession(): Promise<void> {
  const reader = session.fromPartition(READER_PARTITION);
  await reader.setProxy({ proxyRules: NO_PROXY, proxyBypassRules: '<-loopback>' });
  // The reader has no network of its own: whatever it asks for is refused.
  reader.webRequest.onBeforeRequest((details, callback) => {
    if (details.url === 'about:blank') return callback({});
    const run =
      details.webContentsId === undefined ? undefined : readers.get(details.webContentsId);
    if (run) block(run, details.method, details.url);
    callback({ cancel: true });
  });
  reader.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  reader.setPermissionCheckHandler(() => false);
}

export async function runInReader(run: ReaderRun, script: string): Promise<ReaderResult> {
  await prepare();
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      partition: READER_PARTITION,
      preload: path.join(__dirname, 'siteToolReaderPreload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });
  const contents = win.webContents;
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => event.preventDefault());
  readers.set(contents.id, run);
  run.cancel = () => {
    for (const request of run.inFlight) request.abort();
    run.inFlight.clear();
    if (!win.isDestroyed()) win.destroy();
  };
  try {
    await contents.loadURL('about:blank');
    return (await contents.executeJavaScript(script, false)) as ReaderResult;
  } finally {
    readers.delete(contents.id);
    run.cancel();
  }
}

function originOf(url: string): string | undefined {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

function livePage(run: ReaderRun): WebContents {
  const page = panePage(run.owner, run.sessionId);
  if (!page || originOf(page.getURL()) !== run.origin) {
    throw new Error(`The web pane isn't showing ${run.origin} any more.`);
  }
  return page;
}

// Reads the page without changing it: a copy of the part asked for, with what
// the user typed into its fields, less scripts, styles and passwords.
function snapshotScript(selector: string | null): string {
  return `(() => {
  const selector = ${JSON.stringify(selector)};
  const root = selector === null ? document.documentElement : document.querySelector(selector);
  if (!root) return { html: null };
  const copy = root.cloneNode(true);
  const fields = 'input, textarea, select';
  const live = [...(root.matches(fields) ? [root] : []), ...root.querySelectorAll(fields)];
  const copied = [...(copy.matches(fields) ? [copy] : []), ...copy.querySelectorAll(fields)];
  live.forEach((field, i) => {
    const into = copied[i];
    if (!into) return;
    if (field instanceof HTMLInputElement) {
      if (field.type === 'password') into.removeAttribute('value');
      else if (field.type === 'checkbox' || field.type === 'radio') into.toggleAttribute('checked', field.checked);
      else into.setAttribute('value', field.value);
    } else if (field instanceof HTMLTextAreaElement) {
      into.textContent = field.value;
    } else if (field instanceof HTMLSelectElement) {
      [...field.options].forEach((option, j) => into.options[j]?.toggleAttribute('selected', option.selected));
    }
  });
  copy.querySelectorAll('script, style').forEach((node) => node.remove());
  const html = copy.outerHTML;
  return html.length > ${MAX_SNAPSHOT_CHARS} ? { tooBig: html.length } : { html };
})()`;
}

const SELECTION_SCRIPT = `(() => String(getSelection() ?? ''))()`;

async function readPage(run: ReaderRun, code: string): Promise<unknown> {
  const page = livePage(run);
  const result: unknown = await page.executeJavaScriptInIsolatedWorld(
    READER_WORLD_ID,
    [{ code }],
    false
  );
  // The page may have moved on while it was read.
  livePage(run);
  return result;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function headersFrom(value: unknown): Array<[string, string]> {
  if (!isObject(value)) return [];
  return Object.entries(value).filter(
    (entry): entry is [string, string] =>
      HEADER_NAME.test(entry[0]) &&
      !HELD_HEADERS.test(entry[0]) &&
      typeof entry[1] === 'string' &&
      !/[\r\n]/.test(entry[1])
  );
}

function shownHeaders(headers: Record<string, string | string[]>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers)
      .filter(([name]) => !/^set-cookie2?$/i.test(name))
      .map(([name, value]) => [name, Array.isArray(value) ? value.join(', ') : value])
  );
}

interface FetchAnswer {
  ok: boolean;
  status: number;
  url: string;
  headers: Record<string, string>;
  body: string;
}

function send(
  run: ReaderRun,
  method: string,
  href: string,
  headers: Array<[string, string]>
): Promise<FetchAnswer> {
  return new Promise((resolve, reject) => {
    const request = net.request({
      method,
      url: href,
      session: session.fromPartition(WEB_PANE_PARTITION),
      useSessionCookies: true,
      redirect: 'manual',
    });
    run.inFlight.add(request);
    let current = href;
    let done = false;
    const fail = (error: Error) => {
      if (done) return;
      done = true;
      run.inFlight.delete(request);
      reject(error);
    };
    for (const [name, value] of headers) request.setHeader(name, value);
    request.on('redirect', (status, _method, redirectUrl) => {
      run.record({ method, url: current, status });
      let next: URL | undefined;
      try {
        next = new URL(redirectUrl, current);
      } catch {
        // Not an address: not followed.
      }
      if (!next || next.origin !== run.origin) {
        // The site sent it elsewhere, such as to sign in: not the tool sending.
        run.record({
          method,
          url: next?.href ?? redirectUrl,
          failed: 'another site: not followed',
        });
        fail(
          new Error(
            `${current} redirected to ${next?.href ?? redirectUrl}, on another site, which a reading-only tool doesn't follow.`
          )
        );
        request.abort();
        return;
      }
      current = next.href;
      request.followRedirect();
    });
    request.on('response', (response) => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_FETCH_BYTES) {
          fail(new Error(`${current} sent more than 10 MB; ask for less.`));
          request.abort();
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => {
        if (done) return;
        done = true;
        run.inFlight.delete(request);
        run.record({ method, url: current, status: response.statusCode });
        resolve({
          ok: response.statusCode >= 200 && response.statusCode < 300,
          status: response.statusCode,
          url: current,
          headers: shownHeaders(response.headers),
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
      response.on('error', (error: Error) => fail(error));
    });
    request.on('error', (error) => {
      run.record({ method, url: current, failed: error.message });
      fail(error);
    });
    request.on('abort', () => fail(new Error('The run was stopped.')));
    request.end();
  });
}

async function fetchForTool(run: ReaderRun, arg: unknown): Promise<FetchAnswer> {
  const options = isObject(arg) ? arg : {};
  const base = livePage(run).getURL();
  let url: URL;
  try {
    url = new URL(String(options.url ?? ''), base);
  } catch {
    throw new Error(`Not an address: ${String(options.url)}`);
  }
  const method = options.method === undefined ? 'GET' : String(options.method).toUpperCase();
  if ((method !== 'GET' && method !== 'HEAD') || url.origin !== run.origin) {
    block(run, method, url.href);
    throw new Error(sendRefusal(run));
  }
  run.fetches += 1;
  if (run.fetches > MAX_FETCHES) {
    throw new Error(`A tool makes at most ${MAX_FETCHES} requests in one run.`);
  }
  return send(run, method, url.href, headersFrom(options.headers));
}

/** Answers a reader window's call; any other window gets nothing. */
export async function answerReader(
  sender: { id: number },
  op: unknown,
  arg: unknown
): Promise<unknown> {
  const run = readers.get(sender.id);
  if (!run) throw new Error('Not a running reader.');
  switch (op) {
    case 'page': {
      const page = livePage(run);
      return { url: page.getURL(), title: page.getTitle() };
    }
    case 'snapshot': {
      const selector = isObject(arg) && typeof arg.selector === 'string' ? arg.selector : null;
      const result = await readPage(run, snapshotScript(selector));
      if (isObject(result) && typeof result.tooBig === 'number') {
        throw new Error(
          `The page is ${result.tooBig.toLocaleString('en-US')} characters, over 5 MB: snapshot one part of it, with page.snapshot(selector).`
        );
      }
      return { html: isObject(result) && typeof result.html === 'string' ? result.html : null };
    }
    case 'selection':
      return String((await readPage(run, SELECTION_SCRIPT)) ?? '');
    case 'fetch':
      return fetchForTool(run, arg);
    default:
      throw new Error(`A reader has no ${String(op)}.`);
  }
}

export function resetSiteToolReaderForTests(): void {
  prepared = undefined;
  readers.clear();
}
