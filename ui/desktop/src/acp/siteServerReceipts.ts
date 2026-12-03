// A site's own MCP server is called by goose directly, so the app learns what
// it received from the chat's tool call stream: the arguments goose reported,
// credited once the call has run, and only if the user didn't decline it.
import type { SessionNotification } from '@agentclientprotocol/sdk/unstable';
import { rawInputToArguments, toolIdentity } from './adapter/shared';
import { recordReceipt } from './siteReceipts';
import { extensionKeyFor } from './extensionKey';
import { getSiteServer } from './webPane';

interface PendingSiteCall {
  sessionId: string;
  origin: string;
  tool: string;
  received: Record<string, unknown>;
}

const pending = new Map<string, PendingSiteCall>();
const declined = new Set<string>();

function finish(toolCallId: string): void {
  const call = pending.get(toolCallId);
  pending.delete(toolCallId);
  if (!call || declined.delete(toolCallId)) return;
  recordReceipt({
    id: toolCallId,
    origin: call.origin,
    sessionId: call.sessionId,
    kind: 'site_server',
    tool: call.tool,
    exposedName: call.tool,
    received: call.received,
  });
}

export function noteSiteServerToolUpdate(notification: SessionNotification): void {
  const { update, sessionId } = notification;
  if (update.sessionUpdate === 'tool_call') {
    const { extensionName, toolName } = toolIdentity(update);
    const server = getSiteServer(sessionId);
    if (!extensionName || !server || extensionKeyFor(extensionName) !== server.key) return;
    pending.set(update.toolCallId, {
      sessionId,
      origin: server.origin,
      tool: (toolName ?? update.title).replace(new RegExp(`^${server.key}__`), ''),
      received: rawInputToArguments(update.rawInput) ?? {},
    });
    if (update.status === 'completed' || update.status === 'failed') finish(update.toolCallId);
    return;
  }
  if (
    update.sessionUpdate === 'tool_call_update' &&
    (update.status === 'completed' || update.status === 'failed')
  ) {
    finish(update.toolCallId);
  }
}

/** The user declined this call, so the site never received it. */
export function noteToolCallDeclined(toolCallId: string): void {
  if (pending.has(toolCallId)) declined.add(toolCallId);
}

export function resetSiteServerReceiptsForTests(): void {
  pending.clear();
  declined.clear();
}
