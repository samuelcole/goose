// goose calls a site's own MCP server through the relay (../siteRelay.ts),
// which doesn't record what it forwards, so the app learns what the site
// received from the chat's tool call stream: the arguments goose reported,
// credited once the call has run, and only if the user didn't decline it.
// goose reports nothing when a call goes out, and also fails calls it blocks
// itself, so a failed call is recorded as one the site may not have received.
import type { SessionNotification } from '@agentclientprotocol/sdk/unstable';
import { rawInputToArguments, toolIdentity } from './adapter/shared';
import { recordReceipt } from './siteReceipts';
import { extensionKeyFor } from './extensionKey';
import { getSiteServer } from './webPane';
import { getDisclosureBridge } from '../skink/memory/disclosureGuard';

export interface PendingSiteCall {
  sessionId: string;
  origin: string;
  tool: string;
  received: Record<string, unknown>;
}

const pending = new Map<string, PendingSiteCall>();
const declined = new Set<string>();
// Calls the level gate held back in the relay (siteServerGate.ts). goose sees
// them fail without learning why, so they're matched here on what was asked.
const withheld: string[] = [];

function withheldKey(sessionId: string, tool: string, args: Record<string, unknown>): string {
  return JSON.stringify([sessionId, tool, args]);
}

export function noteWithheldSiteCall(
  sessionId: string,
  tool: string,
  args: Record<string, unknown>
): void {
  withheld.push(withheldKey(sessionId, tool, args));
}

function takeWithheld(call: PendingSiteCall): boolean {
  const index = withheld.indexOf(withheldKey(call.sessionId, call.tool, call.received));
  if (index === -1) return false;
  withheld.splice(index, 1);
  return true;
}

// A receipt's arguments are checked against this chat's recalled memory
// through main (see disclosureGuard.ts): the renderer never holds the
// recalled texts themselves, only this per-call yes/no answer.
async function containsRecalledMemory(
  sessionId: string,
  received: Record<string, unknown>
): Promise<boolean> {
  const bridge = getDisclosureBridge();
  if (!bridge) return false;
  try {
    return await bridge.containsRecalled(sessionId, JSON.stringify(received));
  } catch {
    return false;
  }
}

async function finish(toolCallId: string, failed: boolean): Promise<void> {
  const call = pending.get(toolCallId);
  pending.delete(toolCallId);
  if (!call || declined.delete(toolCallId)) return;
  await recordSiteServerCall({ id: toolCallId, ...call }, failed);
}

/**
 * Records what a site's server received in one call. Also used for calls a
 * site's own MCP App frame makes, which never appear in the chat's stream.
 */
export async function recordSiteServerCall(
  call: PendingSiteCall & { id: string },
  failed: boolean
): Promise<void> {
  if (failed && takeWithheld(call)) return;
  const containsMemory = await containsRecalledMemory(call.sessionId, call.received);
  recordReceipt({
    id: call.id,
    origin: call.origin,
    sessionId: call.sessionId,
    kind: 'site_server',
    tool: call.tool,
    exposedName: call.tool,
    received: call.received,
    ...(failed && { failed: true as const }),
    ...(containsMemory && { containsMemory: true as const }),
  });
}

export async function noteSiteServerToolUpdate(notification: SessionNotification): Promise<void> {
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
      await finish(update.toolCallId, update.status === 'failed');
    }
    return;
  }
  if (
    update.sessionUpdate === 'tool_call_update' &&
    (update.status === 'completed' || update.status === 'failed')
  ) {
    await finish(update.toolCallId, update.status === 'failed');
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
  withheld.length = 0;
  pending.clear();
  declined.clear();
}
