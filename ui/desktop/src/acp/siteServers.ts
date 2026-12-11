import type { GooseExtension } from '@aaif/goose-acp-client';
import type { ExtensionLoadResult } from '../types/extensions';
import { getAcpClient } from './acpConnection';
import { extensionKeyFor } from './extensionKey';

// The address siteRelay.ts gives a site's server: this run's port and a random path.
const SITE_RELAY_URL = /^http:\/\/127\.0\.0\.1:\d+\/site\/[0-9a-f-]{36}\/mcp$/;

function siteRelayUrl(extension: GooseExtension): string | null {
  if (extension.type !== 'mcp' || !('type' in extension.server)) return null;
  const { server } = extension;
  return server.type === 'http' &&
    server.name.startsWith('site_') &&
    SITE_RELAY_URL.test(server.url)
    ? server.url
    : null;
}

// goose saves a site's server with the chat, but its relay lasts one run and
// the pane comes back empty after a restart, so nothing detaches it: every
// later load would fail to reach it. Any whose relay isn't open in this run
// are removed, and their failures left out of what the user is told. The main
// process is asked, not this window, because the chat may be open in another.
// Never failing: a chat must load even when its extensions can't be read.
export async function withoutLeftoverSiteServers(
  sessionId: string,
  results: ExtensionLoadResult[] | null | undefined
): Promise<ExtensionLoadResult[] | null | undefined> {
  let removed: string[];
  try {
    const client = await getAcpClient();
    const { extensions } = await client.goose.sessionExtensionsList_unstable({ sessionId });
    const leftovers: string[] = [];
    for (const entry of extensions) {
      const url = siteRelayUrl(entry.extension);
      if (url && !(await window.electron.siteRelay.isOpen(url))) leftovers.push(entry.extensionKey);
    }
    const outcomes = await Promise.allSettled(
      leftovers.map((extensionKey) =>
        client.goose.sessionExtensionsRemove_unstable({ sessionId, extensionKey })
      )
    );
    outcomes.forEach((outcome, i) => {
      if (outcome.status === 'rejected') {
        console.error(`Failed to remove the site server ${leftovers[i]}:`, outcome.reason);
      }
    });
    removed = leftovers.filter((_, i) => outcomes[i].status === 'fulfilled');
  } catch (error) {
    console.error("Failed to read this chat's site servers from an earlier run:", error);
    return results;
  }
  return results?.filter((result) => !removed.includes(extensionKeyFor(result.name)));
}
