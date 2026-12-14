// The agent's web search goes through the main process, which holds the Otari
// sign-in key; the renderer sends only the query. With an Otari saved, every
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
    // A saved Otari whose key isn't kept (a pasted key) or can't be read now
    // still means the user chose Otari: the search fails rather than going
    // to Keenable.
    return keys.saved().length > 0
      ? searchWithOtari(asked, keys.keyed(), fetch)
      : searchWithKeenable(asked, fetch);
  });
}
