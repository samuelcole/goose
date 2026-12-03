import { beforeEach, describe, expect, it, vi } from 'vitest';

async function load() {
  vi.resetModules();
  return import('../siteReceipts');
}

describe('siteReceipts', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('records what a site received and lists it per site, newest first', async () => {
    const receipts = await load();
    receipts.recordReceipt({
      id: 'a',
      origin: 'https://tale.fyi',
      sessionId: 's1',
      kind: 'visit',
      tool: 'webpane_open',
      exposedName: 'webpane_open',
      received: { url: 'https://tale.fyi/walden' },
    });
    receipts.recordReceipt({
      id: 'b',
      origin: 'https://tale.fyi',
      sessionId: 's1',
      kind: 'page',
      tool: 'point_at',
      exposedName: 'tale_fyi_page__point_at',
      received: { passage: 'p20' },
    });

    expect(receipts.receiptOrigins()).toEqual(['https://tale.fyi']);
    expect(receipts.receiptsForOrigin('https://tale.fyi').map((r) => r.id)).toEqual(['b', 'a']);
    expect(receipts.receiptsForOrigin('https://other.example')).toEqual([]);
  });

  it('keeps the history across restarts until the user clears that site', async () => {
    let receipts = await load();
    const base = {
      sessionId: 's1',
      kind: 'page' as const,
      tool: 't',
      exposedName: 't',
      received: {},
    };
    receipts.recordReceipt({ ...base, id: 'a', origin: 'https://tale.fyi' });
    receipts.recordReceipt({ ...base, id: 'b', origin: 'https://other.example' });

    receipts = await load();
    expect(receipts.receiptOrigins()).toEqual(['https://other.example', 'https://tale.fyi']);

    receipts.clearReceipts('https://tale.fyi');
    expect(receipts.receiptsForOrigin('https://tale.fyi')).toEqual([]);
    receipts = await load();
    expect(receipts.receiptOrigins()).toEqual(['https://other.example']);
  });

  it('records the same call once, so a replayed or repeated report adds nothing', async () => {
    const receipts = await load();
    const receipt = {
      id: 'call-1',
      origin: 'https://tale.fyi',
      sessionId: 's1',
      kind: 'site_server' as const,
      tool: 'search_passages',
      exposedName: 'search_passages',
      received: { q: 'railroad' },
    };
    receipts.recordReceipt(receipt);
    receipts.recordReceipt(receipt);
    expect(receipts.receiptsForOrigin('https://tale.fyi')).toHaveLength(1);
  });

  it('finds the receipt for a chat tool call by its id, or by its name and exact arguments', async () => {
    const receipts = await load();
    receipts.recordReceipt({
      id: 'call-9',
      origin: 'https://tale.fyi',
      sessionId: 's1',
      kind: 'site_server',
      tool: 'search_passages',
      exposedName: 'search_passages',
      received: { q: 'railroad' },
    });
    receipts.recordReceipt({
      id: 'page:s1:mcp-3',
      origin: 'https://tale.fyi',
      sessionId: 's1',
      kind: 'page',
      tool: 'point_at',
      exposedName: 'tale_fyi_page__point_at',
      received: { passage: 'p20', book: 'walden' },
    });

    expect(receipts.findReceiptForToolCall('s1', 'call-9', 'search_passages', {})?.id).toBe(
      'call-9'
    );
    // Key order doesn't matter, and goose's "pages__" prefix is tolerated.
    expect(
      receipts.findReceiptForToolCall('s1', 'acp-7', 'pages__tale_fyi_page__point_at', {
        book: 'walden',
        passage: 'p20',
      })?.id
    ).toBe('page:s1:mcp-3');
    expect(
      receipts.findReceiptForToolCall('s1', 'acp-7', 'tale_fyi_page__point_at', { passage: 'p21' })
    ).toBeUndefined();
    expect(
      receipts.findReceiptForToolCall('s2', 'acp-7', 'tale_fyi_page__point_at', {
        passage: 'p20',
        book: 'walden',
      })
    ).toBeUndefined();
  });

  it('keeps each site to a bounded history, dropping the oldest', async () => {
    const receipts = await load();
    for (let i = 0; i < receipts.MAX_RECEIPTS_PER_SITE + 5; i += 1) {
      receipts.recordReceipt({
        id: `r${i}`,
        origin: 'https://tale.fyi',
        sessionId: 's1',
        kind: 'page',
        tool: 't',
        exposedName: 't',
        received: { i },
      });
    }
    const kept = receipts.receiptsForOrigin('https://tale.fyi');
    expect(kept).toHaveLength(receipts.MAX_RECEIPTS_PER_SITE);
    expect(kept[0].id).toBe(`r${receipts.MAX_RECEIPTS_PER_SITE + 4}`);
  });

  it('returns stable snapshots between changes and notifies subscribers on change', async () => {
    const receipts = await load();
    const listener = vi.fn();
    receipts.subscribeToReceipts(listener);
    expect(receipts.receiptOrigins()).toBe(receipts.receiptOrigins());
    receipts.recordReceipt({
      id: 'a',
      origin: 'https://tale.fyi',
      sessionId: 's1',
      kind: 'page',
      tool: 't',
      exposedName: 't',
      received: {},
    });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(receipts.receiptsForOrigin('https://tale.fyi')).toBe(
      receipts.receiptsForOrigin('https://tale.fyi')
    );
  });
});
