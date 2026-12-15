import { v7 as uuidv7 } from 'uuid';
import type { GooseExtension } from '@aaif/goose-acp-client';
import type { ContentBlock } from '@agentclientprotocol/sdk/unstable';
import { AppEvents } from '../constants/events';
import { ChatState } from '../types/chatState';
import type { Session } from '../types/session';
import { showExtensionLoadResults } from '../utils/extensionErrorUtils';
import {
  createUserMessage,
  getPendingToolConfirmationIds,
  type ImageData,
  type Message,
} from '../types/message';
import {
  acpChatSessionActions,
  acpChatSessionStore,
  type AcpChatSessionSnapshot,
} from './chatSessionStore';
import { cancelAcpElicitationRequestsForSession } from './elicitationRequests';
import {
  formatAcpError,
  isAcpTurnError,
  parseAcpCreditsExhaustedError,
  type AcpCreditsExhaustedError,
} from './errors';
import { cancelAcpPermissionRequestsForSession } from './permissionRequests';
import { acpCancelPrompt, acpPromptHiddenTurn, acpPromptSession } from './prompt';
import { discardPendingTurn, retainAfterSuccessfulTurn } from '../skink/memory/turnMemory';
import { discardMapTurn, learnMapsAfterTurn, startMapTurn } from './mapInduction';
import { endSearchTrailTurn, startSearchTrailTurn } from './searchTrail';
import { distillAfterTurn } from './distill';
import { agentMayDrivePane, endAgentTurnOnPane, letAgentDrivePane } from './paneControl';
import {
  endPointNudge,
  endPointTurn,
  pointNudgeBlocks,
  pointNudgeNeeded,
  startPointNudge,
  startPointTurn,
} from './pointNudge';
import {
  acpForkSession,
  acpLoadSession,
  acpNewSession,
  acpTruncateSessionConversation,
  isAcpSessionLoadInFlight,
  sessionInfoToSession,
  type AcpRecipeOptions,
} from './sessions';

export interface AcpLoadSessionOptions {
  onSessionLoaded?: () => void;
}

export interface AcpSnapshotOptions {
  getCurrentSnapshot(): AcpChatSessionSnapshot | undefined;
}

export type PromptOutcome = { status: 'completed' } | { status: 'failed'; message?: string };

export interface AcpSubmitMessageOptions extends AcpSnapshotOptions {
  onFinish(outcome: PromptOutcome): void | Promise<void>;
}

export interface AcpChatSessionController {
  createSession(
    cwd: string,
    gooseExtensions: GooseExtension[] | undefined,
    recipe?: AcpRecipeOptions
  ): Promise<Session>;
  loadSession(sessionId: string, options?: AcpLoadSessionOptions): Promise<void>;
  restoreSession(sessionId: string): Promise<void>;
  submitMessage(
    sessionId: string,
    userMessage: Message,
    options: AcpSubmitMessageOptions
  ): Promise<void>;
  submitHiddenTurn(sessionId: string, blocks: ContentBlock[]): Promise<HiddenTurnOutcome>;
  stop(sessionId: string): void;
  updateMessage(
    sessionId: string,
    messageId: string,
    newContent: string,
    editType: 'fork' | 'edit',
    retainedImages: ImageData[],
    options: AcpSubmitMessageOptions
  ): Promise<void>;
}

function createAcpCreditsExhaustedMessage(error: AcpCreditsExhaustedError): Message {
  return {
    id: uuidv7(),
    role: 'assistant',
    created: Math.floor(Date.now() / 1000),
    content: [
      {
        type: 'systemNotification',
        notificationType: 'creditsExhausted',
        msg: error.message,
        ...(error.url ? { data: { top_up_url: error.url } } : {}),
      },
    ],
    metadata: { userVisible: true, agentVisible: false },
  };
}

function assertNoPendingPromptCancellation(sessionId: string): void {
  const snapshot = acpChatSessionStore.getSnapshot(sessionId);
  if (snapshot?.pendingCancelPromptAttemptId) {
    throw new Error('Cannot submit while prompt cancellation is pending');
  }
}

async function forkSessionWithEditedMessage(
  sessionId: string,
  message: Message,
  editedMessage: string,
  editedImages: ImageData[]
): Promise<void> {
  const targetSessionId = await acpForkSession(sessionId, message.created);

  const event = new CustomEvent(AppEvents.SESSION_FORKED, {
    detail: {
      newSessionId: targetSessionId,
      shouldStartAgent: true,
      editedMessage,
      editedImages,
    },
  });
  window.dispatchEvent(event);
}

async function createSession(
  cwd: string,
  gooseExtensions: GooseExtension[] | undefined,
  recipe?: AcpRecipeOptions
): Promise<Session> {
  const { sessionId, sessionInfo, meta } = await acpNewSession(cwd, gooseExtensions, recipe);
  const session = sessionInfoToSession(sessionInfo, meta);

  showExtensionLoadResults(meta.extensionResults);
  window.dispatchEvent(
    new CustomEvent(AppEvents.SESSION_EXTENSIONS_LOADED, { detail: { sessionId } })
  );
  acpChatSessionActions.finishSessionLoad(sessionId, session);

  return session;
}

async function loadSession(sessionId: string, options: AcpLoadSessionOptions = {}): Promise<void> {
  const cached = acpChatSessionStore.getSnapshot(sessionId);
  if (cached?.session && !cached.sessionLoadError) {
    window.dispatchEvent(
      new CustomEvent(AppEvents.SESSION_EXTENSIONS_LOADED, { detail: { sessionId } })
    );
    options.onSessionLoaded?.();
    return;
  }

  await loadSessionFromServer(sessionId, options);
}

async function restoreSession(sessionId: string): Promise<void> {
  await loadSessionFromServer(sessionId);
}

async function loadSessionFromServer(
  sessionId: string,
  options: AcpLoadSessionOptions = {}
): Promise<void> {
  if (!isAcpSessionLoadInFlight(sessionId)) {
    acpChatSessionActions.startSessionLoad(sessionId);
  }

  try {
    const { sessionInfo, meta } = await acpLoadSession(sessionId);

    showExtensionLoadResults(meta.extensionResults);
    window.dispatchEvent(
      new CustomEvent(AppEvents.SESSION_EXTENSIONS_LOADED, { detail: { sessionId } })
    );
    acpChatSessionActions.finishSessionLoad(sessionId, sessionInfoToSession(sessionInfo, meta));
    options.onSessionLoaded?.();
  } catch (error) {
    console.error('Failed to load ACP session:', error);
    acpChatSessionActions.failSessionLoad(sessionId, formatAcpError(error));
  }
}

async function submitMessage(
  sessionId: string,
  userMessage: Message,
  options: AcpSubmitMessageOptions
): Promise<void> {
  assertNoPendingPromptCancellation(sessionId);

  const snapshot = acpChatSessionStore.getSnapshot(sessionId);
  if (snapshot?.activePromptAttemptId) {
    discardPendingTurn(sessionId, userMessage);
    return;
  }

  const promptAttemptId = uuidv7();
  acpChatSessionActions.startPromptAttempt(sessionId, promptAttemptId);

  try {
    // Inside the try, so the finally turns the switch off however the turn ends.
    letAgentDrivePane(sessionId, 'turn');
    startMapTurn(sessionId, userMessage);
    if (userMessage.id) startSearchTrailTurn(sessionId, userMessage.id);
    startPointTurn(sessionId);
    await acpPromptSession(sessionId, userMessage);
    if (acpChatSessionActions.clearPromptCancellation(sessionId, promptAttemptId)) {
      return;
    }
    if (await nudgedToPoint(sessionId, promptAttemptId)) return;
    if (acpChatSessionActions.finishPromptAttemptIfCurrent(sessionId, promptAttemptId)) {
      retainAfterSuccessfulTurn(sessionId, userMessage);
      void learnMapsAfterTurn(sessionId)
        .then((learned) => distillAfterTurn(sessionId, learned))
        .catch((error) => console.warn('Failed to distill the finished turn:', error));
      void options.onFinish({ status: 'completed' });
    }
  } catch (error) {
    if (acpChatSessionActions.clearPromptCancellation(sessionId, promptAttemptId)) {
      return;
    }

    const creditsExhaustedError = parseAcpCreditsExhaustedError(error);
    if (creditsExhaustedError) {
      if (!acpChatSessionActions.isCurrentPromptAttempt(sessionId, promptAttemptId)) {
        return;
      }

      const messages = [
        ...(options.getCurrentSnapshot()?.messages ?? []),
        createAcpCreditsExhaustedMessage(creditsExhaustedError),
      ];
      acpChatSessionActions.setMessages(sessionId, messages);
      if (acpChatSessionActions.finishPromptAttemptIfCurrent(sessionId, promptAttemptId)) {
        void options.onFinish({ status: 'failed' });
      }
      return;
    }

    const message = isAcpTurnError(error) ? undefined : formatAcpError(error);
    if (acpChatSessionActions.finishPromptAttemptIfCurrent(sessionId, promptAttemptId)) {
      void options.onFinish({ status: 'failed', message });
    }
  } finally {
    // retainAfterSuccessfulTurn (above) only reads this submit's turn; this
    // is what actually clears it, on every exit (success, cancel, failure).
    discardPendingTurn(sessionId, userMessage);
    discardMapTurn(sessionId);
    endSearchTrailTurn(sessionId);
    endPointTurn(sessionId);
    endAgentTurnOnPane(sessionId);
  }
}

/**
 * When the turn read a page and never pointed at what it found, asks the
 * agent once, inside the same turn and while it may still drive the pane, to
 * point at it. Returns true when the user stopped the turn meanwhile.
 */
async function nudgedToPoint(sessionId: string, promptAttemptId: string): Promise<boolean> {
  if (!pointNudgeNeeded(sessionId) || !agentMayDrivePane(sessionId)) return false;
  endPointTurn(sessionId);
  startPointNudge(sessionId);
  try {
    await acpPromptHiddenTurn(sessionId, pointNudgeBlocks());
  } catch (error) {
    console.warn('The nudge to point at the answer failed:', error);
  } finally {
    endPointNudge(sessionId);
  }
  return Boolean(acpChatSessionActions.clearPromptCancellation(sessionId, promptAttemptId));
}

export type HiddenTurnOutcome = { status: 'completed'; text: string } | { status: 'failed' };

function rawAssistantText(messages: Message[]): string {
  return messages
    .filter((message) => message.role === 'assistant')
    .flatMap((message) => message.content)
    .filter((content): content is { type: 'text'; text: string } => content.type === 'text')
    .map((content) => content.text)
    .join('');
}

/**
 * Sends a prompt that never reaches the UI as a user message (SKK-57): no
 * createUserMessage, no acpChatSessionActions.setMessages. It still runs the
 * same prompt-attempt state machine as submitMessage, so the working
 * indicator shows and the agent's reply streams in exactly like a normal
 * turn, but it skips turn-memory's retain and map induction, which only ever
 * run from submitMessage's own typed-turn bookkeeping.
 */
async function submitHiddenTurn(
  sessionId: string,
  blocks: ContentBlock[]
): Promise<HiddenTurnOutcome> {
  const snapshot = acpChatSessionStore.getSnapshot(sessionId);
  if (snapshot?.activePromptAttemptId || snapshot?.pendingCancelPromptAttemptId) {
    return { status: 'failed' };
  }

  const promptAttemptId = uuidv7();
  const messagesBefore = snapshot?.messages.length ?? 0;
  acpChatSessionActions.startPromptAttempt(sessionId, promptAttemptId);

  try {
    await acpPromptHiddenTurn(sessionId, blocks);
    if (acpChatSessionActions.clearPromptCancellation(sessionId, promptAttemptId)) {
      return { status: 'failed' };
    }
    if (!acpChatSessionActions.finishPromptAttemptIfCurrent(sessionId, promptAttemptId)) {
      return { status: 'failed' };
    }
    const messagesAfter = acpChatSessionStore.getSnapshot(sessionId)?.messages ?? [];
    return { status: 'completed', text: rawAssistantText(messagesAfter.slice(messagesBefore)) };
  } catch {
    if (!acpChatSessionActions.clearPromptCancellation(sessionId, promptAttemptId)) {
      acpChatSessionActions.finishPromptAttemptIfCurrent(sessionId, promptAttemptId);
    }
    return { status: 'failed' };
  } finally {
    // A hidden turn never turns the switch on, but a Yes on a card it asked
    // can; that ends with the turn too.
    endAgentTurnOnPane(sessionId);
  }
}

function stop(sessionId: string): void {
  const snapshot = acpChatSessionStore.getSnapshot(sessionId);
  const storedPromptAttemptId = snapshot?.activePromptAttemptId;
  const hasStoredAcpPrompt = storedPromptAttemptId !== null && storedPromptAttemptId !== undefined;

  if (hasStoredAcpPrompt) {
    acpChatSessionActions.startPromptCancellation(sessionId, storedPromptAttemptId);
    cancelAcpPermissionRequestsForSession(sessionId);
    cancelAcpElicitationRequestsForSession(sessionId);
    acpCancelPrompt(sessionId).catch((error) => {
      console.warn('Failed to cancel ACP prompt:', error);
    });
    return;
  }

  // A session load has nothing to cancel; ending it here would leave the replay fast path.
  if (snapshot?.chatState === ChatState.LoadingConversation) {
    return;
  }

  acpChatSessionActions.setChatState(sessionId, ChatState.Idle);
}

async function updateMessage(
  sessionId: string,
  messageId: string,
  newContent: string,
  editType: 'fork' | 'edit',
  retainedImages: ImageData[],
  options: AcpSubmitMessageOptions
): Promise<void> {
  assertNoPendingPromptCancellation(sessionId);

  const currentSnapshot = options.getCurrentSnapshot();
  const storedSnapshot = acpChatSessionStore.getSnapshot(sessionId);
  const activePromptAttemptId = storedSnapshot?.activePromptAttemptId;
  const currentMessages = currentSnapshot?.messages ?? [];
  const message = currentMessages.find((m) => m.id === messageId);

  if (!message) {
    throw new Error(`Message with id ${messageId} not found in current messages`);
  }

  if (editType === 'fork') {
    await forkSessionWithEditedMessage(sessionId, message, newContent, retainedImages);
    return;
  }

  const editSnapshot = currentSnapshot ?? storedSnapshot;
  const isPendingToolPermission =
    editSnapshot?.chatState === ChatState.WaitingForUserInput &&
    getPendingToolConfirmationIds(editSnapshot?.messages ?? []).size > 0;
  const isIdle = editSnapshot?.chatState === ChatState.Idle;
  const pendingToolPermissionPromptAttemptId = isPendingToolPermission
    ? activePromptAttemptId
    : undefined;
  const canEditInPlace = isIdle || pendingToolPermissionPromptAttemptId != null;

  if (!canEditInPlace) {
    return;
  }

  if (pendingToolPermissionPromptAttemptId != null) {
    const cancellation = acpChatSessionActions.startPromptCancellation(
      sessionId,
      pendingToolPermissionPromptAttemptId
    );
    if (!cancellation) {
      throw new Error('Cannot update message while prompt is active');
    }

    const promptCancellationSettled = acpChatSessionActions.waitForPromptCancellation(
      sessionId,
      pendingToolPermissionPromptAttemptId
    );

    try {
      await acpCancelPrompt(sessionId);
    } catch {
      acpChatSessionActions.restorePromptCancellation(
        sessionId,
        pendingToolPermissionPromptAttemptId
      );
      throw new Error('Cannot update message because the active prompt could not be cancelled');
    }

    cancelAcpPermissionRequestsForSession(sessionId);
    cancelAcpElicitationRequestsForSession(sessionId);
    await promptCancellationSettled;
  }

  acpChatSessionActions.setChatState(sessionId, ChatState.Thinking);

  try {
    await acpTruncateSessionConversation(sessionId, message.created);

    const truncatedMessages = currentMessages.filter((m) => m.created < message.created);
    const updatedUserMessage = createUserMessage(newContent, retainedImages);

    const messagesForUI = [...truncatedMessages, updatedUserMessage];
    acpChatSessionActions.setMessages(sessionId, messagesForUI);

    await submitMessage(sessionId, updatedUserMessage, options);
  } catch (error) {
    acpChatSessionActions.setChatState(sessionId, ChatState.Idle);
    throw error;
  }
}

export const acpChatSessionController: AcpChatSessionController = {
  createSession,
  loadSession,
  restoreSession,
  submitMessage,
  submitHiddenTurn,
  stop,
  updateMessage,
};
