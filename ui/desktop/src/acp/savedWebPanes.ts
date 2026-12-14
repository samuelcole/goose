// The web page each chat's pane last showed, so reopening the chat after a
// restart shows it again. Kept in the app's own storage, never in goose.

export const SAVED_WEB_PANES_KEY = 'skink.webPanes';

function isWebUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

function readAll(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SAVED_WEB_PANES_KEY) ?? '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string' && isWebUrl(entry[1])
      )
    );
  } catch {
    return {};
  }
}

function writeAll(saved: Record<string, string>): void {
  localStorage.setItem(SAVED_WEB_PANES_KEY, JSON.stringify(saved));
}

export function savedWebPaneUrl(sessionId: string): string | undefined {
  return readAll()[sessionId];
}

export function saveWebPane(sessionId: string, url: string): void {
  if (!isWebUrl(url)) return;
  const saved = readAll();
  if (saved[sessionId] === url) return;
  saved[sessionId] = url;
  writeAll(saved);
}

export function forgetWebPane(sessionId: string): void {
  const saved = readAll();
  if (!(sessionId in saved)) return;
  delete saved[sessionId];
  writeAll(saved);
}
