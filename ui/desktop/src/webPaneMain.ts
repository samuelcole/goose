import path from 'node:path';
import {
  BrowserWindow,
  ipcMain,
  session,
  WebContentsView,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type Rectangle,
  type WebContents,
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
import { actOn, describeRefs, type ActRequest, type ActResult, type ActTarget } from './webPaneAct';

export type { ActRequest, ActResult, ActTarget, PointResult, WebPaneSnapshot };

function asActRequest(value: unknown): ActRequest | null {
  if (typeof value !== 'object' || value === null) return null;
  const r = value as Record<string, unknown>;
  const expect = r.expect as Record<string, unknown> | undefined;
  if (typeof r.ref !== 'string' || (r.do !== 'click' && r.do !== 'type')) return null;
  if (typeof expect?.role !== 'string' || typeof expect.name !== 'string') return null;
  if (r.do === 'type' && typeof r.text !== 'string') return null;
  return {
    ref: r.ref,
    do: r.do,
    text: r.do === 'type' ? (r.text as string) : undefined,
    expect: { role: expect.role, name: expect.name },
  };
}

// A web pane is a real top-level page shown beside a chat: one per chat, per
// window. Pages get their own persistent profile, so a site keeps its storage,
// and nothing granted to goose's own UI applies to them.
const PARTITION = 'persist:goose-web';
const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write', 'fullscreen']);

export interface WebPaneBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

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
  view: WebContentsView;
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
}

function emit(pane: Pane, event: WebPaneEvent): void {
  if (!pane.owner.isDestroyed()) {
    pane.owner.send('web-pane:event', event);
  }
}

function emitNavigated(pane: Pane): void {
  const page = pane.view.webContents;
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
  panesByPageId.delete(pane.view.webContents.id);
  failPendingCalls(pane, 'The web pane was closed.');
  disposeInspect(pane.inspect);
  if (!pane.owner.isDestroyed()) {
    BrowserWindow.fromWebContents(pane.owner)?.contentView.removeChildView(pane.view);
  }
  pane.view.webContents.close();
  emit(pane, { type: 'closed', sessionId: pane.sessionId });
}

function createPane(owner: WebContents, sessionId: string): Pane {
  configureSession();
  const window = BrowserWindow.fromWebContents(owner);
  if (!window) {
    throw new Error('No window for this chat');
  }
  const view = new WebContentsView({
    webPreferences: {
      partition: PARTITION,
      preload: path.join(__dirname, 'webPanePreload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      autoplayPolicy: 'no-user-gesture-required',
      // A pane can be something you listen to, like narration, while goose sits
      // behind other windows, so the page keeps running as if it were visible.
      backgroundThrottling: false,
    },
  });
  view.setVisible(false);
  window.contentView.addChildView(view);

  const pane: Pane = {
    view,
    owner,
    sessionId,
    documentId: null,
    pendingCalls: new Map(),
    inspect: newInspectState(),
  };
  const page = view.webContents;
  panes.set(paneKey(owner, sessionId), pane);
  panesByPageId.set(page.id, pane);

  // Popups and target=_blank links load in the pane itself.
  page.setWindowOpenHandler(({ url }) => {
    if (isWebUrl(url)) {
      void page.loadURL(url);
    }
    return { action: 'deny' };
  });
  page.on('will-navigate', (event, url) => {
    if (!isWebUrl(url)) event.preventDefault();
  });
  page.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) forgetRefs(pane.inspect);
  });
  page.on('did-navigate', (_event, _url, httpResponseCode) => {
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
  owner.once('destroyed', () => destroyPane(pane));
  return pane;
}

function paneFor(event: IpcMainEvent | IpcMainInvokeEvent, sessionId: string) {
  return panes.get(paneKey(event.sender, sessionId));
}

// Renderer bounds are CSS pixels; the view is positioned in window coordinates,
// which differ when goose's UI is zoomed.
function toWindowBounds(owner: WebContents, bounds: WebPaneBounds): Rectangle {
  const zoom = owner.getZoomFactor();
  return {
    x: Math.round(bounds.x * zoom),
    y: Math.round(bounds.y * zoom),
    width: Math.round(bounds.width * zoom),
    height: Math.round(bounds.height * zoom),
  };
}

export function registerWebPaneIpc(): void {
  ipcMain.handle('web-pane:open', async (event, sessionId: string, url: string) => {
    if (!isWebUrl(url)) {
      throw new Error('Only http and https URLs can be opened in the web pane');
    }
    const pane = paneFor(event, sessionId) ?? createPane(event.sender, sessionId);
    await pane.view.webContents.loadURL(url);
    return {
      url: pane.view.webContents.getURL(),
      title: pane.view.webContents.getTitle(),
      status: pane.httpStatus,
    };
  });

  ipcMain.handle('web-pane:read', async (event, sessionId: string, limit: number) => {
    const page = paneFor(event, sessionId)?.view.webContents;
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
      return snapshotPage(pane.view.webContents, pane.inspect, cap);
    }
  );

  ipcMain.handle(
    'web-pane:point',
    async (event, sessionId: string, ref: string, origin: string): Promise<PointResult | null> => {
      const pane = paneFor(event, sessionId);
      if (!pane) return null;
      return pointAt(pane.view.webContents, pane.inspect, String(ref), String(origin));
    }
  );

  ipcMain.handle(
    'web-pane:targets',
    (event, sessionId: string, refs: unknown): Array<ActTarget | null> | null => {
      const pane = paneFor(event, sessionId);
      if (!pane || !Array.isArray(refs)) return null;
      return describeRefs(pane.view.webContents, pane.inspect, refs.map(String));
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
      return actOn(pane.view.webContents, pane.inspect, parsed, String(origin));
    }
  );

  ipcMain.handle('web-pane:close', (event, sessionId: string) => {
    const pane = paneFor(event, sessionId);
    if (pane) destroyPane(pane);
  });

  ipcMain.handle(
    'web-pane:set-bounds',
    (event, sessionId: string, bounds: WebPaneBounds | null) => {
      const pane = paneFor(event, sessionId);
      if (!pane) return;
      if (!bounds || bounds.width <= 0 || bounds.height <= 0) {
        pane.view.setVisible(false);
        return;
      }
      pane.view.setBounds(toWindowBounds(pane.owner, bounds));
      pane.view.setVisible(true);
    }
  );

  ipcMain.handle(
    'web-pane:navigate',
    (event, sessionId: string, action: 'back' | 'forward' | 'reload') => {
      const page = paneFor(event, sessionId)?.view.webContents;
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
        pane.view.webContents.send('web-pane-page:call', { callId, name, args });
      });
    }
  );

  ipcMain.handle('web-pane:cancel-tool', (event, sessionId: string, callId: string) => {
    paneFor(event, sessionId)?.view.webContents.send('web-pane-page:cancel', { callId });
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
