// The agent's web search goes through the main process, which holds the Otari
// sign-in key; the renderer sends only the query. Signed in to Otari, every
// query goes to Otari and nowhere else, even when it fails; otherwise to
// Keenable, which needs no key.
import type { IpcMain } from 'electron';
import type { OtariKeyStore } from '../otari/otariKeys';
import { searchWithKeenable } from './keenableSearch';
import {
  searchWithOtari,
  type Fetch,
  type WebSearchOutcome,
  type WebSearchRequest,
} from './otariSearch';

export const WEB_SEARCH_IPC = 'skink-search:web';

export interface WebSearchIpcBridge {
  web(request: WebSearchRequest): Promise<WebSearchOutcome>;
}

export function registerWebSearchIpc(
  ipcMain: IpcMain,
  keys: OtariKeyStore,
  fetch: Fetch = globalThis.fetch
): void {
  ipcMain.handle(WEB_SEARCH_IPC, async (_event, request: unknown) => {
    const { query, maxResults } = (request && typeof request === 'object' ? request : {}) as Record<
      string,
      unknown
    >;
    const asked = {
      query: typeof query === 'string' ? query : '',
      maxResults: typeof maxResults === 'number' ? maxResults : undefined,
    };
    const otari = keys.keyed();
    return otari.length > 0
      ? searchWithOtari(asked, otari, fetch)
      : searchWithKeenable(asked, fetch);
  });
}
