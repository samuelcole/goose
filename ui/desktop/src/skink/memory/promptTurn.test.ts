import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../types/message';
import type { MemoryBridge } from './types';
import { resetMemoryBridgeForTests } from './memoryBridge';
import { discardPendingTurn, markTypedSubmission, resetTurnMemoryForTests } from './turnMemory';

const request = vi.fn().mockResolvedValue({ stopReason: 'end_turn' });

vi.mock('../../acp/acpConnection', () => ({
  getAcpClient: async () => ({ connection: { agent: { request } } }),
}));

vi.mock('../../acp/mcpAppModelContext', () => ({
  takePendingMcpAppModelContext: () => [],
}));

let memoryAttached: Promise<void> = Promise.resolve();
vi.mock('./memoryAttachWait', () => ({
  whenMemoryAttached: () => memoryAttached,
}));

const { acpPromptSession } = await import('../../acp/prompt');

const SESSION_ID = 'session-1';
const TEXT = 'point me at something to read tonight';

function userMessage(id: string): Message {
  return {
    id,
    role: 'user',
    created: 1,
    content: [{ type: 'text', text: TEXT }],
    metadata: { userVisible: true, agentVisible: true },
  };
}

describe('sending a typed prompt', () => {
  beforeEach(() => {
    resetTurnMemoryForTests();
    resetMemoryBridgeForTests();
    request.mockClear();
    memoryAttached = Promise.resolve();
    const memory: MemoryBridge = {
      getSettings: vi.fn().mockResolvedValue({ backend: 'milamem', mode: 'turn' }),
      recallForTurn: vi.fn().mockResolvedValue([
        {
          content: 'I read best in the evening.',
          provenance: {
            source: 'import',
            chat_id: 'import',
            at: '2026-01-01T00:00:00Z',
            site: null,
            fragment: null,
          },
        },
      ]),
      retainUserTurn: vi.fn().mockResolvedValue(undefined),
    };
    Object.defineProperty(window, 'electron', {
      writable: true,
      value: { ...window.electron, memory },
    });
  });

  // A chat's first message is auto-submitted, and in development React runs
  // that effect twice. The second submit is dropped because a prompt is
  // already active, and drops its turn by text; that must not take the turn
  // the prompt that is actually being sent was marked with.
  it('keeps its turn when a duplicate submit of the same text is dropped', async () => {
    markTypedSubmission(SESSION_ID, TEXT);

    const sending = acpPromptSession(SESSION_ID, userMessage('first'));
    discardPendingTurn(SESSION_ID, userMessage('duplicate'));
    await sending;

    const prompt = request.mock.calls[0][1].prompt as Array<{ type: string }>;
    expect(prompt.filter((block) => block.type === 'resource')).toHaveLength(1);
  });

  it('sends the prompt only once the memory extensions have attached', async () => {
    let attach: () => void = () => {};
    memoryAttached = new Promise((resolve) => {
      attach = resolve;
    });
    markTypedSubmission(SESSION_ID, TEXT);

    const sending = acpPromptSession(SESSION_ID, userMessage('first'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(request).not.toHaveBeenCalled();

    attach();
    await sending;
    expect(request).toHaveBeenCalledTimes(1);
  });
});
