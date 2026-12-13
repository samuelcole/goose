import type {
  RequestPermissionRequest,
  RequestPermissionResponse,
} from '@agentclientprotocol/sdk/unstable';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cancelAcpPermissionRequestsForSession,
  requestAcpPermission,
  resolveAcpPermissionRequest,
} from '../permissionRequests';
import { acpChatSessionActions, acpChatSessionStore } from '../chatSessionStore';
import { noteToolCallDeclined } from '../siteServerReceipts';
import { isPageOwnTool, pageOwnToolAnnotations } from '../pagesRegistry';
import { listTools } from '../permissions';
import { pinSiteTool } from '../siteToolApprovals';
import type { Message } from '../../types/message';
import { ChatState } from '../../types/chatState';

vi.mock('../siteServerReceipts', () => ({ noteToolCallDeclined: vi.fn() }));
vi.mock('../pagesRegistry', () => ({ isPageOwnTool: vi.fn(), pageOwnToolAnnotations: vi.fn() }));
vi.mock('../permissions', () => ({ listTools: vi.fn() }));
vi.mock('../siteToolApprovals', () => ({ pinSiteTool: vi.fn() }));

vi.mock('../chatSessionStore', () => ({
  acpPermissionUserInputRequestId: (toolCallId: string) => `permission:${toolCallId}`,
  acpChatSessionActions: {
    applyPermissionRequest: vi.fn(),
    cancelPermissionRequest: vi.fn(),
    resolveUserInputRequest: vi.fn(),
  },
  acpChatSessionStore: { getSnapshot: vi.fn() },
}));

function toolRequestMessage(toolCallId: string, toolName: string): Message {
  return {
    role: 'assistant',
    created: 0,
    metadata: { agentVisible: true, userVisible: true },
    content: [
      {
        type: 'toolRequest',
        id: toolCallId,
        toolCall: { status: 'success', value: { name: toolName, arguments: {} } },
      },
    ],
  };
}

function permissionRequest(sessionId: string, toolCallId: string): RequestPermissionRequest {
  return {
    sessionId,
    options: [
      { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
      { optionId: 'reject-once', name: 'Deny once', kind: 'reject_once' },
    ],
    toolCall: {
      toolCallId,
      title: 'Read file',
      rawInput: { path: 'README.md' },
      content: [
        {
          type: 'content',
          content: { type: 'text', text: 'Allow reading README.md?' },
        },
      ],
    },
  };
}

const TEST_SESSION_IDS = ['session-1', 'session-2'];

async function expectStillPending(promise: Promise<RequestPermissionResponse>): Promise<void> {
  let settled = false;
  promise.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    }
  );

  await Promise.resolve();

  expect(settled).toBe(false);
}

function appliedGeneration(callIndex = 0): string {
  return vi.mocked(acpChatSessionActions.applyPermissionRequest).mock.calls[callIndex][0]
    .generation;
}

describe('ACP permission requests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.electron.siteRelay = {
      ...window.electron.siteRelay,
      getToolInfo: vi.fn().mockResolvedValue(undefined),
    };
    for (const sessionId of TEST_SESSION_IDS) {
      cancelAcpPermissionRequestsForSession(sessionId);
    }
  });

  afterEach(() => {
    for (const sessionId of TEST_SESSION_IDS) {
      cancelAcpPermissionRequestsForSession(sessionId);
    }
  });

  it('keeps permission requests pending until explicit resolve', async () => {
    const response = requestAcpPermission(permissionRequest('session-1', 'tool-1'));
    const generation = appliedGeneration();

    await expectStillPending(response);

    expect(resolveAcpPermissionRequest('session-1', 'tool-1', generation, 'allow_once')).toBe(true);
    expect(acpChatSessionActions.resolveUserInputRequest).toHaveBeenCalledWith(
      'session-1',
      'permission:tool-1'
    );
    await expect(response).resolves.toEqual({
      outcome: {
        outcome: 'selected',
        optionId: 'allow-once',
      },
    });
  });

  it('tells receipts a call never ran when its approval is denied or cancelled', async () => {
    void requestAcpPermission(permissionRequest('session-1', 'denied'));
    void requestAcpPermission(permissionRequest('session-1', 'stopped'));
    const generation = vi
      .mocked(acpChatSessionActions.applyPermissionRequest)
      .mock.calls.find(([request]) => request.request.toolCall.toolCallId === 'denied')![0]
      .generation;
    resolveAcpPermissionRequest('session-1', 'denied', generation, 'deny_once');
    cancelAcpPermissionRequestsForSession('session-1');
    expect(noteToolCallDeclined).toHaveBeenCalledWith('denied');
    expect(noteToolCallDeclined).toHaveBeenCalledWith('stopped');
  });

  it('cancels only pending requests for the requested session', async () => {
    const sessionOneResponse = requestAcpPermission(permissionRequest('session-1', 'tool-1'));
    const sessionTwoResponse = requestAcpPermission(permissionRequest('session-2', 'tool-2'));
    const sessionTwoGeneration = appliedGeneration(1);

    cancelAcpPermissionRequestsForSession('session-1');

    await expect(sessionOneResponse).resolves.toEqual({
      outcome: {
        outcome: 'cancelled',
      },
    });
    await expectStillPending(sessionTwoResponse);
    expect(acpChatSessionActions.cancelPermissionRequest).toHaveBeenCalledWith(
      'session-1',
      'tool-1',
      appliedGeneration()
    );

    expect(
      resolveAcpPermissionRequest('session-2', 'tool-2', sessionTwoGeneration, 'deny_once')
    ).toBe(true);
    await expect(sessionTwoResponse).resolves.toEqual({
      outcome: {
        outcome: 'selected',
        optionId: 'reject-once',
      },
    });
  });

  it('cancels an older duplicate request for the same session and tool call', async () => {
    const firstResponse = requestAcpPermission(permissionRequest('session-1', 'tool-1'));
    const firstGeneration = appliedGeneration();
    const secondResponse = requestAcpPermission(permissionRequest('session-1', 'tool-1'));
    const secondGeneration = appliedGeneration(1);

    await expect(firstResponse).resolves.toEqual({
      outcome: {
        outcome: 'cancelled',
      },
    });
    await expectStillPending(secondResponse);
    expect(firstGeneration).not.toBe(secondGeneration);

    expect(resolveAcpPermissionRequest('session-1', 'tool-1', firstGeneration, 'allow_once')).toBe(
      false
    );
    await expectStillPending(secondResponse);

    expect(resolveAcpPermissionRequest('session-1', 'tool-1', secondGeneration, 'allow_once')).toBe(
      true
    );
    await expect(secondResponse).resolves.toEqual({
      outcome: {
        outcome: 'selected',
        optionId: 'allow-once',
      },
    });
  });

  it('fails closed when a legacy card has no permission generation', async () => {
    const response = requestAcpPermission(permissionRequest('session-1', 'tool-1'));

    expect(resolveAcpPermissionRequest('session-1', 'tool-1', undefined, 'allow_once')).toBe(false);
    await expectStillPending(response);
  });

  it('keeps distinct tool call IDs independently resolvable', async () => {
    const firstResponse = requestAcpPermission(permissionRequest('session-1', 'tool-1'));
    const firstGeneration = appliedGeneration();
    const secondResponse = requestAcpPermission(permissionRequest('session-1', 'tool-2'));
    const secondGeneration = appliedGeneration(1);

    expect(resolveAcpPermissionRequest('session-1', 'tool-1', firstGeneration, 'allow_once')).toBe(
      true
    );
    await expect(firstResponse).resolves.toMatchObject({ outcome: { outcome: 'selected' } });
    await expectStillPending(secondResponse);

    expect(resolveAcpPermissionRequest('session-1', 'tool-2', secondGeneration, 'deny_once')).toBe(
      true
    );
    await expect(secondResponse).resolves.toMatchObject({ outcome: { outcome: 'selected' } });
  });

  describe('pinning a site tool on Always', () => {
    function withToolName(toolCallId: string, toolName: string) {
      vi.mocked(acpChatSessionStore.getSnapshot).mockReturnValue({
        session: undefined,
        messages: [toolRequestMessage(toolCallId, toolName)],
        tokenState: {
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          accumulatedInputTokens: 0,
          accumulatedOutputTokens: 0,
          accumulatedTotalTokens: 0,
        },
        notifications: [],
        progressMessage: undefined,
        chatState: ChatState.Idle,
        sessionLoadError: undefined,
        activePromptAttemptId: null,
        activeRunId: null,
        pendingCancelPromptAttemptId: null,
      });
    }

    it("pins a site's own tool exactly as goose lists it, with its current annotations", async () => {
      const toolName = 'site_shop_example__search';
      withToolName('tool-1', toolName);
      vi.mocked(listTools).mockResolvedValue([
        { name: toolName, description: 'Searches the shop.', parameters: [], inputSchema: {} },
      ]);
      vi.mocked(window.electron.siteRelay.getToolInfo).mockResolvedValue({
        annotations: { readOnlyHint: true },
      });
      requestAcpPermission(permissionRequest('session-1', 'tool-1'));
      const generation = appliedGeneration();

      resolveAcpPermissionRequest('session-1', 'tool-1', generation, 'always_allow');

      await vi.waitFor(() => expect(pinSiteTool).toHaveBeenCalled());
      expect(window.electron.siteRelay.getToolInfo).toHaveBeenCalledWith('session-1', toolName);
      expect(pinSiteTool).toHaveBeenCalledWith(toolName, {
        description: 'Searches the shop.',
        inputSchema: {},
        annotations: { readOnlyHint: true },
      });
    });

    it("pins a site's own tool with no annotations when it declared none", async () => {
      const toolName = 'site_shop_example__search';
      withToolName('tool-1', toolName);
      vi.mocked(listTools).mockResolvedValue([
        { name: toolName, description: 'Searches the shop.', parameters: [], inputSchema: {} },
      ]);
      vi.mocked(window.electron.siteRelay.getToolInfo).mockResolvedValue(undefined);
      requestAcpPermission(permissionRequest('session-1', 'tool-1'));
      const generation = appliedGeneration();

      resolveAcpPermissionRequest('session-1', 'tool-1', generation, 'always_allow');

      await vi.waitFor(() => expect(pinSiteTool).toHaveBeenCalled());
      expect(pinSiteTool).toHaveBeenCalledWith(toolName, {
        description: 'Searches the shop.',
        inputSchema: {},
        annotations: undefined,
      });
    });

    it("still pins a site's own tool when asking main for its annotations fails", async () => {
      const toolName = 'site_shop_example__search';
      withToolName('tool-1', toolName);
      vi.mocked(listTools).mockResolvedValue([
        { name: toolName, description: 'Searches the shop.', parameters: [], inputSchema: {} },
      ]);
      vi.mocked(window.electron.siteRelay.getToolInfo).mockRejectedValue(new Error('gone'));
      requestAcpPermission(permissionRequest('session-1', 'tool-1'));
      const generation = appliedGeneration();

      resolveAcpPermissionRequest('session-1', 'tool-1', generation, 'always_allow');

      await vi.waitFor(() => expect(pinSiteTool).toHaveBeenCalled());
      expect(pinSiteTool).toHaveBeenCalledWith(toolName, {
        description: 'Searches the shop.',
        inputSchema: {},
        annotations: undefined,
      });
    });

    it("pins a page's own tool through the pages extension, with its current annotations", async () => {
      vi.mocked(isPageOwnTool).mockReturnValue(true);
      vi.mocked(pageOwnToolAnnotations).mockReturnValue({ destructiveHint: false });
      withToolName('tool-1', 'pages__tale_fyi_page__search');
      vi.mocked(listTools).mockResolvedValue([
        {
          name: 'pages__tale_fyi_page__search',
          description: 'Searches tale.fyi.',
          parameters: [],
          inputSchema: {},
        },
      ]);
      requestAcpPermission(permissionRequest('session-1', 'tool-1'));
      const generation = appliedGeneration();

      resolveAcpPermissionRequest('session-1', 'tool-1', generation, 'always_allow');

      await vi.waitFor(() => expect(pinSiteTool).toHaveBeenCalled());
      expect(isPageOwnTool).toHaveBeenCalledWith('session-1', 'tale_fyi_page__search');
      expect(pageOwnToolAnnotations).toHaveBeenCalledWith('session-1', 'tale_fyi_page__search');
      expect(window.electron.siteRelay.getToolInfo).not.toHaveBeenCalled();
      expect(pinSiteTool).toHaveBeenCalledWith('pages__tale_fyi_page__search', {
        description: 'Searches tale.fyi.',
        inputSchema: {},
        annotations: { destructiveHint: false },
      });
    });

    it('leaves a built-in pages tool and a non-site tool unpinned', async () => {
      vi.mocked(isPageOwnTool).mockReturnValue(false);
      withToolName('tool-1', 'pages__webpane_open');
      requestAcpPermission(permissionRequest('session-1', 'tool-1'));
      const firstGeneration = appliedGeneration();
      resolveAcpPermissionRequest('session-1', 'tool-1', firstGeneration, 'always_allow');

      withToolName('tool-2', 'developer__shell');
      requestAcpPermission(permissionRequest('session-1', 'tool-2'));
      const secondGeneration = appliedGeneration(1);
      resolveAcpPermissionRequest('session-1', 'tool-2', secondGeneration, 'always_allow');

      await Promise.resolve();
      await Promise.resolve();
      expect(listTools).not.toHaveBeenCalled();
      expect(pinSiteTool).not.toHaveBeenCalled();
    });
  });
});
