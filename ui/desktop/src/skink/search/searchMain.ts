// The agent's web search goes through the main process, which holds the Otari
// sign-in key; the renderer sends only the query.
import type { IpcMain } from 'electron';
import type { OtariKeyStore } from '../otari/otariKeys';
import { searchWithOtari, type WebSearchOutcome, type WebSearchRequest } from './otariSearch';

export const WEB_SEARCH_IPC = 'skink-search:web';

export interface WebSearchIpcBridge {
  web(request: WebSearchRequest): Promise<WebSearchOutcome>;
}

export function registerWebSearchIpc(ipcMain: IpcMain, keys: OtariKeyStore): void {
  ipcMain.handle(WEB_SEARCH_IPC, async (_event, request: unknown) => {
    const { query, maxResults } = (request ?? {}) as Record<string, unknown>;
    return searchWithOtari(
      {
        query: typeof query === 'string' ? query : '',
        maxResults: typeof maxResults === 'number' ? maxResults : undefined,
      },
      keys.keyed()
    );
  });
}
