import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContentBlock } from '@agentclientprotocol/sdk/unstable';
import type { Message } from '../../types/message';

const request = vi.fn(async (..._args: unknown[]) => ({ stopReason: 'end_turn' }));
const steer = vi.fn(async (..._args: unknown[]) => ({}));
vi.mock('../acpConnection', () => ({
  getAcpClient: async () => ({
    connection: { agent: { request } },
    goose: { sessionSteer_unstable: steer },
  }),
}));
vi.mock('../../skink/memory/turnMemory', () => ({ takeTurnRecallBlocks: async () => [] }));
vi.mock('../mcpAppModelContext', () => ({ takePendingMcpAppModelContext: () => [] }));

const resource = (uri: string, text: string): ContentBlock => ({
  type: 'resource',
  resource: { uri, mimeType: 'text/plain', text },
  annotations: { audience: ['assistant'] },
});

let catalog = 'Your own tools: etsy.com search_marketplace';
let page = 'Address: https://www.rottentomatoes.com/m/whiplash';
vi.mock('../siteToolsIndex', () => ({
  siteToolsModelContext: async () => [resource('skink://site-tools', catalog)],
}));
vi.mock('../webPane', () => ({
  webPaneModelContext: () => [resource('skink://web-pane/page', page)],
}));

const { acpPromptSession, acpSteerSession } = await import('../prompt');
const { forgetStandingContext } = await import('../standingContext');

const typed = (text: string): Message => ({
  id: text,
  role: 'user',
  created: 1,
  content: [{ type: 'text', text }],
  metadata: { userVisible: true, agentVisible: true },
});

function sentUris(call: number): string[] {
  const params = request.mock.calls[call][1] as { prompt: ContentBlock[] };
  return params.prompt.map((block) =>
    block.type === 'resource' ? block.resource.uri : `text:${(block as { text: string }).text}`
  );
}

describe('context the chat already has is not sent again with every message', () => {
  beforeEach(() => {
    request.mockClear();
    steer.mockClear();
    catalog = 'Your own tools: etsy.com search_marketplace';
    page = 'Address: https://www.rottentomatoes.com/m/whiplash';
    forgetStandingContext('s1');
    forgetStandingContext('s2');
  });

  it('sends the site tools and the open page once, then only the new message', async () => {
    await acpPromptSession('s1', typed('how is whiplash?'));
    await acpPromptSession('s1', typed('what did critics say about the ending?'));

    expect(sentUris(0)).toEqual([
      'skink://site-tools',
      'skink://web-pane/page',
      'text:how is whiplash?',
    ]);
    expect(sentUris(1)).toEqual(['text:what did critics say about the ending?']);
  });

  it('sends each again when it changes', async () => {
    await acpPromptSession('s1', typed('first'));
    page = 'Address: https://www.newyorker.com/culture/whiplash-review';
    await acpPromptSession('s1', typed('second'));
    catalog = 'Your own tools: etsy.com search_marketplace, imdb.com get_cast';
    await acpPromptSession('s1', typed('third'));

    expect(sentUris(1)).toEqual(['skink://web-pane/page', 'text:second']);
    expect(sentUris(2)).toEqual(['skink://site-tools', 'text:third']);
  });

  it('keeps each chat separate', async () => {
    await acpPromptSession('s1', typed('one'));
    await acpPromptSession('s2', typed('two'));

    expect(sentUris(1)).toEqual(['skink://site-tools', 'skink://web-pane/page', 'text:two']);
  });

  it('sends them again after the chat is compacted', async () => {
    await acpPromptSession('s1', typed('before'));
    forgetStandingContext('s1');
    await acpPromptSession('s1', typed('after'));

    expect(sentUris(1)).toEqual(['skink://site-tools', 'skink://web-pane/page', 'text:after']);
  });

  it('sends them again when the message carrying them failed', async () => {
    request.mockRejectedValueOnce(new Error('connection lost'));
    await expect(acpPromptSession('s1', typed('lost'))).rejects.toThrow('connection lost');
    await acpPromptSession('s1', typed('retry'));

    expect(sentUris(1)).toEqual(['skink://site-tools', 'skink://web-pane/page', 'text:retry']);
  });

  it('steers the open page into a running turn only when it changed', async () => {
    await acpPromptSession('s1', typed('start'));
    await acpSteerSession('s1', typed('also this'), 'run-1');
    page = 'Address: https://www.rogerebert.com/reviews/whiplash-2014';
    await acpSteerSession('s1', typed('and this'), 'run-1');

    const steered = steer.mock.calls.map(
      (call) =>
        (call[0] as { prompt: ContentBlock[] }).prompt.map((block) =>
          block.type === 'resource' ? block.resource.uri : 'text'
        ) as string[]
    );
    expect(steered).toEqual([['text'], ['skink://web-pane/page', 'text']]);
  });
});
