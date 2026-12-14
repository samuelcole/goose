import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../types/message';
import type { MemoryBridge } from './types';
import { resetMemoryBridgeForTests } from './memoryBridge';
import { discardPendingTurn, markTypedSubmission, resetTurnMemoryForTests } from './turnMemory';

const request = vi.fn().mockResolvedValue({ stopReason: 'end_turn' });
let releaseClient: () => void = () => {};

vi.mock('../../acp/acpConnection', () => ({
  getAcpClient: () =>
    new Promise((resolve) => {
      releaseClient = () => resolve({ connection: { agent: { request } } });
    }),
}));

vi.mock('../../acp/mcpAppModelContext', () => ({
  takePendingMcpAppModelContext: () => [],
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

describe('a duplicate submit of the same typed text', () => {
  beforeEach(() => {
    resetTurnMemoryForTests();
    resetMemoryBridgeForTests();
    request.mockClear();
    const memory: MemoryBridge = {
      getSettings: vi.fn().mockResolvedValue({ backend: 'milamem', mode: 'turn' }),
      getState: vi.fn(),
      retryInstall: vi.fn(),
      noteTyped: vi.fn().mockResolvedValue(undefined),
      listMaps: vi.fn().mockResolvedValue(null),
      putMap: vi.fn().mockResolvedValue(false),
      deleteMap: vi.fn().mockResolvedValue(false),
      getSiteTool: vi.fn().mockResolvedValue(null),
      putSiteTool: vi.fn().mockResolvedValue(false),
      deleteSiteTool: vi.fn().mockResolvedValue(false),
      onModelRequest: vi.fn(() => () => {}),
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
      retainObserved: vi.fn().mockResolvedValue(undefined),
      retainInferred: vi.fn().mockResolvedValue(undefined),
      retainConversation: vi.fn(),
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
  it('leaves the turn with the prompt that started first', async () => {
    markTypedSubmission(SESSION_ID, TEXT);

    const sending = acpPromptSession(SESSION_ID, userMessage('first'));
    discardPendingTurn(SESSION_ID, userMessage('duplicate'));
    releaseClient();
    await sending;

    const prompt = request.mock.calls[0][1].prompt as Array<{ type: string }>;
    expect(prompt.filter((block) => block.type === 'resource')).toHaveLength(1);
  });
});
