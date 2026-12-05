import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../types/message';
import type { MemoryBridge, MemorySettings } from './types';
import { resetMemoryBridgeForTests } from './memoryBridge';
import {
  discardPendingTurn,
  markNonTypedSubmission,
  markTypedSubmission,
  resetTurnMemoryForTests,
  retainAfterSuccessfulTurn,
  takeTurnRecallBlocks,
} from './turnMemory';

// Reproduces ChatInput's real queueing behavior: while turn A is still
// running (isSubmissionBusy), a second typed message is queued and only
// reaches BaseChat's submit call site (markTypedSubmission) once it's
// actually sent - which can happen before chatSessionController finishes
// retaining/discarding A's own turn.
const SESSION_ID = 'session-1';

function userMessage(id: string, text: string): Message {
  return {
    id,
    role: 'user',
    created: 1,
    content: [{ type: 'text', text }],
    metadata: { userVisible: true, agentVisible: true },
  };
}

function installBridge(bridge: Partial<MemoryBridge>): void {
  Object.defineProperty(window, 'electron', {
    writable: true,
    value: { ...window.electron, memory: bridge },
  });
}

describe('two overlapping turns on the same session', () => {
  let recallForTurn: MemoryBridge['recallForTurn'];
  let retainUserTurn: MemoryBridge['retainUserTurn'];

  beforeEach(() => {
    resetTurnMemoryForTests();
    resetMemoryBridgeForTests();
    recallForTurn = vi.fn().mockResolvedValue([]);
    retainUserTurn = vi.fn().mockResolvedValue(undefined);
    const settings: MemorySettings = { backend: 'milamem', mode: 'turn' };
    installBridge({
      getSettings: vi.fn().mockResolvedValue(settings),
      recallForTurn,
      retainUserTurn,
    });
  });

  it("retains the first turn's own text, then recalls and retains the queued turn's own text", async () => {
    const messageA = userMessage('a', 'first message');
    const messageB = userMessage('b', 'second message');

    // Turn A is typed and its prompt is sent.
    markTypedSubmission(SESSION_ID, 'first message');
    await takeTurnRecallBlocks(SESSION_ID, messageA);

    // While A is still in flight, the user types and sends a second message;
    // ChatInput queues it and only calls the submit call site once it's
    // actually dispatched, which this models directly.
    markTypedSubmission(SESSION_ID, 'second message');

    // A finishes (chatSessionController's real call order: retain, then the
    // finally block's discard).
    retainAfterSuccessfulTurn(SESSION_ID, messageA);
    discardPendingTurn(SESSION_ID, messageA);

    await vi.waitFor(() => expect(retainUserTurn).toHaveBeenCalledTimes(1));
    expect(retainUserTurn).toHaveBeenCalledWith(SESSION_ID, 'first message');

    // B's own prompt is sent next; it must still recall and retain under its
    // own text, not find nothing because A's completion consumed it.
    await takeTurnRecallBlocks(SESSION_ID, messageB);
    expect(recallForTurn).toHaveBeenCalledWith(SESSION_ID, 'second message');

    retainAfterSuccessfulTurn(SESSION_ID, messageB);
    discardPendingTurn(SESSION_ID, messageB);

    await vi.waitFor(() => expect(retainUserTurn).toHaveBeenCalledTimes(2));
    expect(retainUserTurn).toHaveBeenLastCalledWith(SESSION_ID, 'second message');
  });

  it('retains nothing for a non-typed turn even if a typed turn is queued behind it, and the queued turn still gets its own recall and retain', async () => {
    const messageA = userMessage('a', 'fragment text');
    const messageB = userMessage('b', 'second message');

    // Turn A is a fragment append (non-typed), prompt sent.
    markNonTypedSubmission(SESSION_ID, 'fragment text');
    await takeTurnRecallBlocks(SESSION_ID, messageA);

    // A typed message gets queued and sent while A is still in flight.
    markTypedSubmission(SESSION_ID, 'second message');

    retainAfterSuccessfulTurn(SESSION_ID, messageA);
    discardPendingTurn(SESSION_ID, messageA);

    await Promise.resolve();
    await Promise.resolve();
    expect(retainUserTurn).not.toHaveBeenCalled();

    const blocks = await takeTurnRecallBlocks(SESSION_ID, messageB);
    expect(recallForTurn).toHaveBeenCalledWith(SESSION_ID, 'second message');
    expect(blocks).toEqual([]); // no memories configured in this test, but recall did run for B

    retainAfterSuccessfulTurn(SESSION_ID, messageB);
    discardPendingTurn(SESSION_ID, messageB);

    await vi.waitFor(() => expect(retainUserTurn).toHaveBeenCalledTimes(1));
    expect(retainUserTurn).toHaveBeenCalledWith(SESSION_ID, 'second message');
  });

  it("a submission dropped before it ever sends a prompt doesn't block a later, different message's recall or retain", async () => {
    const droppedMessage = userMessage('dropped', 'dropped text');
    const messageB = userMessage('b', 'second message');

    // Marked, but its submitMessage call is dropped (another prompt already
    // active) before acpPromptSession - and therefore takeTurnRecallBlocks -
    // ever runs for it.
    markTypedSubmission(SESSION_ID, 'dropped text');
    discardPendingTurn(SESSION_ID, droppedMessage);

    markTypedSubmission(SESSION_ID, 'second message');
    await takeTurnRecallBlocks(SESSION_ID, messageB);
    expect(recallForTurn).toHaveBeenCalledWith(SESSION_ID, 'second message');

    retainAfterSuccessfulTurn(SESSION_ID, messageB);
    discardPendingTurn(SESSION_ID, messageB);
    await vi.waitFor(() =>
      expect(retainUserTurn).toHaveBeenCalledWith(SESSION_ID, 'second message')
    );
  });
});
