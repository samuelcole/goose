// Links from other apps, once Skink is the user's default browser. Each one
// starts a new chat with the page in its web pane (distro/web-panes.md,
// "Links from other apps").

const WEB_SCHEMES = ['http', 'https'] as const;

export interface WebLinkWindow {
  id: number;
  isMinimized(): boolean;
  restore(): void;
  focus(): void;
  webContents: { send(channel: string, ...args: unknown[]): void };
}

export function isWebLink(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

const pending = new Map<number, string[]>();
// A new window takes seconds to register (it starts goose first), so links
// that arrive meanwhile wait for the same one.
let opening: Promise<WebLinkWindow | undefined> | null = null;

function hold(windowId: number, url: string): void {
  pending.set(windowId, [...(pending.get(windowId) ?? []), url]);
}

export async function openWebLink(
  url: string,
  deps: {
    target: () => WebLinkWindow | undefined;
    createWindow: () => Promise<WebLinkWindow | undefined>;
    isReady: (windowId: number) => boolean;
  }
): Promise<void> {
  if (!isWebLink(url)) return;
  const existing = opening ? undefined : deps.target();
  if (!existing) {
    opening ??= deps.createWindow().finally(() => {
      opening = null;
    });
    const created = await opening;
    if (created) hold(created.id, url);
    return;
  }
  if (existing.isMinimized()) existing.restore();
  existing.focus();
  if (deps.isReady(existing.id)) {
    existing.webContents.send('open-web-link', url);
  } else {
    hold(existing.id, url);
  }
}

export function takePendingWebLinks(windowId: number): string[] {
  const urls = pending.get(windowId) ?? [];
  pending.delete(windowId);
  return urls;
}

export function registerDefaultBrowserIpc(
  ipc: { handle(channel: string, listener: (...args: unknown[]) => unknown): void },
  app: {
    isPackaged: boolean;
    isDefaultProtocolClient(scheme: string): boolean;
    setAsDefaultProtocolClient(scheme: string): boolean;
  }
): void {
  // A development build runs as Electron itself; registering it would make
  // every Electron app on the machine the user's browser.
  const status = () => ({
    isDefault: app.isPackaged && WEB_SCHEMES.every((scheme) => app.isDefaultProtocolClient(scheme)),
    canBeDefault: app.isPackaged,
  });
  ipc.handle('default-browser:get', () => status());
  // On macOS this asks the user to confirm; the answer comes later, so the
  // caller checks again rather than trusting the return value.
  ipc.handle('default-browser:set', () => {
    if (!app.isPackaged) return;
    for (const scheme of WEB_SCHEMES) app.setAsDefaultProtocolClient(scheme);
  });
}
