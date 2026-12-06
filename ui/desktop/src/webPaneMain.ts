import path from 'node:path';
import {
  app,
  ipcMain,
  session,
  webContents,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type WebContents,
  type WebPreferences,
} from 'electron';
import {
  disposeInspect,
  forgetRefs,
  newInspectState,
  pointAt,
  snapshotPage,
  type InspectState,
  type PointResult,
  type WebPaneSnapshot,
} from './webPaneInspect';
import {
  actOn,
  asActRequest,
  describeRefs,
  type ActRequest,
  type ActResult,
  type ActTarget,
  type DescribedTarget,
} from './webPaneAct';

export type { ActRequest, ActResult, ActTarget, DescribedTarget, PointResult, WebPaneSnapshot };

// A web pane is a real top-level page shown beside a chat: one per chat, per
// window. Pages get their own persistent profile, so a site keeps its storage,
// and nothing granted to goose's own UI applies to them.
//
// The page is a <webview> in goose's own layout, so app UI stacks over it like
// over anything else. The renderer only places it: main pins every guest's
// settings when it attaches, and loads and drives the page itself.
export const WEB_PANE_PARTITION = 'persist:goose-web';
const PARTITION = WEB_PANE_PARTITION;
const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write', 'fullscreen']);

export type WebPaneEvent =
  | { type: 'navigated'; sessionId: string; url: string; title: string; canGoBack: boolean }
  | { type: 'document'; sessionId: string; documentId: string; host: string; origin: string }
  | { type: 'tools'; sessionId: string; documentId: string; tools: unknown }
  | { type: 'mcpServer'; sessionId: string; documentId: string; url: string; title: string }
  | { type: 'closed'; sessionId: string };

export interface WebPageReading {
  url: string;
  title: string;
  text: string;
  selection: string;
}

export interface WebPaneToolResult {
  text: string;
  structuredContent?: Record<string, unknown>;
  isError: boolean;
}

interface Pane {
  page: WebContents;
  owner: WebContents;
  sessionId: string;
  documentId: string | null;
  // HTTP status of the last main-frame document, e.g. 404 for a guessed URL.
  httpStatus?: number;
  pendingCalls: Map<string, (result: WebPaneToolResult) => void>;
  inspect: InspectState;
}

// Reading runs in its own isolated world, so a page's scripts can't replace
// the DOM getters it uses. The text itself is still whatever the page shows.
const READ_WORLD_ID = 1013;
const readPageScript = (limit: number) => `(() => {
  const text = document.body ? document.body.innerText : '';
  const selection = String(window.getSelection() ?? '');
  return {
    url: location.href,
    title: document.title,
    text: text.slice(0, ${limit + 1}),
    selection: selection.slice(0, ${limit + 1}),
  };
})()`;

const panes = new Map<string, Pane>();
const panesByPageId = new Map<number, Pane>();
// Guests that attached with the settings main pinned, and aren't a pane yet.
const pinnedGuests = new Set<number>();
let sessionConfigured = false;

const paneKey = (owner: WebContents, sessionId: string) => `${owner.id}:${sessionId}`;

export function isWebUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

function configureSession(): void {
  if (sessionConfigured) return;
  sessionConfigured = true;
  const webSession = session.fromPartition(PARTITION);
  webSession.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(ALLOWED_PERMISSIONS.has(permission));
  });
  webSession.setPermissionCheckHandler((_contents, permission) =>
    ALLOWED_PERMISSIONS.has(permission)
  );
  // goose's own renderer holds the <webview>, and its API can load a URL
  // without any navigation event main sees. Local files stay out of reach of
  // the page's profile however the load starts.
  webSession.protocol.handle('file', () => new Response(null, { status: 403 }));
}

const isPaneUrl = (url: string) => url === 'about:blank' || isWebUrl(url);

function emit(pane: Pane, event: WebPaneEvent): void {
  if (!pane.owner.isDestroyed()) {
    pane.owner.send('web-pane:event', event);
  }
}

function emitNavigated(pane: Pane): void {
  const page = pane.page;
  emit(pane, {
    type: 'navigated',
    sessionId: pane.sessionId,
    url: page.getURL(),
    title: page.getTitle(),
    canGoBack: page.navigationHistory.canGoBack(),
  });
}

function failPendingCalls(pane: Pane, text: string): void {
  for (const resolve of pane.pendingCalls.values()) {
    resolve({ text, isError: true });
  }
  pane.pendingCalls.clear();
}

function destroyPane(pane: Pane): void {
  const key = paneKey(pane.owner, pane.sessionId);
  if (panes.get(key) !== pane) return;
  panes.delete(key);
  panesByPageId.delete(pane.page.id);
  failPendingCalls(pane, 'The web pane was closed.');
  disposeInspect(pane.inspect);
  // The renderer removes the <webview> on this event, which ends the page.
  emit(pane, { type: 'closed', sessionId: pane.sessionId });
}

function pinGuest(webPreferences: WebPreferences): void {
  for (const key of Object.keys(webPreferences)) {
    delete webPreferences[key as keyof WebPreferences];
  }
  Object.assign(webPreferences, {
    partition: PARTITION,
    preload: path.join(__dirname, 'webPanePreload.js'),
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    webviewTag: false,
    webSecurity: true,
    autoplayPolicy: 'no-user-gesture-required',
    // A pane can be something you listen to, like narration, while goose sits
    // behind other windows, so the page keeps running as if it were visible.
    backgroundThrottling: false,
  } satisfies WebPreferences);
}

// Keeps a guest's main frame on the web from the moment it attaches.
// will-navigate misses loads started through the <webview>'s own API, which
// goose's renderer holds.
function guardNavigation(guest: WebContents): void {
  guest.on('will-navigate', (event, url) => {
    if (!isWebUrl(url)) event.preventDefault();
  });
  guest.on('did-start-navigation', (details) => {
    if (!details.isMainFrame || details.isSameDocument || isPaneUrl(details.url)) return;
    // Stopping inside this event takes Electron down with it.
    setTimeout(() => guest.isDestroyed() || guest.stop());
  });
  guest.on('did-navigate', (_event, url) => {
    if (!isPaneUrl(url)) void guest.loadURL('about:blank');
  });
}

// The renderer names the guest it placed; main takes it only if it attached
// with pinned settings, belongs to that renderer and isn't already a pane.
function adoptGuest(owner: WebContents, guestId: number): WebContents {
  const guest = Number.isInteger(guestId) ? webContents.fromId(guestId) : undefined;
  if (!guest || !pinnedGuests.has(guestId) || guest.hostWebContents !== owner) {
    throw new Error('The web pane is not ready');
  }
  pinnedGuests.delete(guestId);
  return guest;
}

function createPane(owner: WebContents, sessionId: string, page: WebContents): Pane {
  const pane: Pane = {
    page,
    owner,
    sessionId,
    documentId: null,
    pendingCalls: new Map(),
    inspect: newInspectState(),
  };
  panes.set(paneKey(owner, sessionId), pane);
  panesByPageId.set(page.id, pane);

  // Popups and target=_blank links load in the pane itself.
  page.setWindowOpenHandler(({ url }) => {
    if (isWebUrl(url)) {
      void page.loadURL(url);
    }
    return { action: 'deny' };
  });
  page.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) forgetRefs(pane.inspect);
  });
  page.on('did-navigate', (_event, url, httpResponseCode) => {
    if (!isPaneUrl(url)) return;
    forgetRefs(pane.inspect);
    pane.httpStatus = httpResponseCode > 0 ? httpResponseCode : undefined;
    emitNavigated(pane);
  });
  page.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
    if (isMainFrame) emitNavigated(pane);
  });
  page.on('page-title-updated', () => emitNavigated(pane));
  page.on('render-process-gone', () => {
    forgetRefs(pane.inspect);
    failPendingCalls(pane, 'The page crashed.');
  });
  page.once('destroyed', () => destroyPane(pane));
  owner.once('destroyed', () => destroyPane(pane));
  return pane;
}

function paneFor(event: IpcMainEvent | IpcMainInvokeEvent, sessionId: string) {
  return panes.get(paneKey(event.sender, sessionId));
}

export function registerWebPaneIpc(): void {
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (attach, webPreferences, params) => {
      if (params.src !== 'about:blank' || params.partition !== PARTITION) {
        attach.preventDefault();
        return;
      }
      configureSession();
      pinGuest(webPreferences);
    });
    contents.on('did-attach-webview', (_attach, guest) => {
      guardNavigation(guest);
      pinnedGuests.add(guest.id);
      const id = guest.id;
      guest.once('destroyed', () => pinnedGuests.delete(id));
    });
  });

  ipcMain.handle(
    'web-pane:open',
    async (event, sessionId: string, guestId: number, url: string) => {
      if (!isWebUrl(url)) {
        throw new Error('Only http and https URLs can be opened in the web pane');
      }
      const pane =
        paneFor(event, sessionId) ??
        createPane(event.sender, sessionId, adoptGuest(event.sender, guestId));
      await pane.page.loadURL(url);
      return { url: pane.page.getURL(), title: pane.page.getTitle(), status: pane.httpStatus };
    }
  );

  ipcMain.handle('web-pane:read', async (event, sessionId: string, limit: number) => {
    const page = paneFor(event, sessionId)?.page;
    if (!page) return null;
    const result = await page.executeJavaScriptInIsolatedWorld(READ_WORLD_ID, [
      { code: readPageScript(Math.max(0, Math.floor(limit))) },
    ]);
    // URL and title come from the same document as the text, so a navigation
    // landing mid-read can't pair one page's address with another's words.
    return {
      url: typeof result?.url === 'string' ? result.url : page.getURL(),
      title: typeof result?.title === 'string' ? result.title : page.getTitle(),
      text: typeof result?.text === 'string' ? result.text : '',
      selection: typeof result?.selection === 'string' ? result.selection : '',
    };
  });

  ipcMain.handle(
    'web-pane:snapshot',
    async (event, sessionId: string, limit: number): Promise<WebPaneSnapshot | null> => {
      const pane = paneFor(event, sessionId);
      if (!pane) return null;
      const cap = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0;
      return snapshotPage(pane.page, pane.inspect, cap);
    }
  );

  ipcMain.handle(
    'web-pane:point',
    async (event, sessionId: string, ref: string, origin: string): Promise<PointResult | null> => {
      const pane = paneFor(event, sessionId);
      if (!pane) return null;
      return pointAt(pane.page, pane.inspect, String(ref), String(origin));
    }
  );

  ipcMain.handle(
    'web-pane:targets',
    async (
      event,
      sessionId: string,
      refs: unknown
    ): Promise<Array<DescribedTarget | null> | null> => {
      const pane = paneFor(event, sessionId);
      if (!pane || !Array.isArray(refs)) return null;
      return describeRefs(pane.page, pane.inspect, refs.map(String));
    }
  );

  ipcMain.handle(
    'web-pane:act',
    async (
      event,
      sessionId: string,
      origin: string,
      request: unknown
    ): Promise<ActResult | null> => {
      const pane = paneFor(event, sessionId);
      const parsed = asActRequest(request);
      if (!pane || !parsed) return null;
      return actOn(pane.page, pane.inspect, parsed, String(origin));
    }
  );

  ipcMain.handle('web-pane:close', (event, sessionId: string) => {
    const pane = paneFor(event, sessionId);
    if (pane) destroyPane(pane);
  });

  ipcMain.handle(
    'web-pane:navigate',
    (event, sessionId: string, action: 'back' | 'forward' | 'reload') => {
      const page = paneFor(event, sessionId)?.page;
      if (!page) return;
      if (action === 'back') page.navigationHistory.goBack();
      else if (action === 'forward') page.navigationHistory.goForward();
      else page.reload();
    }
  );

  ipcMain.handle(
    'web-pane:call-tool',
    (
      event,
      sessionId: string,
      documentId: string,
      callId: string,
      name: string,
      args: Record<string, unknown>
    ): Promise<WebPaneToolResult> => {
      const pane = paneFor(event, sessionId);
      if (!pane || pane.documentId !== documentId) {
        return Promise.resolve({
          text: 'The page that registered this tool is no longer open.',
          isError: true,
        });
      }
      return new Promise((resolve) => {
        pane.pendingCalls.set(callId, resolve);
        pane.page.send('web-pane-page:call', { callId, name, args });
      });
    }
  );

  ipcMain.handle('web-pane:cancel-tool', (event, sessionId: string, callId: string) => {
    paneFor(event, sessionId)?.page.send('web-pane-page:cancel', { callId });
  });

  // From the page's preload. A new document id means the previous document and
  // its tools are gone, so calls still waiting on it fail.
  ipcMain.on('web-pane-page:document', (event, documentId: string, host: string) => {
    const pane = panesByPageId.get(event.sender.id);
    if (!pane) return;
    failPendingCalls(pane, 'The page navigated away before answering.');
    pane.documentId = documentId;
    // The origin comes from the page's committed URL, not from the page or a
    // later navigation event, so a grant can't be judged against another site.
    let origin: string;
    try {
      origin = new URL(event.sender.getURL()).origin;
    } catch {
      return;
    }
    emit(pane, { type: 'document', sessionId: pane.sessionId, documentId, host, origin });
  });

  ipcMain.on('web-pane-page:sync', (event, documentId: string, tools: unknown) => {
    const pane = panesByPageId.get(event.sender.id);
    if (!pane || pane.documentId !== documentId) return;
    emit(pane, { type: 'tools', sessionId: pane.sessionId, documentId, tools });
  });

  // Only a server on the page's own origin, reached over streamable HTTP: a page
  // can't point the agent at another site.
  ipcMain.on(
    'web-pane-page:mcp-server',
    (event, documentId: string, link: { url: unknown; title: unknown; transport: unknown }) => {
      const pane = panesByPageId.get(event.sender.id);
      if (!pane || pane.documentId !== documentId) return;
      if (typeof link.url !== 'string' || !isWebUrl(link.url)) return;
      if (link.transport !== '' && link.transport !== 'streamable-http') return;
      if (new URL(link.url).origin !== new URL(event.sender.getURL()).origin) return;
      emit(pane, {
        type: 'mcpServer',
        sessionId: pane.sessionId,
        documentId,
        url: link.url,
        title: typeof link.title === 'string' ? link.title.slice(0, 200) : '',
      });
    }
  );

  ipcMain.on('web-pane-page:call-result', (event, callId: string, result: WebPaneToolResult) => {
    const pane = panesByPageId.get(event.sender.id);
    const resolve = pane?.pendingCalls.get(callId);
    if (!pane || !resolve) return;
    pane.pendingCalls.delete(callId);
    resolve(result);
  });
}
