import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionNotification } from '@agentclientprotocol/sdk/unstable';

const getSiteServer = vi.fn();
vi.mock('../webPane', () => ({ getSiteServer }));

const containsRecalled = vi.fn().mockResolvedValue(false);
vi.mock('../../skink/memory/disclosureGuard', async () => {
  const actual = await vi.importActual<typeof import('../../skink/memory/disclosureGuard')>(
    '../../skink/memory/disclosureGuard'
  );
  return { ...actual, getDisclosureBridge: () => ({ containsRecalled }) };
});

const receipts = await import('../siteReceipts');
const {
  noteSiteServerToolUpdate,
  noteToolCallDeclined,
  noteWithheldSiteCall,
  recordSiteServerCall,
  resetSiteServerReceiptsForTests,
} = await import('../siteServerReceipts');

function toolCall(
  toolCallId: string,
  extensionName: string,
  rawInput: Record<string, unknown>,
  status: 'pending' | 'completed' = 'pending'
): SessionNotification {
  return {
    sessionId: 's1',
    update: {
      sessionUpdate: 'tool_call',
      toolCallId,
      title: 'search_passages',
      status,
      rawInput,
      _meta: { goose: { toolCall: { toolName: 'search_passages', extensionName } } },
    },
  } as SessionNotification;
}

function finished(toolCallId: string, status: 'completed' | 'failed'): SessionNotification {
  return {
    sessionId: 's1',
    update: { sessionUpdate: 'tool_call_update', toolCallId, status },
  } as SessionNotification;
}

describe('site server receipts', () => {
  beforeEach(() => {
    localStorage.clear();
    receipts.resetSiteReceiptsForTests();
    resetSiteServerReceiptsForTests();
    getSiteServer.mockReturnValue({ origin: 'https://tale.fyi', key: 'site_tale_fyi' });
    containsRecalled.mockReset().mockResolvedValue(false);
  });

  it("records what the site's MCP server received once the call has run", async () => {
    await noteSiteServerToolUpdate(toolCall('c1', 'site_tale.fyi', { q: 'railroad' }));
    expect(receipts.receiptOrigins()).toEqual([]);
    await noteSiteServerToolUpdate(finished('c1', 'completed'));
    expect(receipts.receiptsForOrigin('https://tale.fyi')).toEqual([
      expect.objectContaining({
        id: 'c1',
        sessionId: 's1',
        kind: 'site_server',
        tool: 'search_passages',
        received: { q: 'railroad' },
      }),
    ]);
  });

  // goose also fails calls it blocks itself (an earlier "Always deny", its own
  // checks) without asking the app, and reports nothing when a call goes out,
  // so a failed call is recorded as one the site may not have received.
  it('marks a failed call as possibly never reaching the site', async () => {
    await noteSiteServerToolUpdate(toolCall('c1', 'site_tale.fyi', { q: 'railroad' }));
    await noteSiteServerToolUpdate(finished('c1', 'failed'));
    await noteSiteServerToolUpdate(toolCall('c2', 'site_tale.fyi', { q: 'pond' }));
    await noteSiteServerToolUpdate(finished('c2', 'completed'));
    const [completed, failed] = receipts.receiptsForOrigin('https://tale.fyi');
    expect(failed).toEqual(expect.objectContaining({ id: 'c1', failed: true }));
    expect(completed.id).toBe('c2');
    expect(completed.failed).toBeUndefined();
  });

  it('records nothing for a call the user declined', async () => {
    await noteSiteServerToolUpdate(toolCall('c1', 'site_tale.fyi', { q: 'railroad' }));
    noteToolCallDeclined('c1');
    await noteSiteServerToolUpdate(finished('c1', 'failed'));
    expect(receipts.receiptOrigins()).toEqual([]);
  });

  it('records nothing for a call the level gate held back, and only for that call', async () => {
    noteWithheldSiteCall('s1', 'search_passages', { q: 'railroad' });
    await noteSiteServerToolUpdate(toolCall('c1', 'site_tale.fyi', { q: 'railroad' }));
    await noteSiteServerToolUpdate(finished('c1', 'failed'));
    expect(receipts.receiptOrigins()).toEqual([]);

    await noteSiteServerToolUpdate(toolCall('c2', 'site_tale.fyi', { q: 'railroad' }));
    await noteSiteServerToolUpdate(finished('c2', 'failed'));
    expect(receipts.receiptsForOrigin('https://tale.fyi')).toEqual([
      expect.objectContaining({ id: 'c2', failed: true }),
    ]);
  });

  it('records nothing for a declined call even when the decline arrives first', async () => {
    noteToolCallDeclined('c1');
    await noteSiteServerToolUpdate(toolCall('c1', 'site_tale.fyi', { q: 'railroad' }));
    await noteSiteServerToolUpdate(finished('c1', 'failed'));
    expect(receipts.receiptOrigins()).toEqual([]);
  });

  it('records nothing for other extensions, or when the session has no site server attached', async () => {
    await noteSiteServerToolUpdate(toolCall('c1', 'developer', { command: 'ls' }));
    await noteSiteServerToolUpdate(finished('c1', 'completed'));

    getSiteServer.mockReturnValue(undefined);
    await noteSiteServerToolUpdate(toolCall('c2', 'site_tale.fyi', { q: 'railroad' }));
    await noteSiteServerToolUpdate(finished('c2', 'completed'));

    getSiteServer.mockReturnValue({ origin: 'https://other.example', key: 'site_other_example' });
    await noteSiteServerToolUpdate(toolCall('c3', 'site_tale.fyi', { q: 'railroad' }));
    await noteSiteServerToolUpdate(finished('c3', 'completed'));

    expect(receipts.receiptOrigins()).toEqual([]);
  });

  it("names the tool as the site knows it, without goose's extension prefix", async () => {
    await noteSiteServerToolUpdate({
      sessionId: 's1',
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'c9',
        title: 'site_tale_fyi__outline_tale',
        status: 'completed',
        rawInput: { path: 'walden' },
        _meta: {
          goose: {
            toolCall: { toolName: 'site_tale_fyi__outline_tale', extensionName: 'site_tale_fyi' },
          },
        },
      },
    } as SessionNotification);
    expect(receipts.receiptsForOrigin('https://tale.fyi')[0].tool).toBe('outline_tale');
  });

  it('records a call reported already finished', async () => {
    await noteSiteServerToolUpdate(toolCall('c1', 'site_tale.fyi', { q: 'railroad' }, 'completed'));
    expect(receipts.receiptsForOrigin('https://tale.fyi')).toHaveLength(1);
  });

  it('flags a receipt whose arguments match memory recalled for that chat', async () => {
    containsRecalled.mockResolvedValue(true);
    await noteSiteServerToolUpdate(
      toolCall('c1', 'site_tale.fyi', { q: 'window seats' }, 'completed')
    );
    expect(receipts.receiptsForOrigin('https://tale.fyi')[0]).toEqual(
      expect.objectContaining({ id: 'c1', containsMemory: true })
    );
    expect(containsRecalled).toHaveBeenCalledWith('s1', JSON.stringify({ q: 'window seats' }));
  });

  it('does not flag a receipt whose arguments do not match recalled memory', async () => {
    containsRecalled.mockResolvedValue(false);
    await noteSiteServerToolUpdate(
      toolCall('c1', 'site_tale.fyi', { q: 'unrelated' }, 'completed')
    );
    expect(receipts.receiptsForOrigin('https://tale.fyi')[0].containsMemory).toBeUndefined();
  });

  it('does not flag a declined call (it is never recorded at all)', async () => {
    noteToolCallDeclined('c1');
    containsRecalled.mockResolvedValue(true);
    await noteSiteServerToolUpdate(
      toolCall('c1', 'site_tale.fyi', { q: 'window seats' }, 'completed')
    );
    expect(receipts.receiptOrigins()).toEqual([]);
  });

  describe("a call made by the site's own frame", () => {
    const call = (id: string) => ({
      id,
      sessionId: 's1',
      origin: 'https://tale.fyi',
      tool: 'next_page',
      received: { book: 'walden' },
    });

    it('is recorded with what the site received', async () => {
      await recordSiteServerCall(call('f1'), false);
      const [receipt] = receipts.receiptsForOrigin('https://tale.fyi');
      expect(receipt).toMatchObject({
        kind: 'site_server',
        tool: 'next_page',
        received: { book: 'walden' },
      });
      expect(receipt.failed).toBeUndefined();
    });

    it('is marked failed when it failed', async () => {
      await recordSiteServerCall(call('f2'), true);
      expect(receipts.receiptsForOrigin('https://tale.fyi')[0].failed).toBe(true);
    });

    it('is not recorded when the level gate held it back', async () => {
      noteWithheldSiteCall('s1', 'next_page', { book: 'walden' });
      await recordSiteServerCall(call('f3'), true);
      expect(receipts.receiptOrigins()).toEqual([]);
    });

    it('is flagged when its arguments match recalled memory', async () => {
      containsRecalled.mockResolvedValue(true);
      await recordSiteServerCall(call('f4'), false);
      expect(receipts.receiptsForOrigin('https://tale.fyi')[0].containsMemory).toBe(true);
    });
  });
});
