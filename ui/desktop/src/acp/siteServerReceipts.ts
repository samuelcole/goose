// A site's own MCP server is called by goose directly, so the app learns what
// it received from the chat's tool call stream: the arguments goose reported,
// credited once the call has run, and only if the user didn't decline it.
// goose reports nothing when a call goes out, and also fails calls it blocks
// itself, so a failed call is recorded as one the site may not have received.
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

function finish(toolCallId: string, failed: boolean): void {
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
    ...(failed && { failed: true as const }),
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
    if (update.status === 'completed' || update.status === 'failed') {
      finish(update.toolCallId, update.status === 'failed');
    }
    return;
  }
  if (
    update.sessionUpdate === 'tool_call_update' &&
    (update.status === 'completed' || update.status === 'failed')
  ) {
    finish(update.toolCallId, update.status === 'failed');
  }
}

/**
 * The user declined this call, or it was cancelled while awaiting approval, so
 * the site never received it. Kept even when the call isn't known yet, so the
 * order the two reports arrive in doesn't matter.
 */
export function noteToolCallDeclined(toolCallId: string): void {
  declined.add(toolCallId);
}

export function resetSiteServerReceiptsForTests(): void {
  pending.clear();
  declined.clear();
}
