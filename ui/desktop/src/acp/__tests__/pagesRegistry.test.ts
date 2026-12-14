import { beforeEach, describe, expect, it, vi } from 'vitest';

// goose answers that it isn't always allowing these tools, so a page tool's
// pin check (acp/siteToolApprovals.ts) passes without asking.
vi.mock(import('../permissions'), async (importOriginal) => ({
  ...(await importOriginal()),
  listTools: vi.fn().mockResolvedValue([]),
}));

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
const nudge = await import('../pointNudge');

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

describe('pagesRegistry', () => {
  beforeEach(() => {
    registry.resetPagesRegistryForTests();
    receipts.resetSiteReceiptsForTests();
    setTools.mockClear();
  });

  it("records a receipt naming the page's site and exactly what it received", async () => {
    const page = echoHandler('page');
    registry.setDocumentTools(
      's1',
      'doc-1',
      'tale.fyi page',
      [tool('point_at')],
      page.handler,
      'https://tale.fyi'
    );
    await registry.handleCall(
      's1',
      'mcp-1',
      'tale_fyi_page__point_at',
      { passage: 'p20' },
      'doc-1'
    );

    expect(receipts.receiptsForOrigin('https://tale.fyi')).toEqual([
      expect.objectContaining({
        origin: 'https://tale.fyi',
        sessionId: 's1',
        kind: 'page',
        tool: 'point_at',
        exposedName: 'tale_fyi_page__point_at',
        received: { passage: 'p20' },
      }),
    ]);
  });

  it("refuses a page's own tools while the agent is only being asked to point", async () => {
    const page = echoHandler('page');
    registry.setDocumentTools(
      's1',
      'doc-1',
      'tale.fyi page',
      [tool('point_at')],
      page.handler,
      'https://tale.fyi'
    );
    nudge.startPointNudge('s1');
    try {
      const refused = await registry.handleCall(
        's1',
        'mcp-1',
        'tale_fyi_page__point_at',
        {},
        'doc-1'
      );
      expect(refused.isError).toBe(true);
      expect(refused.text).toMatch(/only point/);
      expect(receipts.receiptOrigins()).toEqual([]);
    } finally {
      nudge.endPointNudge('s1');
    }
    const ran = await registry.handleCall('s1', 'mcp-2', 'tale_fyi_page__point_at', {}, 'doc-1');
    expect(ran.isError).toBeFalsy();
  });

  it("records nothing for an app fragment's tools, or for a call that never reached a page", async () => {
    const fragment = echoHandler('fragment');
    registry.setDocumentTools('s1', 'frag-1', 'notes app', [tool('add')], fragment.handler);
    await registry.handleCall('s1', 'mcp-1', 'notes_app__add', { text: 'hi' }, 'frag-1');

    const page = echoHandler('page');
    registry.setDocumentTools(
      's1',
      'doc-1',
      'tale.fyi page',
      [tool('point_at')],
      page.handler,
      'https://tale.fyi'
    );
    await registry.handleCall('s1', 'mcp-2', 'tale_fyi_page__point_at', {}, 'doc-stale');

    expect(receipts.receiptOrigins()).toEqual([]);
  });

  it('exposes tool names as namespace__tool, folded to the provider alphabet', () => {
    expect(registry.exposedToolName('tale.fyi page', 'reading.position')).toBe(
      'tale_fyi_page__reading_position'
    );
  });

  it('shortens a long namespace with a stable hash rather than truncating the tool name', () => {
    const host = 'tale-git-tal-586-page-tools-samuelcole.vercel.app';
    const tools = ['reading_position', 'go_to', 'point_at', 'mark', 'unmark', 'play', 'pause'];
    const names = tools.map((t) => registry.exposedToolName(host, t));
    for (const [name, toolName] of names.map((n, i) => [n, tools[i]] as const)) {
      expect(name.length).toBeLessThanOrEqual(48);
      expect(name.endsWith(`__${toolName}`)).toBe(true);
    }
    expect(new Set(names).size).toBe(tools.length);
    expect(registry.exposedToolName(`${host}a`, 'mark')).not.toBe(
      registry.exposedToolName(`${host}b`, 'mark')
    );
  });

  it('the most recently synced document wins a name collision, and calls route to it', async () => {
    const old = echoHandler('old');
    const next = echoHandler('new');
    registry.setDocumentTools('s1', 'doc-old', 'tale', [tool('position')], old.handler);
    registry.setDocumentTools('s1', 'doc-new', 'tale', [tool('position')], next.handler);

    const pushed = setTools.mock.calls.at(-1)![1];
    expect(pushed).toEqual([
      {
        name: 'tale__position',
        binding: 'doc-new',
        description: 'does a thing',
        inputSchema: undefined,
        annotations: { readOnlyHint: true },
      },
    ]);

    const result = await registry.handleCall('s1', 'c1', 'tale__position', {}, 'doc-new');
    expect(result.text).toContain('new:position');
  });

  it('a call whose document has been replaced fails instead of reaching a different document', async () => {
    const first = echoHandler('first');
    registry.setDocumentTools('s1', 'doc-1', 'tale', [tool('position')], first.handler);
    registry.removeDocumentTools('s1', 'doc-1');
    registry.setDocumentTools(
      's1',
      'doc-2',
      'tale',
      [tool('other')],
      echoHandler('second').handler
    );

    const result = await registry.handleCall('s1', 'c1', 'tale__position', {}, 'doc-1');
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/changed or closed/);
  });

  it('a call pinned to a superseded document fails without ever reaching the document that now owns the name', async () => {
    const old = echoHandler('old');
    let newCalls = 0;
    const next = {
      call: async () => {
        newCalls += 1;
        return { text: 'should never run' };
      },
      cancel: () => {},
    };
    // doc-old is still registered (not withdrawn) when doc-new claims the same
    // exposed name; the call index now points at doc-new, but the call was
    // pinned to doc-old, as main would have sent it from an earlier listing.
    registry.setDocumentTools('s1', 'doc-old', 'tale', [tool('position')], old.handler);
    registry.setDocumentTools('s1', 'doc-new', 'tale', [tool('position')], next);

    const result = await registry.handleCall('s1', 'c1', 'tale__position', {}, 'doc-old');
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/changed or closed/);
    expect(newCalls).toBe(0);
    expect(old.cancelled).toEqual([]);
  });

  it('rejects a whole batch when any tool in it is invalid', () => {
    const { handler } = echoHandler('x');
    expect(() =>
      registry.setDocumentTools('s1', 'doc-1', 'tale', [tool('ok'), tool('has space')], handler)
    ).toThrow();
    expect(() =>
      registry.setDocumentTools('s1', 'doc-1', 'tale', [tool('dup'), tool('dup')], handler)
    ).toThrow();
    const tooMany = Array.from({ length: registry.MAX_TOOLS_PER_DOCUMENT + 1 }, (_, i) =>
      tool(`t${i}`)
    );
    expect(() => registry.setDocumentTools('s1', 'doc-1', 'tale', tooMany, handler)).toThrow();
  });

  it('exposes the pane tools under their literal name, without folding', () => {
    const { handler } = echoHandler('pane');
    registry.setPaneTools('s1', [tool('webpane_open'), tool('webpane_close')], handler);
    const pushed = setTools.mock.calls.at(-1)![1] as Array<{ name: string }>;
    expect(pushed.map((t) => t.name).sort()).toEqual(['webpane_close', 'webpane_open']);
  });

  it('passes annotations through once validated', () => {
    const { handler } = echoHandler('x');
    registry.setDocumentTools(
      's1',
      'doc-1',
      'tale',
      [tool('mark', { annotations: { readOnlyHint: true } })],
      handler
    );
    const pushed = setTools.mock.calls.at(-1)![1] as Array<{ annotations?: unknown }>;
    expect(pushed[0].annotations).toEqual({ readOnlyHint: true });
  });

  it('a call that times out tells the handler to cancel', async () => {
    vi.useFakeTimers();
    const cancelled: string[] = [];
    registry.setDocumentTools('s1', 'doc-1', 'tale', [tool('slow')], {
      call: () => new Promise(() => {}),
      cancel: (callId) => cancelled.push(callId),
    });
    const resultPromise = registry.handleCall('s1', 'call-1', 'tale__slow', {}, 'doc-1');
    await vi.advanceTimersByTimeAsync(registry.CALL_TIMEOUT_MS);
    const result = await resultPromise;
    expect(result.isError).toBe(true);
    expect(cancelled).toEqual(['call-1']);
    vi.useRealTimers();
  });

  it('lets webpane_act wait as long as a level question, since the user reads the batch first', async () => {
    vi.useFakeTimers();
    const cancelled: string[] = [];
    registry.setPaneTools('s1', [tool('webpane_act')], {
      call: () => new Promise(() => {}),
      cancel: (callId) => cancelled.push(callId),
    });
    const resultPromise = registry.handleCall('s1', 'call-1', 'webpane_act', {}, '__pane__:s1');
    await vi.advanceTimersByTimeAsync(registry.CALL_TIMEOUT_MS * 2);
    expect(cancelled).toEqual([]);
    await vi.advanceTimersByTimeAsync(registry.LEVEL_CALL_TIMEOUT_MS);
    expect((await resultPromise).isError).toBe(true);
    vi.useRealTimers();
  });

  it('gives a pane-tool-named webpane_open the longer timeout, as exposed under its literal (unfolded) name', async () => {
    vi.useFakeTimers();
    const cancelled: string[] = [];
    registry.setPaneTools('s1', [tool('webpane_open')], {
      call: () => new Promise(() => {}),
      cancel: (callId) => cancelled.push(callId),
    });
    const resultPromise = registry.handleCall('s1', 'call-1', 'webpane_open', {}, '__pane__:s1');
    await vi.advanceTimersByTimeAsync(registry.CALL_TIMEOUT_MS);
    expect(cancelled).toEqual([]);
    await vi.advanceTimersByTimeAsync(registry.OPEN_CALL_TIMEOUT_MS - registry.CALL_TIMEOUT_MS);
    const result = await resultPromise;
    expect(result.isError).toBe(true);
    expect(cancelled).toEqual(['call-1']);
    vi.useRealTimers();
  });

  it('withdrawing a document (say, on revocation) cancels and fails its calls in flight', async () => {
    const cancelled: string[] = [];
    registry.setDocumentTools('s1', 'doc-1', 'tale', [tool('slow')], {
      call: () => new Promise(() => {}),
      cancel: (callId) => cancelled.push(callId),
    });
    const pending = registry.handleCall('s1', 'call-1', 'tale__slow', {}, 'doc-1');
    registry.removeDocumentTools('s1', 'doc-1');
    await expect(pending).resolves.toMatchObject({ isError: true });
    expect(cancelled).toEqual(['call-1']);
  });

  it('a new tool list for the same document leaves its calls in flight alone', async () => {
    const cancelled: string[] = [];
    let finish: (value: { text: string }) => void = () => {};
    const handler = {
      call: () => new Promise<{ text: string }>((resolve) => (finish = resolve)),
      cancel: (callId: string) => cancelled.push(callId),
    };
    registry.setDocumentTools('s1', 'doc-1', 'tale', [tool('slow')], handler);
    const pending = registry.handleCall('s1', 'call-1', 'tale__slow', {}, 'doc-1');
    registry.setDocumentTools('s1', 'doc-1', 'tale', [tool('slow'), tool('other')], handler);
    finish({ text: 'done' });
    await expect(pending).resolves.toEqual({ text: 'done' });
    expect(cancelled).toEqual([]);
  });

  it('forwards a cancellation from main to the handler that is in flight', async () => {
    const cancelled: string[] = [];
    registry.setDocumentTools('s1', 'doc-1', 'tale', [tool('slow')], {
      call: () => new Promise(() => {}),
      cancel: (callId) => cancelled.push(callId),
    });
    void registry.handleCall('s1', 'call-1', 'tale__slow', {}, 'doc-1');
    registry.handleCancel('s1', 'call-1');
    expect(cancelled).toEqual(['call-1']);
  });

  it("ignores a cancellation that names another session's call", async () => {
    const cancelled: string[] = [];
    registry.setDocumentTools('s1', 'doc-1', 'tale', [tool('slow')], {
      call: () => new Promise(() => {}),
      cancel: (callId) => cancelled.push(callId),
    });
    void registry.handleCall('s1', 'call-1', 'tale__slow', {}, 'doc-1');
    registry.handleCancel('s2', 'call-1');
    expect(cancelled).toEqual([]);
    registry.handleCancel('s1', 'call-1');
    expect(cancelled).toEqual(['call-1']);
  });

  it('wires main-forwarded calls and cancellations into the registry via window.electron.pages', async () => {
    registry.wirePagesRegistry();
    const cancelled: string[] = [];
    registry.setDocumentTools('s1', 'doc-1', 'tale', [tool('go')], {
      call: () => new Promise(() => {}),
      cancel: (callId) => cancelled.push(callId),
    });
    void onCallHandler('s1', 'c1', 'tale__go', { x: 1 }, 'doc-1');
    onCancelHandler('s1', 'c1');
    expect(cancelled).toEqual(['c1']);
  });

  describe('page activity', () => {
    it("lists a call in flight by the page's own tool name and site, until it settles", async () => {
      let finish: (value: { text: string }) => void = () => {};
      let started = false;
      registry.setDocumentTools(
        's1',
        'doc-1',
        'tale.fyi page',
        [tool('point_at')],
        {
          call: () =>
            new Promise<{ text: string }>((resolve) => {
              started = true;
              finish = resolve;
            }),
          cancel: () => {},
        },
        'https://tale.fyi'
      );
      expect(registry.getPageActivity('s1')).toEqual([]);

      const pending = registry.handleCall('s1', 'call-1', 'tale_fyi_page__point_at', {}, 'doc-1');
      // Shown while the pin check and the page's own call are both in
      // flight: checking the pin (acp/siteToolApprovals.ts) can take a round
      // trip to goose before the page's own tool is called at all.
      await vi.waitFor(() =>
        expect(registry.getPageActivity('s1')).toEqual([
          { callId: 'call-1', tool: 'point_at', origin: 'https://tale.fyi' },
        ])
      );
      expect(registry.getPageActivity('s2')).toEqual([]);

      await vi.waitFor(() => expect(started).toBe(true));
      finish({ text: 'done' });
      await pending;
      expect(registry.getPageActivity('s1')).toEqual([]);
    });

    it('keeps the same snapshot between changes and notifies subscribers on each change', async () => {
      let finish: (value: { text: string }) => void = () => {};
      registry.setDocumentTools('s1', 'doc-1', 'tale', [tool('slow')], {
        call: () => new Promise<{ text: string }>((resolve) => (finish = resolve)),
        cancel: () => {},
      });
      const listener = vi.fn();
      const unsubscribe = registry.subscribeToPageActivity(listener);

      const idle = registry.getPageActivity('s1');
      expect(registry.getPageActivity('s1')).toBe(idle);

      const pending = registry.handleCall('s1', 'call-1', 'tale__slow', {}, 'doc-1');
      expect(listener).toHaveBeenCalledTimes(1);
      const busy = registry.getPageActivity('s1');
      expect(registry.getPageActivity('s1')).toBe(busy);

      finish({ text: 'done' });
      await pending;
      expect(listener).toHaveBeenCalledTimes(2);

      unsubscribe();
      void registry.handleCall('s1', 'call-2', 'tale__slow', {}, 'doc-1');
      expect(listener).toHaveBeenCalledTimes(2);
    });

    it("stopping a session cancels and fails all of its page calls, and leaves other sessions' alone", async () => {
      const cancelled: string[] = [];
      const hang = {
        call: () => new Promise<{ text: string }>(() => {}),
        cancel: (callId: string) => cancelled.push(callId),
      };
      registry.setDocumentTools('s1', 'doc-1', 'tale', [tool('slow')], hang, 'https://tale.fyi');
      registry.setPaneTools('s1', [tool('webpane_open')], hang);
      registry.setDocumentTools('s2', 'doc-2', 'tale', [tool('slow')], hang, 'https://tale.fyi');

      const pageCall = registry.handleCall('s1', 'call-1', 'tale__slow', {}, 'doc-1');
      const paneCall = registry.handleCall('s1', 'call-2', 'webpane_open', {}, '__pane__:s1');
      void registry.handleCall('s2', 'call-3', 'tale__slow', {}, 'doc-2');

      // 'call-1' is pending during its pin check before stopping; wait for
      // it, so stop reaches it whichever phase it's in.
      await vi.waitFor(() => expect(registry.getPageActivity('s1')).toHaveLength(2));
      registry.stopPageCalls('s1');

      await expect(pageCall).resolves.toMatchObject({ isError: true });
      await expect(paneCall).resolves.toMatchObject({ isError: true });
      expect(cancelled.sort()).toEqual(['call-1', 'call-2']);
      expect(registry.getPageActivity('s1')).toEqual([]);
      expect(registry.getPageActivity('s2')).toHaveLength(1);
    });

    it("an in-chat app fragment's calls are not the pane's: neither shown nor stopped there", async () => {
      const cancelled: string[] = [];
      const hang = {
        call: () => new Promise<{ text: string }>(() => {}),
        cancel: (callId: string) => cancelled.push(callId),
      };
      registry.setDocumentTools('s1', 'fragment-1', 'weather app', [tool('forecast')], hang);
      void registry.handleCall('s1', 'call-1', 'weather_app__forecast', {}, 'fragment-1');

      expect(registry.getPageActivity('s1')).toEqual([]);
      registry.stopPageCalls('s1');
      expect(cancelled).toEqual([]);
    });
  });
});

const paneControl = await import('../paneControl');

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
    paneControl.resetPaneControlForTests();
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
    paneControl.takePaneFromAgent('s1', {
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
    paneControl.takePaneFromAgent('s1', {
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
    paneControl.takePaneFromAgent('s1', {
      kind: 'click',
      url: 'https://shop.example/',
      at: Date.now(),
    });

    const result = await settledSoon(
      registry.handleCall('s1', 'mcp-1', 'notes_app__save', {}, 'frag-1')
    );

    expect(result).not.toMatchObject({ isError: true });
  });
});
