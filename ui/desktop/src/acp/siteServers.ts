import type { GooseExtension } from '@aaif/goose-acp-client';
import type { ExtensionLoadResult } from '../types/extensions';
import { getAcpClient } from './acpConnection';
import { extensionKeyFor } from './extensionKey';

/** The site server each chat has attached in this run, by session. */
export const siteServers = new Map<
  string,
  { origin: string; key: string; url: string; tools: string[] | null }
>();

// The address siteRelay.ts gives a site's server: this run's port and a random path.
const SITE_RELAY_URL = /^http:\/\/127\.0\.0\.1:\d+\/site\/[0-9a-f-]{36}\/mcp$/;

function isSiteRelay(extension: GooseExtension): boolean {
  return (
    extension.type === 'mcp' &&
    'type' in extension.server &&
    extension.server.type === 'http' &&
    extension.server.name.startsWith('site_') &&
    SITE_RELAY_URL.test(extension.server.url)
  );
}

// goose saves a site's server with the chat, but its relay lasts one run and
// the pane comes back empty after a restart, so nothing detaches it: every
// later load would fail to reach it. Any the chat hasn't attached in this run
// are removed, and their failures left out of what the user is told.
// Never failing: a chat must load even when its extensions can't be read.
export async function withoutLeftoverSiteServers(
  sessionId: string,
  results: ExtensionLoadResult[] | null | undefined
): Promise<ExtensionLoadResult[] | null | undefined> {
  const live = siteServers.get(sessionId)?.key;
  let leftovers: string[];
  try {
    const client = await getAcpClient();
    const { extensions } = await client.goose.sessionExtensionsList_unstable({ sessionId });
    leftovers = extensions
      .filter((entry) => entry.extensionKey !== live && isSiteRelay(entry.extension))
      .map((entry) => entry.extensionKey);
    for (const extensionKey of leftovers) {
      await client.goose.sessionExtensionsRemove_unstable({ sessionId, extensionKey });
    }
  } catch (error) {
    console.error("Failed to remove this chat's site servers from an earlier run:", error);
    return results;
  }
  return results?.filter((result) => !leftovers.includes(extensionKeyFor(result.name)));
}
