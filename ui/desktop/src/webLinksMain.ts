export interface WebLinkWindow {
  id: number;
  isMinimized(): boolean;
  restore(): void;
  focus(): void;
  webContents: { send(channel: string, ...args: unknown[]): void };
}

export function isWebLink(_url: string): boolean {
  return false;
}

export async function openWebLink(
  _url: string,
  _deps: {
    target: () => WebLinkWindow | undefined;
    createWindow: () => Promise<WebLinkWindow | undefined>;
    isReady: (windowId: number) => boolean;
  }
): Promise<void> {}

export function takePendingWebLinks(_windowId: number): string[] {
  return [];
}

export function registerDefaultBrowserIpc(
  _ipc: { handle(channel: string, listener: (...args: unknown[]) => unknown): void },
  _app: {
    isPackaged: boolean;
    isDefaultProtocolClient(scheme: string): boolean;
    setAsDefaultProtocolClient(scheme: string): boolean;
  }
): void {}
