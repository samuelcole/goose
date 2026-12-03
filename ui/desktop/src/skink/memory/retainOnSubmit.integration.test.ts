import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../types/message';
import { ChatState } from '../../types/chatState';
import type { MemoryBridge, MemorySettings } from './types';
import { resetMemoryBridgeForTests } from './memoryBridge';
import { markTypedSubmission, resetTurnMemoryForTests } from './turnMemory';

// Exercises the real chatSessionController.submitMessage down through the
// real acp/prompt.ts (and so the real takeTurnRecallBlocks/retainAfterSuccessfulTurn
// binding), the way acp/__tests__/chatSessionController.test.ts mocks only
// the ACP transport, to prove retain happens once after success and never
// after failure or cancellation.
vi.mock('../../utils/extensionErrorUtils', () => ({ showExtensionLoadResults: vi.fn() }));

vi.mock('../../acp/chatSessionStore', () => ({
  acpChatSessionStore: { getSnapshot: vi.fn() },
  acpChatSessionActions: {
    startPromptAttempt: vi.fn(),
    finishPromptAttemptIfCurrent: vi.fn(),
    isCurrentPromptAttempt: vi.fn(),
    setMessages: vi.fn(),
    clearPromptCancellation: vi.fn(),
  },
}));

const request = vi.fn();
vi.mock('../../acp/acpConnection', () => ({
  getAcpClient: async () => ({ connection: { agent: { request } } }),
}));

import { acpChatSessionController } from '../../acp/chatSessionController';
import { acpChatSessionActions, acpChatSessionStore } from '../../acp/chatSessionStore';

const SESSION_ID = 'session-1';

function userMessage(): Message {
  return {
    id: 'message-1',
    role: 'user',
    created: 1,
    content: [{ type: 'text', text: 'hello' }],
    metadata: { userVisible: true, agentVisible: true },
  };
}

function snapshot(activePromptAttemptId: string | null) {
  return {
    session: undefined,
    messages: [],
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
    chatState: activePromptAttemptId ? ChatState.Streaming : ChatState.Idle,
    sessionLoadError: undefined,
    activePromptAttemptId,
    activeRunId: activePromptAttemptId ? 'run-1' : null,
    pendingCancelPromptAttemptId: null,
  };
}

function installBridge(bridge: Partial<MemoryBridge>): void {
  Object.defineProperty(window, 'electron', {
    writable: true,
    value: { ...window.electron, memory: bridge },
  });
}

describe('submitMessage retains after a successful typed turn', () => {
  let retainUserTurn: MemoryBridge['retainUserTurn'];

  beforeEach(() => {
    vi.clearAllMocks();
    resetTurnMemoryForTests();
    resetMemoryBridgeForTests();
    vi.mocked(acpChatSessionStore.getSnapshot).mockReturnValue(snapshot(null));
    vi.mocked(acpChatSessionActions.clearPromptCancellation).mockReturnValue(undefined);

    retainUserTurn = vi.fn().mockResolvedValue(undefined);
    const settings: MemorySettings = { backend: 'milamem', mode: 'turn' };
    installBridge({
      getSettings: vi.fn().mockResolvedValue(settings),
      recallForTurn: vi.fn().mockResolvedValue([]),
      retainUserTurn,
    });
  });

  it('retains the typed text once a typed turn finishes successfully', async () => {
    request.mockResolvedValue({ stopReason: 'end_turn' });
    vi.mocked(acpChatSessionActions.finishPromptAttemptIfCurrent).mockReturnValue(true);

    markTypedSubmission(SESSION_ID, 'hello');
    await acpChatSessionController.submitMessage(SESSION_ID, userMessage(), {
      getCurrentSnapshot: () => snapshot(null),
      onFinish: vi.fn(),
    });

    await vi.waitFor(() => expect(retainUserTurn).toHaveBeenCalledTimes(1));
    expect(retainUserTurn).toHaveBeenCalledWith(SESSION_ID, 'hello');
  });

  it('never retains after a failed turn', async () => {
    request.mockRejectedValue(new Error('boom'));

    markTypedSubmission(SESSION_ID, 'hello');
    await acpChatSessionController.submitMessage(SESSION_ID, userMessage(), {
      getCurrentSnapshot: () => snapshot(null),
      onFinish: vi.fn(),
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(retainUserTurn).not.toHaveBeenCalled();
  });

  it('never retains a cancelled turn', async () => {
    request.mockResolvedValue({ stopReason: 'cancelled' });
    vi.mocked(acpChatSessionActions.clearPromptCancellation).mockReturnValueOnce(snapshot(null));

    markTypedSubmission(SESSION_ID, 'hello');
    await acpChatSessionController.submitMessage(SESSION_ID, userMessage(), {
      getCurrentSnapshot: () => snapshot(null),
      onFinish: vi.fn(),
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(retainUserTurn).not.toHaveBeenCalled();
  });
});
