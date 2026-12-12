import { beforeEach, describe, expect, it, vi } from 'vitest';

const setTools = vi.fn().mockResolvedValue(undefined);
let onCallHandler: (
  sessionId: string,
  callId: string,
  name: string,
  args: Record<string, unknown>,
  binding: string
) => Promise<unknown> = async () => ({ text: '', isError: true });
let onCancelHandler: (sessionId: string, callId: string) => void = () => {};
Object.defineProperty(window, 'electron', {
  value: {
    pages: {
      attach: vi.fn(),
      setTools,
      onCall: (handler: typeof onCallHandler) => {
        onCallHandler = handler;
        return () => {};
      },
      onCancel: (handler: typeof onCancelHandler) => {
        onCancelHandler = handler;
        return () => {};
      },
    },
  },
  writable: true,
});

const registry = await import('../pagesRegistry');
const receipts = await import('../siteReceipts');

function tool(
  name: string,
  overrides: Partial<Parameters<typeof registry.setDocumentTools>[3][number]> = {}
) {
  // Read-only, so the level gate (actionGate.test.ts) lets it through unasked.
  return { name, description: 'does a thing', annotations: { readOnlyHint: true }, ...overrides };
}

function echoHandler(prefix: string) {
  const cancelled: string[] = [];
  return {
    handler: {
      call: async (name: string, args: Record<string, unknown>, callId: string) => ({
        text: `${prefix}:${name}:${JSON.stringify(args)}:${callId}`,
      }),
      cancel: (callId: string) => cancelled.push(callId),
    },
    cancelled,
  };
}
const paneHold = await import('../paneHold');

async function settledSoon<T>(promise: Promise<T>): Promise<T | 'still waiting'> {
  return Promise.race([
    promise,
    new Promise<'still waiting'>((resolve) => setTimeout(() => resolve('still waiting'), 200)),
  ]);
}

describe("a site's own page tools while the user holds the pane", () => {
  beforeEach(() => {
    registry.resetPagesRegistryForTests();
    receipts.resetSiteReceiptsForTests();
    paneHold.resetPaneHoldForTests();
    setTools.mockClear();
  });

  it('refuses a page tool that may change the page, and says what the user did', async () => {
    const page = echoHandler('page');
    const call = vi.spyOn(page.handler, 'call');
    registry.setDocumentTools(
      's1',
      'doc-1',
      'shop.example page',
      [tool('add_to_cart', { annotations: {} })],
      page.handler,
      'https://shop.example'
    );
    paneHold.holdPaneForUser('s1', {
      kind: 'click',
      url: 'https://shop.example/cart',
      at: Date.now(),
    });

    const result = await settledSoon(
      registry.handleCall('s1', 'mcp-1', 'shop_example_page__add_to_cart', {}, 'doc-1')
    );

    expect(result).toMatchObject({ isError: true });
    const text = (result as { text: string }).text;
    expect(text).toContain('add_to_cart');
    expect(text).toMatch(/the user clicked/i);
    expect(text).toContain('https://shop.example/cart');
    expect(call).not.toHaveBeenCalled();
    expect(receipts.receiptsForOrigin('https://shop.example')).toEqual([]);
  });

  it('still runs a page tool that only reads', async () => {
    const page = echoHandler('page');
    registry.setDocumentTools(
      's1',
      'doc-1',
      'shop.example page',
      [tool('list_items')],
      page.handler,
      'https://shop.example'
    );
    paneHold.holdPaneForUser('s1', {
      kind: 'scroll',
      url: 'https://shop.example/',
      at: Date.now(),
    });

    const result = await registry.handleCall(
      's1',
      'mcp-1',
      'shop_example_page__list_items',
      {},
      'doc-1'
    );

    expect(result).not.toMatchObject({ isError: true });
  });

  it("leaves an app's tools alone: they don't touch the pane", async () => {
    const app = echoHandler('app');
    registry.setDocumentTools(
      's1',
      'frag-1',
      'notes app',
      [tool('save', { annotations: {} })],
      app.handler
    );
    paneHold.holdPaneForUser('s1', { kind: 'click', url: 'https://shop.example/', at: Date.now() });

    const result = await settledSoon(
      registry.handleCall('s1', 'mcp-1', 'notes_app__save', {}, 'frag-1')
    );

    expect(result).not.toMatchObject({ isError: true });
  });
});
