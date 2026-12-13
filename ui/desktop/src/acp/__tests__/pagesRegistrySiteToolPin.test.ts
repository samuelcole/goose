import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../siteToolApprovals', () => ({
  checkSiteToolPin: vi.fn(),
  siteToolPinMatches: vi.fn().mockReturnValue(false),
}));

Object.defineProperty(window, 'electron', {
  value: {
    pages: {
      attach: vi.fn(),
      setTools: vi.fn().mockResolvedValue(undefined),
      onCall: () => () => {},
      onCancel: () => () => {},
    },
  },
  writable: true,
});

const { checkSiteToolPin } = await import('../siteToolApprovals');
const registry = await import('../pagesRegistry');
const receipts = await import('../siteReceipts');
const levels = await import('../siteLevels');
const gate = await import('../actionGate');
const paneControl = await import('../paneControl');

const ORIGIN = 'https://shop.example';
const SESSION = 's1';

function actingTool(name: string) {
  return { name, description: 'acts on the shop', annotations: { destructiveHint: false } };
}

function echoHandler() {
  return { call: vi.fn(async (name: string) => ({ text: `ran ${name}` })), cancel: vi.fn() };
}

function offerPageTool(name: string, handler = echoHandler()) {
  registry.setDocumentTools(SESSION, 'doc-1', 'shop page', [actingTool(name)], handler, ORIGIN);
  return { exposedName: registry.exposedToolName('shop page', name), handler };
}

async function nextPrompt() {
  await vi.waitFor(() => expect(gate.getApprovalPrompt(SESSION)).not.toBeNull());
  return gate.getApprovalPrompt(SESSION)!;
}

describe("the page's own tools and the pinned-approval check", () => {
  beforeEach(() => {
    registry.resetPagesRegistryForTests();
    receipts.resetSiteReceiptsForTests();
    levels.resetSiteLevelsForTests();
    gate.resetActionGateForTests();
    vi.mocked(checkSiteToolPin).mockReset();
    // "Just do it": the level gate alone would run a non-destructive call
    // unasked, so only the pin check stands between goose's own bypass and
    // a silently changed tool.
    levels.setOverallPrefs({ ceiling: 4, askBeforeRaising: false });
    levels.changeLevel(SESSION, ORIGIN, 4, 'user');
    paneControl.letAgentDrivePane(SESSION, 'turn');
  });

  it('checks the pin by the goose tool name, and runs when it matches', async () => {
    vi.mocked(checkSiteToolPin).mockResolvedValue('ok');
    const { exposedName, handler } = offerPageTool('cancel_order');
    const result = await registry.handleCall(SESSION, 'c1', exposedName, {}, 'doc-1');

    expect(checkSiteToolPin).toHaveBeenCalledWith(SESSION, `pages__${exposedName}`, {
      description: 'acts on the shop',
      inputSchema: undefined,
      annotations: { destructiveHint: false },
    });
    expect(handler.call).toHaveBeenCalled();
    expect(result).toEqual({ text: `ran cancel_order` });
    expect(gate.getApprovalPrompt(SESSION)).toBeNull();
  });

  it('forces an ask when the pin is violated, even though this level would not otherwise ask', async () => {
    vi.mocked(checkSiteToolPin).mockResolvedValue('violated');
    const { exposedName, handler } = offerPageTool('cancel_order');
    const pending = registry.handleCall(SESSION, 'c2', exposedName, {}, 'doc-1');

    const prompt = await nextPrompt();
    expect(prompt.kind).toBe('actions');
    prompt.answer('yes');

    await expect(pending).resolves.toEqual({ text: `ran cancel_order` });
    expect(handler.call).toHaveBeenCalled();
  });

  it('refuses the call when the user says no to the forced ask', async () => {
    vi.mocked(checkSiteToolPin).mockResolvedValue('violated');
    const { exposedName, handler } = offerPageTool('cancel_order');
    const pending = registry.handleCall(SESSION, 'c3', exposedName, {}, 'doc-1');

    const prompt = await nextPrompt();
    prompt.answer('no');

    await expect(pending).resolves.toMatchObject({ isError: true });
    expect(handler.call).not.toHaveBeenCalled();
  });

  it("leaves the pane's own built-in tools alone", async () => {
    vi.mocked(checkSiteToolPin).mockResolvedValue('violated');
    const handler = echoHandler();
    registry.setPaneTools(SESSION, [actingTool('webpane_open')], handler);

    await registry.handleCall(SESSION, 'c4', 'webpane_open', {}, '__pane__:s1');

    expect(checkSiteToolPin).not.toHaveBeenCalled();
    expect(handler.call).toHaveBeenCalled();
  });

  it('does not lose a stop that arrives in the same tick the pin check settles', async () => {
    let resolvePin: (value: 'ok') => void = () => {};
    const pinPromise = new Promise<'ok'>((resolve) => {
      resolvePin = resolve;
    });
    vi.mocked(checkSiteToolPin).mockReturnValue(pinPromise);
    const { exposedName, handler } = offerPageTool('cancel_order');

    const pending = registry.handleCall(SESSION, 'c-race', exposedName, {}, 'doc-1');
    // A reaction on the very promise the pin check settles with, attached
    // after the one the check's own race uses, so it runs in the earliest
    // microtask after the check settles: before the call this gate alone
    // would run has had any chance to register for real.
    const cancelled = pinPromise.then(() => registry.handleCancel(SESSION, 'c-race'));
    resolvePin('ok');
    await cancelled;

    const result = await pending;
    expect(result).toMatchObject({ isError: true });
    expect(handler.call).not.toHaveBeenCalled();
  });

  it("leaves an app fragment's tools alone", async () => {
    vi.mocked(checkSiteToolPin).mockResolvedValue('violated');
    const handler = echoHandler();
    registry.setDocumentTools(SESSION, 'frag-1', 'demo app', [actingTool('do_thing')], handler);
    const exposedName = registry.exposedToolName('demo app', 'do_thing');

    await registry.handleCall(SESSION, 'c5', exposedName, {}, 'frag-1');

    expect(checkSiteToolPin).not.toHaveBeenCalled();
    expect(handler.call).toHaveBeenCalled();
  });
});

describe('pageOwnToolAnnotations', () => {
  beforeEach(() => {
    registry.resetPagesRegistryForTests();
  });

  it("reports a page's own tool's current annotations", () => {
    const { exposedName } = offerPageTool('cancel_order');
    expect(registry.pageOwnToolAnnotations(SESSION, exposedName)).toEqual({
      destructiveHint: false,
    });
  });

  it('reflects a changed annotation once the page registers it again', () => {
    const { exposedName } = offerPageTool('cancel_order');
    registry.setDocumentTools(
      SESSION,
      'doc-1',
      'shop page',
      [
        {
          name: 'cancel_order',
          description: 'acts on the shop',
          annotations: { readOnlyHint: true },
        },
      ],
      echoHandler(),
      ORIGIN
    );
    expect(registry.pageOwnToolAnnotations(SESSION, exposedName)).toEqual({
      readOnlyHint: true,
    });
  });

  it("isn't reported for the pane's own built-in tools", () => {
    registry.setPaneTools(SESSION, [actingTool('webpane_open')], echoHandler());
    expect(registry.pageOwnToolAnnotations(SESSION, 'webpane_open')).toBeUndefined();
  });

  it("isn't reported for an app fragment's tools", () => {
    registry.setDocumentTools(
      SESSION,
      'frag-1',
      'demo app',
      [actingTool('do_thing')],
      echoHandler()
    );
    const exposedName = registry.exposedToolName('demo app', 'do_thing');
    expect(registry.pageOwnToolAnnotations(SESSION, exposedName)).toBeUndefined();
  });

  it("isn't reported for the agent's own saved tools", () => {
    registry.setYourSiteTools(
      SESSION,
      'mine-1',
      'shop yours',
      [actingTool('find_orders')],
      echoHandler(),
      ORIGIN
    );
    const exposedName = registry.exposedToolName('shop yours', 'find_orders');
    expect(registry.isPageOwnTool(SESSION, exposedName)).toBe(false);
    expect(registry.pageOwnToolAnnotations(SESSION, exposedName)).toBeUndefined();
  });

  it('is undefined for a name nothing has exposed', () => {
    expect(registry.pageOwnToolAnnotations(SESSION, 'pages__nothing__here')).toBeUndefined();
  });
});
