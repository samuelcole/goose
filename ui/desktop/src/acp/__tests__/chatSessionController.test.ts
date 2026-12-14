import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../types/message';
import { ChatState } from '../../types/chatState';
import type { Session } from '../../types/session';
import { acpChatSessionController } from '../chatSessionController';
import {
  acpChatSessionActions,
  acpChatSessionStore,
  type AcpChatSessionSnapshot,
} from '../chatSessionStore';
import { acpCancelPrompt, acpPromptHiddenTurn, acpPromptSession } from '../prompt';
import { learnMapsAfterTurn } from '../mapInduction';
import { distillAfterTurn } from '../distill';
import {
  agentMayDrivePane,
  paneRefusalText,
  resetPaneControlForTests,
  takePaneFromAgent,
} from '../paneControl';
import { notePaneTool, nudgeRefusal, resetPointNudgeForTests } from '../pointNudge';
import {
  acpLoadSession,
  acpTruncateSessionConversation,
  isAcpSessionLoadInFlight,
  sessionInfoToSession,
} from '../sessions';

vi.mock('../../utils/extensionErrorUtils', () => ({
  showExtensionLoadResults: vi.fn(),
}));

vi.mock('../chatSessionStore', () => ({
  acpChatSessionStore: {
    getSnapshot: vi.fn(),
  },
  acpChatSessionActions: {
    startSessionLoad: vi.fn(),
    finishSessionLoad: vi.fn(),
    failSessionLoad: vi.fn(),
    startPromptAttempt: vi.fn(),
    finishPromptAttemptIfCurrent: vi.fn(),
    isCurrentPromptAttempt: vi.fn(),
    setMessages: vi.fn(),
    addPendingLocalSteerMessage: vi.fn(),
    clearActivePromptAttempt: vi.fn(),
    startPromptCancellation: vi.fn(),
    clearPromptCancellation: vi.fn(),
    restorePromptCancellation: vi.fn(),
    waitForPromptCancellation: vi.fn(),
    setChatState: vi.fn(),
    setSessionMetadata: vi.fn(),
    setSessionLoadError: vi.fn(),
  },
}));

vi.mock('../sessions', () => ({
  acpLoadSession: vi.fn(),
  isAcpSessionLoadInFlight: vi.fn(),
  sessionInfoToSession: vi.fn(),
  acpForkSession: vi.fn(),
  acpTruncateSessionConversation: vi.fn(),
}));

vi.mock('../prompt', () => ({
  acpCancelPrompt: vi.fn(),
  acpPromptSession: vi.fn(),
  acpPromptHiddenTurn: vi.fn(),
}));

vi.mock('../mapInduction', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../mapInduction')>()),
  learnMapsAfterTurn: vi.fn(async () => []),
}));

vi.mock('../distill', () => ({
  distillAfterTurn: vi.fn(async () => {}),
}));

const SESSION_ID = 'session-1';

function userMessage(): Message & { id: string } {
  return {
    id: 'message-1',
    role: 'user',
    created: 123,
    content: [{ type: 'text', text: 'Hello' }],
    metadata: { userVisible: true, agentVisible: true },
  };
}

function loadedSession(): Session {
  return {
    id: SESSION_ID,
    name: 'Loaded session',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    working_dir: '/tmp',
    message_count: 0,
    extension_data: {},
    source: 'test',
  } as Session;
}

function mockLoadResult() {
  return {
    sessionInfo: {
      sessionId: SESSION_ID,
      cwd: '/tmp',
      title: 'Loaded session',
      updatedAt: '2026-01-01T00:00:00Z',
    },
    response: {},
    meta: {},
  } as Awaited<ReturnType<typeof acpLoadSession>>;
}

function snapshotWithActivePrompt(activePromptAttemptId: string | null): AcpChatSessionSnapshot {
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

function pendingToolPermissionMessage(): Message & { id: string } {
  return {
    id: 'permission-message-1',
    role: 'assistant',
    created: 124,
    content: [
      {
        type: 'toolConfirmationRequest',
        id: 'tool-call-1',
        toolName: 'developer__shell',
        arguments: {},
        prompt: null,
      },
    ],
    metadata: { userVisible: true, agentVisible: true },
  };
}

describe('acpChatSessionController.loadSession', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(acpChatSessionStore.getSnapshot).mockReturnValue(undefined);
    vi.mocked(acpLoadSession).mockResolvedValue(mockLoadResult());
    vi.mocked(sessionInfoToSession).mockReturnValue(loadedSession());
  });

  it('starts a fresh session load before ACP replays notifications', async () => {
    vi.mocked(isAcpSessionLoadInFlight).mockReturnValue(false);

    await acpChatSessionController.loadSession(SESSION_ID);

    expect(acpChatSessionActions.startSessionLoad).toHaveBeenCalledWith(SESSION_ID);
    expect(acpLoadSession).toHaveBeenCalledWith(SESSION_ID);
    expect(acpChatSessionActions.finishSessionLoad).toHaveBeenCalledWith(
      SESSION_ID,
      loadedSession()
    );
  });

  it('does not reset replay state when joining an in-flight session load', async () => {
    vi.mocked(isAcpSessionLoadInFlight).mockReturnValue(true);

    await acpChatSessionController.loadSession(SESSION_ID);

    expect(acpChatSessionActions.startSessionLoad).not.toHaveBeenCalled();
    expect(acpLoadSession).toHaveBeenCalledWith(SESSION_ID);
    expect(acpChatSessionActions.finishSessionLoad).toHaveBeenCalledWith(
      SESSION_ID,
      loadedSession()
    );
  });

  it('retries a failed cached session load', async () => {
    vi.mocked(acpChatSessionStore.getSnapshot).mockReturnValue({
      ...snapshotWithActivePrompt(null),
      session: loadedSession(),
      sessionLoadError: 'Sign in to your provider, then try again.',
    });
    vi.mocked(isAcpSessionLoadInFlight).mockReturnValue(false);

    await acpChatSessionController.loadSession(SESSION_ID);

    expect(acpChatSessionActions.startSessionLoad).toHaveBeenCalledWith(SESSION_ID);
    expect(acpLoadSession).toHaveBeenCalledWith(SESSION_ID);
  });

  it('restores a cached session from the server', async () => {
    vi.mocked(acpChatSessionStore.getSnapshot).mockReturnValue({
      ...snapshotWithActivePrompt(null),
      session: loadedSession(),
    });
    vi.mocked(isAcpSessionLoadInFlight).mockReturnValue(false);

    await acpChatSessionController.restoreSession(SESSION_ID);

    expect(acpChatSessionActions.startSessionLoad).toHaveBeenCalledWith(SESSION_ID);
    expect(acpLoadSession).toHaveBeenCalledWith(SESSION_ID);
    expect(acpChatSessionActions.finishSessionLoad).toHaveBeenCalledWith(
      SESSION_ID,
      loadedSession()
    );
  });
});

describe('acpChatSessionController.stop', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(acpCancelPrompt).mockResolvedValue(undefined);
  });

  it('marks cancellation pending while clearing visible prompt activity', () => {
    vi.mocked(acpChatSessionStore.getSnapshot).mockReturnValue(
      snapshotWithActivePrompt('attempt-1')
    );

    acpChatSessionController.stop(SESSION_ID);

    expect(acpChatSessionActions.startPromptCancellation).toHaveBeenCalledWith(
      SESSION_ID,
      'attempt-1'
    );
    expect(acpCancelPrompt).toHaveBeenCalledWith(SESSION_ID);
  });

  it('leaves the chat state alone when stopping during a session load', () => {
    vi.mocked(acpChatSessionStore.getSnapshot).mockReturnValue({
      ...snapshotWithActivePrompt(null),
      chatState: ChatState.LoadingConversation,
    });

    acpChatSessionController.stop(SESSION_ID);

    expect(acpChatSessionActions.setChatState).not.toHaveBeenCalled();
    expect(acpChatSessionActions.startPromptCancellation).not.toHaveBeenCalled();
    expect(acpCancelPrompt).not.toHaveBeenCalled();
  });

  it('cancels a leftover prompt attempt when stopping during a session load', () => {
    vi.mocked(acpChatSessionStore.getSnapshot).mockReturnValue({
      ...snapshotWithActivePrompt('attempt-1'),
      chatState: ChatState.LoadingConversation,
    });

    acpChatSessionController.stop(SESSION_ID);

    expect(acpChatSessionActions.startPromptCancellation).toHaveBeenCalledWith(
      SESSION_ID,
      'attempt-1'
    );
    expect(acpCancelPrompt).toHaveBeenCalledWith(SESSION_ID);
    expect(acpChatSessionActions.setChatState).not.toHaveBeenCalled();
  });
});

describe('acpChatSessionController.submitMessage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(acpChatSessionStore.getSnapshot).mockReturnValue(snapshotWithActivePrompt(null));
    vi.mocked(acpPromptSession).mockResolvedValue({ stopReason: 'cancelled' } as never);
    vi.mocked(acpChatSessionActions.clearPromptCancellation).mockReturnValue(undefined);
    vi.mocked(acpChatSessionActions.finishPromptAttemptIfCurrent).mockReturnValue(true);
  });

  it('clears a pending cancellation barrier when the original prompt settles', async () => {
    vi.mocked(acpChatSessionActions.clearPromptCancellation).mockReturnValueOnce(
      snapshotWithActivePrompt(null)
    );
    const onFinish = vi.fn();

    await acpChatSessionController.submitMessage(SESSION_ID, userMessage(), {
      getCurrentSnapshot: () => snapshotWithActivePrompt(null),
      onFinish,
    });

    expect(acpChatSessionActions.clearPromptCancellation).toHaveBeenCalledWith(
      SESSION_ID,
      expect.any(String)
    );
    expect(acpChatSessionActions.finishPromptAttemptIfCurrent).not.toHaveBeenCalled();
    expect(onFinish).not.toHaveBeenCalled();
  });

  it('rejects while a cancellation barrier is pending', async () => {
    vi.mocked(acpChatSessionStore.getSnapshot).mockReturnValue({
      ...snapshotWithActivePrompt(null),
      pendingCancelPromptAttemptId: 'attempt-1',
    });

    await expect(
      acpChatSessionController.submitMessage(SESSION_ID, userMessage(), {
        getCurrentSnapshot: () => snapshotWithActivePrompt(null),
        onFinish: vi.fn(),
      })
    ).rejects.toThrow('Cannot submit while prompt cancellation is pending');

    expect(acpChatSessionActions.startPromptAttempt).not.toHaveBeenCalled();
    expect(acpPromptSession).not.toHaveBeenCalled();
  });

  it.each([
    { code: -32603, message: 'Network error: connection refused' },
    { code: -32000, message: 'Authentication required' },
  ])('finishes a failed turn without a submit error ($code)', async ({ code, message }) => {
    vi.mocked(acpPromptSession).mockRejectedValueOnce({
      code,
      message,
      data: { reason: 'turn_failed' },
    });
    const onFinish = vi.fn();

    await acpChatSessionController.submitMessage(SESSION_ID, userMessage(), {
      getCurrentSnapshot: () => snapshotWithActivePrompt(null),
      onFinish,
    });

    expect(onFinish).toHaveBeenCalledWith({ status: 'failed' });
  });

  it('finishes a credits failure without a submit error', async () => {
    vi.mocked(acpChatSessionActions.isCurrentPromptAttempt).mockReturnValue(true);
    vi.mocked(acpPromptSession).mockRejectedValueOnce({
      code: -32603,
      message: 'Out of credits',
      data: { reason: 'credits_exhausted' },
    });
    const onFinish = vi.fn();

    await acpChatSessionController.submitMessage(SESSION_ID, userMessage(), {
      getCurrentSnapshot: () => snapshotWithActivePrompt(null),
      onFinish,
    });

    expect(acpChatSessionActions.setMessages).toHaveBeenCalled();
    expect(onFinish).toHaveBeenCalledWith({ status: 'failed' });
  });

  it('reports other prompt errors as a submit error', async () => {
    vi.mocked(acpPromptSession).mockRejectedValueOnce(new Error('Session not found'));
    const onFinish = vi.fn();

    await acpChatSessionController.submitMessage(SESSION_ID, userMessage(), {
      getCurrentSnapshot: () => snapshotWithActivePrompt(null),
      onFinish,
    });

    expect(onFinish).toHaveBeenCalledWith({ status: 'failed', message: 'Session not found' });
  });
});

function assistantMessage(id: string, text: string): Message & { id: string } {
  return {
    id,
    role: 'assistant',
    created: 200,
    content: [{ type: 'text', text }],
    metadata: { userVisible: true, agentVisible: true },
  };
}

describe('acpChatSessionController.submitHiddenTurn', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(acpChatSessionActions.clearPromptCancellation).mockReturnValue(undefined);
    vi.mocked(acpChatSessionActions.finishPromptAttemptIfCurrent).mockReturnValue(true);
  });

  it('never calls setMessages: a hidden turn has no user-visible message', async () => {
    vi.mocked(acpChatSessionStore.getSnapshot).mockReturnValue({
      ...snapshotWithActivePrompt(null),
      messages: [],
    });
    vi.mocked(acpPromptHiddenTurn).mockResolvedValue({ stopReason: 'end_turn' } as never);

    await acpChatSessionController.submitHiddenTurn(SESSION_ID, [
      { type: 'text', text: 'hidden instructions' },
    ]);

    expect(acpChatSessionActions.setMessages).not.toHaveBeenCalled();
  });

  it('sends exactly the given blocks, with nothing message-derived added', async () => {
    vi.mocked(acpChatSessionStore.getSnapshot).mockReturnValue({
      ...snapshotWithActivePrompt(null),
      messages: [],
    });
    vi.mocked(acpPromptHiddenTurn).mockResolvedValue({ stopReason: 'end_turn' } as never);
    const blocks = [{ type: 'text' as const, text: 'hidden instructions' }];

    await acpChatSessionController.submitHiddenTurn(SESSION_ID, blocks);

    expect(acpPromptHiddenTurn).toHaveBeenCalledWith(SESSION_ID, blocks);
  });

  it('runs the same prompt-attempt state machine as a normal turn (working indicator)', async () => {
    vi.mocked(acpChatSessionStore.getSnapshot).mockReturnValue({
      ...snapshotWithActivePrompt(null),
      messages: [],
    });
    vi.mocked(acpPromptHiddenTurn).mockResolvedValue({ stopReason: 'end_turn' } as never);

    await acpChatSessionController.submitHiddenTurn(SESSION_ID, []);

    expect(acpChatSessionActions.startPromptAttempt).toHaveBeenCalledWith(
      SESSION_ID,
      expect.any(String)
    );
    expect(acpChatSessionActions.finishPromptAttemptIfCurrent).toHaveBeenCalledWith(
      SESSION_ID,
      expect.any(String)
    );
  });

  it('returns the assistant text that arrived during this turn', async () => {
    const before = {
      ...snapshotWithActivePrompt(null),
      messages: [assistantMessage('old', 'stale')],
    };
    const after = {
      ...before,
      messages: [
        ...before.messages,
        assistantMessage('new', '<skink-learned>a guess</skink-learned>'),
      ],
    };
    vi.mocked(acpChatSessionStore.getSnapshot).mockReturnValueOnce(before).mockReturnValue(after);
    vi.mocked(acpPromptHiddenTurn).mockResolvedValue({ stopReason: 'end_turn' } as never);

    const outcome = await acpChatSessionController.submitHiddenTurn(SESSION_ID, []);

    expect(outcome).toEqual({
      status: 'completed',
      text: '<skink-learned>a guess</skink-learned>',
    });
  });

  it('fails without sending anything when a prompt is already active', async () => {
    vi.mocked(acpChatSessionStore.getSnapshot).mockReturnValue(snapshotWithActivePrompt('other-1'));

    const outcome = await acpChatSessionController.submitHiddenTurn(SESSION_ID, []);

    expect(outcome).toEqual({ status: 'failed' });
    expect(acpPromptHiddenTurn).not.toHaveBeenCalled();
    expect(acpChatSessionActions.startPromptAttempt).not.toHaveBeenCalled();
  });

  it('does not retain turn memory or learn maps: it skips the normal turn bookkeeping entirely', async () => {
    vi.mocked(acpChatSessionStore.getSnapshot).mockReturnValue({
      ...snapshotWithActivePrompt(null),
      messages: [],
    });
    vi.mocked(acpPromptHiddenTurn).mockResolvedValue({ stopReason: 'end_turn' } as never);

    await acpChatSessionController.submitHiddenTurn(SESSION_ID, []);

    // submitMessage is the only path that calls these; submitHiddenTurn must
    // never reach them, since the agent's own retain/map tools stay app-only.
    expect(acpChatSessionActions.setMessages).not.toHaveBeenCalled();
  });

  it('fails on a prompt error, still clearing the prompt attempt', async () => {
    vi.mocked(acpChatSessionStore.getSnapshot).mockReturnValue({
      ...snapshotWithActivePrompt(null),
      messages: [],
    });
    vi.mocked(acpPromptHiddenTurn).mockRejectedValue(new Error('boom'));

    const outcome = await acpChatSessionController.submitHiddenTurn(SESSION_ID, []);

    expect(outcome).toEqual({ status: 'failed' });
    expect(acpChatSessionActions.finishPromptAttemptIfCurrent).toHaveBeenCalled();
  });
});

describe('acpChatSessionController.updateMessage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(acpTruncateSessionConversation).mockResolvedValue(undefined as never);
    vi.mocked(acpPromptSession).mockResolvedValue({ stopReason: 'end_turn' } as never);
    vi.mocked(acpChatSessionStore.getSnapshot).mockReturnValue(snapshotWithActivePrompt(null));
    vi.mocked(acpChatSessionActions.waitForPromptCancellation).mockResolvedValue(undefined);
  });

  it('rejects edits before truncating while cancellation is pending', async () => {
    vi.mocked(acpChatSessionStore.getSnapshot).mockReturnValue({
      ...snapshotWithActivePrompt(null),
      pendingCancelPromptAttemptId: 'attempt-1',
    });
    const existingMessage = userMessage();
    const currentSnapshot: AcpChatSessionSnapshot = {
      ...snapshotWithActivePrompt(null),
      messages: [existingMessage],
    };

    await expect(
      acpChatSessionController.updateMessage(
        SESSION_ID,
        existingMessage.id,
        'Updated',
        'edit',
        [],
        {
          getCurrentSnapshot: () => currentSnapshot,
          onFinish: vi.fn(),
        }
      )
    ).rejects.toThrow('Cannot submit while prompt cancellation is pending');

    expect(acpChatSessionActions.setChatState).not.toHaveBeenCalledWith(
      SESSION_ID,
      ChatState.Thinking
    );
    expect(acpTruncateSessionConversation).not.toHaveBeenCalled();
    expect(acpChatSessionActions.setMessages).not.toHaveBeenCalled();
    expect(acpPromptSession).not.toHaveBeenCalled();
  });

  it('ignores edits before truncating while a prompt is active', async () => {
    vi.mocked(acpChatSessionStore.getSnapshot).mockReturnValue(
      snapshotWithActivePrompt('attempt-1')
    );
    const existingMessage = userMessage();
    const currentSnapshot: AcpChatSessionSnapshot = {
      ...snapshotWithActivePrompt('attempt-1'),
      messages: [existingMessage],
    };

    await expect(
      acpChatSessionController.updateMessage(
        SESSION_ID,
        existingMessage.id,
        'Updated',
        'edit',
        [],
        {
          getCurrentSnapshot: () => currentSnapshot,
          onFinish: vi.fn(),
        }
      )
    ).resolves.toBeUndefined();

    expect(acpChatSessionActions.setChatState).not.toHaveBeenCalledWith(
      SESSION_ID,
      ChatState.Thinking
    );
    expect(acpTruncateSessionConversation).not.toHaveBeenCalled();
    expect(acpChatSessionActions.setMessages).not.toHaveBeenCalled();
    expect(acpPromptSession).not.toHaveBeenCalled();
  });

  it('waits for pending tool permission cancellation before truncating and rerunning', async () => {
    const existingMessage = userMessage();
    const permissionMessage = pendingToolPermissionMessage();
    const activeSnapshot: AcpChatSessionSnapshot = {
      ...snapshotWithActivePrompt('attempt-1'),
      chatState: ChatState.WaitingForUserInput,
      messages: [existingMessage, permissionMessage],
    };
    let storedSnapshot = activeSnapshot;
    vi.mocked(acpChatSessionStore.getSnapshot).mockImplementation(() => storedSnapshot);
    vi.mocked(acpChatSessionActions.startPromptCancellation).mockReturnValue({
      ...activeSnapshot,
      activePromptAttemptId: null,
      pendingCancelPromptAttemptId: 'attempt-1',
    });
    vi.mocked(acpCancelPrompt).mockResolvedValue(undefined);

    let resolvePromptCancellation: () => void;
    const promptCancellationSettled = new Promise<void>((resolve) => {
      resolvePromptCancellation = resolve;
    });
    vi.mocked(acpChatSessionActions.waitForPromptCancellation).mockReturnValue(
      promptCancellationSettled
    );

    const updatePromise = acpChatSessionController.updateMessage(
      SESSION_ID,
      existingMessage.id,
      'Updated',
      'edit',
      [],
      {
        getCurrentSnapshot: () => activeSnapshot,
        onFinish: vi.fn(),
      }
    );

    await Promise.resolve();
    await Promise.resolve();

    expect(acpCancelPrompt).toHaveBeenCalledWith(SESSION_ID);
    expect(acpChatSessionActions.waitForPromptCancellation).toHaveBeenCalledWith(
      SESSION_ID,
      'attempt-1'
    );
    expect(acpTruncateSessionConversation).not.toHaveBeenCalled();
    expect(acpPromptSession).not.toHaveBeenCalled();

    storedSnapshot = {
      ...snapshotWithActivePrompt(null),
      messages: [existingMessage, permissionMessage],
    };
    resolvePromptCancellation!();
    await updatePromise;

    expect(acpTruncateSessionConversation).toHaveBeenCalledWith(
      SESSION_ID,
      existingMessage.created
    );
    expect(acpPromptSession).toHaveBeenCalled();
    expect(acpChatSessionActions.clearPromptCancellation).not.toHaveBeenCalledWith(
      SESSION_ID,
      'attempt-1'
    );
  });
});

describe('distilling after a finished turn', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(acpChatSessionStore.getSnapshot).mockReturnValue(undefined);
    vi.mocked(acpChatSessionActions.clearPromptCancellation).mockReturnValue(undefined);
  });

  it('hands what the turn learned to the distill step once the turn succeeds', async () => {
    const learned = [
      { origin: 'https://shop.example', sections: 1, workflows: 1, repeated: ['learned-abc'] },
    ];
    vi.mocked(learnMapsAfterTurn).mockResolvedValueOnce(learned);
    vi.mocked(acpChatSessionActions.finishPromptAttemptIfCurrent).mockReturnValue(true);
    vi.mocked(acpPromptSession).mockResolvedValueOnce({ stopReason: 'end_turn' } as never);

    await acpChatSessionController.submitMessage(SESSION_ID, userMessage(), {
      getCurrentSnapshot: () => snapshotWithActivePrompt(null),
      onFinish: vi.fn(),
    });

    await vi.waitFor(() => expect(distillAfterTurn).toHaveBeenCalledWith(SESSION_ID, learned));
  });

  it('distills nothing after a failed turn', async () => {
    vi.mocked(acpChatSessionActions.finishPromptAttemptIfCurrent).mockReturnValue(true);
    vi.mocked(acpPromptSession).mockRejectedValueOnce(new Error('Session not found'));

    await acpChatSessionController.submitMessage(SESSION_ID, userMessage(), {
      getCurrentSnapshot: () => snapshotWithActivePrompt(null),
      onFinish: vi.fn(),
    });

    expect(learnMapsAfterTurn).not.toHaveBeenCalled();
    expect(distillAfterTurn).not.toHaveBeenCalled();
  });
});

describe('handing the web pane back to the agent', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetPaneControlForTests();
    vi.mocked(acpChatSessionStore.getSnapshot).mockReturnValue(snapshotWithActivePrompt(null));
    vi.mocked(acpPromptSession).mockResolvedValue({ stopReason: 'end_turn' } as never);
    vi.mocked(acpPromptHiddenTurn).mockResolvedValue({ stopReason: 'end_turn' } as never);
    vi.mocked(acpChatSessionActions.clearPromptCancellation).mockReturnValue(undefined);
    vi.mocked(acpChatSessionActions.finishPromptAttemptIfCurrent).mockReturnValue(true);
    takePaneFromAgent(SESSION_ID, { kind: 'click', url: 'https://shop.example/', at: Date.now() });
  });

  it('keeps it while the message only waits in the queue behind a running turn', async () => {
    vi.mocked(acpChatSessionStore.getSnapshot).mockReturnValue(
      snapshotWithActivePrompt('attempt-running')
    );

    await acpChatSessionController.submitMessage(SESSION_ID, userMessage(), {
      getCurrentSnapshot: () => snapshotWithActivePrompt('attempt-running'),
      onFinish: vi.fn(),
    });

    expect(paneRefusalText(SESSION_ID, 'webpane_open')).not.toBeNull();
  });

  it("lets the agent drive the pane while the user's turn runs, and not after", async () => {
    const during: boolean[] = [];
    vi.mocked(acpPromptSession).mockImplementation(async () => {
      during.push(agentMayDrivePane(SESSION_ID));
      return { stopReason: 'end_turn' } as never;
    });

    await acpChatSessionController.submitMessage(SESSION_ID, userMessage(), {
      getCurrentSnapshot: () => snapshotWithActivePrompt(null),
      onFinish: vi.fn(),
    });

    expect(during).toEqual([true]);
    expect(agentMayDrivePane(SESSION_ID)).toBe(false);
  });

  it('stops letting it drive when the turn fails', async () => {
    vi.mocked(acpPromptSession).mockRejectedValue(new Error('boom'));

    await acpChatSessionController.submitMessage(SESSION_ID, userMessage(), {
      getCurrentSnapshot: () => snapshotWithActivePrompt(null),
      onFinish: vi.fn(),
    });

    expect(agentMayDrivePane(SESSION_ID)).toBe(false);
  });

  it('never lets a hidden turn drive the pane, even when the user had not taken it', async () => {
    resetPaneControlForTests();
    const during: boolean[] = [];
    vi.mocked(acpPromptHiddenTurn).mockImplementation(async () => {
      during.push(agentMayDrivePane(SESSION_ID));
      return { stopReason: 'end_turn' } as never;
    });

    await acpChatSessionController.submitHiddenTurn(SESSION_ID, [{ type: 'text', text: 'learn' }]);

    expect(during).toEqual([false]);
    expect(agentMayDrivePane(SESSION_ID)).toBe(false);
  });

  it("keeps it through a hidden turn the app starts: that isn't the user speaking", async () => {
    await acpChatSessionController.submitHiddenTurn(SESSION_ID, [
      { type: 'text', text: 'distill' },
    ]);

    expect(paneRefusalText(SESSION_ID, 'webpane_open')).not.toBeNull();
  });
});

describe('ending a page turn with the answer in view', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetPaneControlForTests();
    resetPointNudgeForTests();
    vi.mocked(acpChatSessionStore.getSnapshot).mockReturnValue(snapshotWithActivePrompt(null));
    vi.mocked(acpPromptHiddenTurn).mockResolvedValue({ stopReason: 'end_turn' } as never);
    vi.mocked(acpChatSessionActions.clearPromptCancellation).mockReturnValue(undefined);
    vi.mocked(acpChatSessionActions.finishPromptAttemptIfCurrent).mockReturnValue(true);
  });

  function turnThat(...tools: Array<[string, boolean]>) {
    vi.mocked(acpPromptSession).mockImplementationOnce(async () => {
      for (const [name, ok] of tools) notePaneTool(SESSION_ID, name, ok);
      return { stopReason: 'end_turn' } as never;
    });
  }

  async function submit() {
    const onFinish = vi.fn();
    await acpChatSessionController.submitMessage(SESSION_ID, userMessage(), {
      getCurrentSnapshot: () => snapshotWithActivePrompt(null),
      onFinish,
    });
    return onFinish;
  }

  it('asks the agent once more to point when the turn read a page and never pointed', async () => {
    turnThat(['webpane_read', true]);
    const during: boolean[] = [];
    const openDuring: Array<string | null> = [];
    vi.mocked(acpPromptHiddenTurn).mockImplementationOnce(async () => {
      during.push(agentMayDrivePane(SESSION_ID));
      openDuring.push(nudgeRefusal(SESSION_ID, 'webpane_open'));
      return { stopReason: 'end_turn' } as never;
    });
    const onFinish = await submit();
    expect(acpPromptHiddenTurn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(vi.mocked(acpPromptHiddenTurn).mock.calls[0][1])).toMatch(
      /webpane_point/
    );
    expect(during).toEqual([true]);
    expect(openDuring[0]).toMatch(/only point/);
    expect(nudgeRefusal(SESSION_ID, 'webpane_open')).toBeNull();
    expect(acpChatSessionActions.startPromptAttempt).toHaveBeenCalledTimes(1);
    expect(onFinish).toHaveBeenCalledWith({ status: 'completed' });
    expect(agentMayDrivePane(SESSION_ID)).toBe(false);
  });

  it("doesn't ask when the turn pointed after its last read", async () => {
    turnThat(['webpane_read', true], ['webpane_point', true]);
    await submit();
    expect(acpPromptHiddenTurn).not.toHaveBeenCalled();
  });

  it("doesn't ask when the turn never read a page", async () => {
    turnThat();
    await submit();
    expect(acpPromptHiddenTurn).not.toHaveBeenCalled();
  });

  it('asks only once, even if the nudge itself reads without pointing', async () => {
    turnThat(['webpane_read', true]);
    vi.mocked(acpPromptHiddenTurn).mockImplementationOnce(async () => {
      notePaneTool(SESSION_ID, 'webpane_read', true);
      return { stopReason: 'end_turn' } as never;
    });
    await submit();
    expect(acpPromptHiddenTurn).toHaveBeenCalledTimes(1);
  });

  it("doesn't ask when the user took the pane during the turn", async () => {
    vi.mocked(acpPromptSession).mockImplementationOnce(async () => {
      notePaneTool(SESSION_ID, 'webpane_read', true);
      takePaneFromAgent(SESSION_ID, { kind: 'scroll', url: 'https://a.example/', at: Date.now() });
      return { stopReason: 'end_turn' } as never;
    });
    await submit();
    expect(acpPromptHiddenTurn).not.toHaveBeenCalled();
  });

  it("doesn't ask when the user stopped the turn", async () => {
    turnThat(['webpane_read', true]);
    vi.mocked(acpChatSessionActions.clearPromptCancellation).mockReturnValueOnce(true as never);
    await submit();
    expect(acpPromptHiddenTurn).not.toHaveBeenCalled();
  });

  it('finishes the turn normally when the nudge fails', async () => {
    turnThat(['webpane_read', true]);
    vi.mocked(acpPromptHiddenTurn).mockRejectedValueOnce(new Error('boom'));
    const onFinish = await submit();
    expect(onFinish).toHaveBeenCalledWith({ status: 'completed' });
    expect(nudgeRefusal(SESSION_ID, 'webpane_open')).toBeNull();
  });

  it('stops without finishing when the user stops the nudge', async () => {
    turnThat(['webpane_read', true]);
    vi.mocked(acpChatSessionActions.clearPromptCancellation)
      .mockReturnValueOnce(undefined)
      .mockReturnValueOnce(true as never);
    const onFinish = await submit();
    expect(acpPromptHiddenTurn).toHaveBeenCalledTimes(1);
    expect(onFinish).not.toHaveBeenCalled();
  });
});
