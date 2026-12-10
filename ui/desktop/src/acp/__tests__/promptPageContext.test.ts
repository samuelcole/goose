import { describe, expect, it, vi } from 'vitest';
import type { Message } from '../../types/message';

const request = vi.fn(async () => ({ stopReason: 'end_turn' }));
vi.mock('../acpConnection', () => ({
  getAcpClient: async () => ({ connection: { agent: { request } } }),
}));
vi.mock('../../skink/memory/turnMemory', () => ({ takeTurnRecallBlocks: async () => [] }));
vi.mock('../mcpAppModelContext', () => ({ takePendingMcpAppModelContext: () => [] }));
vi.mock('../siteToolsIndex', () => ({
  siteToolsModelContext: async (sessionId: string) =>
    sessionId === 's1' ? [{ type: 'text', text: 'Your tools: find_orders on etsy.com.' }] : [],
}));
vi.mock('../webPane', () => ({
  webPaneModelContext: (sessionId: string) =>
    sessionId === 's1' ? [{ type: 'text', text: 'The user has https://www.etsy.com/ open.' }] : [],
}));

const { acpPromptSession } = await import('../prompt');

const message: Message = {
  id: 'm1',
  role: 'user',
  created: 1,
  content: [{ type: 'text', text: 'can you find a present for my sister?' }],
  metadata: { userVisible: true, agentVisible: true },
};

describe('a prompt sent while a web pane is open', () => {
  it('tells the agent which page is open, before what the user said', async () => {
    await acpPromptSession('s1', message);

    expect(request).toHaveBeenCalledWith(expect.anything(), {
      sessionId: 's1',
      prompt: [
        { type: 'text', text: 'Your tools: find_orders on etsy.com.' },
        { type: 'text', text: 'The user has https://www.etsy.com/ open.' },
        { type: 'text', text: 'can you find a present for my sister?' },
      ],
    });
  });
});
