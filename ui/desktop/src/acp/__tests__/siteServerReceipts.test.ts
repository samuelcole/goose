import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionNotification } from '@agentclientprotocol/sdk/unstable';

const getSiteServer = vi.fn();
vi.mock('../webPane', () => ({ getSiteServer }));

const receipts = await import('../siteReceipts');
const { noteSiteServerToolUpdate, noteToolCallDeclined, resetSiteServerReceiptsForTests } =
  await import('../siteServerReceipts');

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
  });

  it("records what the site's MCP server received once the call has run", () => {
    noteSiteServerToolUpdate(toolCall('c1', 'site_tale.fyi', { q: 'railroad' }));
    expect(receipts.receiptOrigins()).toEqual([]);
    noteSiteServerToolUpdate(finished('c1', 'completed'));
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
  it('marks a failed call as possibly never reaching the site', () => {
    noteSiteServerToolUpdate(toolCall('c1', 'site_tale.fyi', { q: 'railroad' }));
    noteSiteServerToolUpdate(finished('c1', 'failed'));
    noteSiteServerToolUpdate(toolCall('c2', 'site_tale.fyi', { q: 'pond' }));
    noteSiteServerToolUpdate(finished('c2', 'completed'));
    const [completed, failed] = receipts.receiptsForOrigin('https://tale.fyi');
    expect(failed).toEqual(expect.objectContaining({ id: 'c1', failed: true }));
    expect(completed.id).toBe('c2');
    expect(completed.failed).toBeUndefined();
  });

  it('records nothing for a call the user declined', () => {
    noteSiteServerToolUpdate(toolCall('c1', 'site_tale.fyi', { q: 'railroad' }));
    noteToolCallDeclined('c1');
    noteSiteServerToolUpdate(finished('c1', 'failed'));
    expect(receipts.receiptOrigins()).toEqual([]);
  });

  it('records nothing for a declined call even when the decline arrives first', () => {
    noteToolCallDeclined('c1');
    noteSiteServerToolUpdate(toolCall('c1', 'site_tale.fyi', { q: 'railroad' }));
    noteSiteServerToolUpdate(finished('c1', 'failed'));
    expect(receipts.receiptOrigins()).toEqual([]);
  });

  it('records nothing for other extensions, or when the session has no site server attached', () => {
    noteSiteServerToolUpdate(toolCall('c1', 'developer', { command: 'ls' }));
    noteSiteServerToolUpdate(finished('c1', 'completed'));

    getSiteServer.mockReturnValue(undefined);
    noteSiteServerToolUpdate(toolCall('c2', 'site_tale.fyi', { q: 'railroad' }));
    noteSiteServerToolUpdate(finished('c2', 'completed'));

    getSiteServer.mockReturnValue({ origin: 'https://other.example', key: 'site_other_example' });
    noteSiteServerToolUpdate(toolCall('c3', 'site_tale.fyi', { q: 'railroad' }));
    noteSiteServerToolUpdate(finished('c3', 'completed'));

    expect(receipts.receiptOrigins()).toEqual([]);
  });

  it("names the tool as the site knows it, without goose's extension prefix", () => {
    noteSiteServerToolUpdate({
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

  it('records a call reported already finished', () => {
    noteSiteServerToolUpdate(toolCall('c1', 'site_tale.fyi', { q: 'railroad' }, 'completed'));
    expect(receipts.receiptsForOrigin('https://tale.fyi')).toHaveLength(1);
  });
});
