import type {
  RequestPermissionRequest,
  RequestPermissionResponse,
} from '@agentclientprotocol/sdk/unstable';
import type { Permission } from '../types/permissions';
import {
  acpChatSessionActions,
  acpChatSessionStore,
  acpPermissionUserInputRequestId,
} from './chatSessionStore';
import type { AcpPermissionRequest } from './permissionRequestTypes';
import { noteToolCallDeclined } from './siteServerReceipts';
import { isPageOwnTool, pageOwnToolAnnotations } from './pagesRegistry';
import { listTools } from './permissions';
import { pinSiteTool } from './siteToolApprovals';

const PAGES_PREFIX = 'pages__';

/**
 * Whether this goose tool name is one a site controls: its own MCP server
 * (`site_<host>__...`), or its page's own WebMCP tool through the pages
 * extension. Not the pane's built-in tools or an app fragment's, which a
 * site can't edit under a name goose would keep "Always allow" for.
 */
export function isPinnableSiteToolName(sessionId: string, toolName: string): boolean {
  if (toolName.startsWith('site_')) return true;
  return (
    toolName.startsWith(PAGES_PREFIX) &&
    isPageOwnTool(sessionId, toolName.slice(PAGES_PREFIX.length))
  );
}

// The permission request's own toolCall carries no name (goose doesn't send
// one for a permission request), so the goose tool name comes from the chat
// message the earlier tool_call notification for this call already put in
// the session: see distro/web-panes.md and build_permission_tool_call_update
// in crates/goose/src/acp/server/tool_calls/conversion.rs.
function resolvedToolName(sessionId: string, toolCallId: string): string | undefined {
  const messages = acpChatSessionStore.getSnapshot(sessionId)?.messages ?? [];
  for (const message of messages) {
    for (const content of message.content) {
      if (content.type !== 'toolRequest' || content.id !== toolCallId) continue;
      const toolCall = content.toolCall;
      const value = isRecordWithName(toolCall) ? toolCall.value : undefined;
      if (isRecordWithName(value) && typeof value.name === 'string') return value.name;
    }
  }
  return undefined;
}

function isRecordWithName(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * The annotations a pin needs for this tool name, which goose's own tool
 * list (listTools) never carries. A page's own tool's are known locally
 * (pagesRegistry.ts, synced from what the page registered); a site
 * server's own tool's are known only in main, where its tools/list answer
 * landed (siteRelay.ts), so this asks there. Failing to reach main still
 * pins the tool, just without annotations, rather than leaving "Always
 * allow" unpinned.
 */
export async function annotationsForPinnableTool(
  sessionId: string,
  toolName: string
): Promise<Record<string, unknown> | undefined> {
  if (toolName.startsWith(PAGES_PREFIX)) {
    return pageOwnToolAnnotations(sessionId, toolName.slice(PAGES_PREFIX.length));
  }
  try {
    const info = await window.electron.siteRelay.getToolInfo(sessionId, toolName);
    return info?.annotations;
  } catch {
    return undefined;
  }
}

// Pins the tool exactly as goose lists it now, so a later call can tell
// whether the site has changed it under the same name (acp/siteToolApprovals.ts).
function pinIfSiteTool(sessionId: string, toolCallId: string): void {
  const toolName = resolvedToolName(sessionId, toolCallId);
  if (!toolName || !isPinnableSiteToolName(sessionId, toolName)) return;
  void Promise.all([listTools(sessionId), annotationsForPinnableTool(sessionId, toolName)])
    .then(([tools, annotations]) => {
      const current = tools.find((tool) => tool.name === toolName);
      if (current) {
        pinSiteTool(toolName, {
          description: current.description,
          inputSchema: current.inputSchema,
          annotations,
        });
      }
    })
    .catch((error: unknown) => {
      console.error('[permissionRequests] Failed to pin an always-allowed site tool:', error);
    });
}

interface PendingPermissionRequest {
  request: RequestPermissionRequest;
  generation: string;
  resolve: (response: RequestPermissionResponse) => void;
}

const pendingRequests = new Map<string, PendingPermissionRequest>();

export async function requestAcpPermission(
  request: RequestPermissionRequest
): Promise<RequestPermissionResponse> {
  const key = permissionRequestKey(request.sessionId, request.toolCall.toolCallId);
  const previous = pendingRequests.get(key);
  if (previous) {
    previous.resolve(cancelledPermissionResponse());
  }

  return new Promise<RequestPermissionResponse>((resolve) => {
    const permissionRequest: AcpPermissionRequest = {
      generation: globalThis.crypto.randomUUID(),
      request,
    };
    pendingRequests.set(key, { ...permissionRequest, resolve });
    acpChatSessionActions.applyPermissionRequest(permissionRequest);
  });
}

export function resolveAcpPermissionRequest(
  sessionId: string,
  toolCallId: string,
  generation: string | undefined,
  action: Permission
): boolean {
  const key = permissionRequestKey(sessionId, toolCallId);
  const pending = pendingRequests.get(key);
  if (!pending || !generation || pending.generation !== generation) {
    return false;
  }

  pendingRequests.delete(key);
  if (action === 'deny_once' || action === 'always_deny' || action === 'cancel') {
    noteToolCallDeclined(toolCallId);
  }
  if (action === 'always_allow') {
    pinIfSiteTool(sessionId, toolCallId);
  }
  acpChatSessionActions.resolveUserInputRequest(
    sessionId,
    acpPermissionUserInputRequestId(toolCallId)
  );
  pending.resolve(permissionResponseForAction(pending.request, action));
  return true;
}

export function cancelAcpPermissionRequestsForSession(sessionId: string): void {
  for (const [key, pending] of pendingRequests) {
    if (pending.request.sessionId === sessionId) {
      pendingRequests.delete(key);
      noteToolCallDeclined(pending.request.toolCall.toolCallId);
      acpChatSessionActions.cancelPermissionRequest(
        sessionId,
        pending.request.toolCall.toolCallId,
        pending.generation
      );
      pending.resolve(cancelledPermissionResponse());
    }
  }
}

function permissionResponseForAction(
  request: RequestPermissionRequest,
  action: Permission
): RequestPermissionResponse {
  if (action === 'cancel') {
    return cancelledPermissionResponse();
  }

  const optionId = permissionOptionIdForAction(request, action);
  if (!optionId) {
    return cancelledPermissionResponse();
  }

  return {
    outcome: {
      outcome: 'selected',
      optionId,
    },
  };
}

function permissionOptionIdForAction(
  request: RequestPermissionRequest,
  action: Permission
): string | undefined {
  const kind = permissionOptionKindForAction(action);
  if (!kind) {
    return undefined;
  }

  return request.options.find((candidate) => candidate.kind === kind)?.optionId;
}

export function permissionOptionKindForAction(action: Permission) {
  switch (action) {
    case 'allow_once':
      return 'allow_once';
    case 'always_allow':
      return 'allow_always';
    case 'deny_once':
      return 'reject_once';
    case 'always_deny':
      return 'reject_always';
    case 'cancel':
      return undefined;
  }
}

function cancelledPermissionResponse(): RequestPermissionResponse {
  return {
    outcome: {
      outcome: 'cancelled',
    },
  };
}

function permissionRequestKey(sessionId: string, toolCallId: string): string {
  return `${sessionId}\u0000${toolCallId}`;
}
