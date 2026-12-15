import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../types/message';
import { deriveMessageRowContexts } from '../../components/messageRowContext';
import { resetMemoryBridgeForTests } from './memoryBridge';
import { markTypedSubmission, resetTurnMemoryForTests, takeTurnRecallBlocks } from './turnMemory';
import type { MemoryBridge, MemorySettings, RecalledMemory } from './types';

function installBridge(bridge: Partial<MemoryBridge>): void {
  Object.defineProperty(window, 'electron', {
    writable: true,
    value: { ...window.electron, memory: bridge },
  });
}

function userMessage(id: string, text: string): Message {
  return {
    id,
    role: 'user',
    created: 1,
    content: [{ type: 'text', text }],
    metadata: { userVisible: true, agentVisible: true },
  };
}

function assistantMessage(id: string, text: string): Message {
  return {
    id,
    role: 'assistant',
    created: 2,
    content: [{ type: 'text', text }],
    metadata: { userVisible: true, agentVisible: true },
  };
}

describe('deriveMessageRowContexts exposes recalled memories to the receipt', () => {
  beforeEach(() => {
    resetTurnMemoryForTests();
    resetMemoryBridgeForTests();
  });

  it("carries a turn's recalled memories on its rows once stashed by message id", async () => {
    const memories: RecalledMemory[] = [
      {
        content: 'Prefers aisle seats.',
        provenance: { source: 'user_turn', chat_id: 'c', at: 't', site: null, fragment: null },
      },
    ];
    const settings: MemorySettings = { backend: 'milamem', mode: 'turn' };
    installBridge({
      getSettings: vi.fn().mockResolvedValue(settings),
      recallForTurn: vi.fn().mockResolvedValue(memories),
      retainUserTurn: vi.fn(),
    });

    markTypedSubmission('session-1', 'book my flight');
    await takeTurnRecallBlocks('session-1', userMessage('u1', 'book my flight'));

    const contexts = deriveMessageRowContexts(
      [userMessage('u1', 'book my flight'), assistantMessage('a1', 'Booked.')],
      'session-1'
    );

    expect(contexts[1].turn.recalledMemories).toEqual(memories);
    expect(contexts[0].turn.recalledMemories).toBeUndefined();
  });

  it('omits recalledMemories entirely when nothing was recalled', () => {
    resetTurnMemoryForTests();
    markTypedSubmission('session-x', 'hi');

    const contexts = deriveMessageRowContexts(
      [userMessage('u2', 'hi'), assistantMessage('a2', 'hey')],
      'session-x'
    );

    expect(contexts[1].turn).toEqual({ request: 'hi', earlierMessages: 1 });
    expect('recalledMemories' in contexts[1].turn).toBe(false);
  });
});
