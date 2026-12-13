import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebPaneEvent } from '../../webPaneMain';

// goose answers that it isn't always allowing these tools, so a page tool's
// pin check (acp/siteToolApprovals.ts) passes without asking.
vi.mock(import('../permissions'), async (importOriginal) => ({
  ...(await importOriginal()),
  listTools: vi.fn().mockResolvedValue([]),
}));

// A provider caches a prompt from its first token, and the tool list comes
// first, so a site's tools dropping out for one request and coming back makes
// two requests re-send the whole chat. These run the real registry and pane.
vi.mock('../acpConnection', () => ({
  getAcpClient: async () => ({
    goose: {
      sessionExtensionsAdd_unstable: vi.fn().mockResolvedValue(undefined),
      sessionExtensionsRemove_unstable: vi.fn().mockResolvedValue(undefined),
    },
  }),
  subscribeToAcpRecovery: () => () => {},
}));

let emit: (event: WebPaneEvent) => void = () => {};
const callTool = vi.fn();
const setTools = vi.fn().mockResolvedValue(undefined);
Object.defineProperty(window, 'electron', {
  value: {
    webPane: {
      open: vi.fn(),
      go: vi.fn(),
      close: vi.fn(),
      callTool,
      cancelTool: vi.fn(),
      agentAnswer: vi.fn(async () => {}),
      read: vi.fn(),
      snapshot: vi.fn(),
      point: vi.fn(),
      targets: vi.fn(),
      act: vi.fn(),
      onEvent: vi.fn((callback: (event: WebPaneEvent) => void) => {
        emit = callback;
        return () => {};
      }),
    },
    pages: {
      attach: vi.fn(async (sessionId: string) => ({
        url: `http://127.0.0.1:0/pages/${sessionId}/mcp`,
        token: 't',
      })),
      setTools,
      onCall: vi.fn(() => () => {}),
      onCancel: vi.fn(() => () => {}),
    },
    siteRelay: {
      open: vi.fn(),
      close: vi.fn(async () => {}),
      onGate: vi.fn(() => () => {}),
      onGateWithdraw: vi.fn(() => () => {}),
    },
  },
  writable: true,
});

const webPane = await import('../webPane');
const registry = await import('../pagesRegistry');
const grants = await import('../pageGrants');
const levels = await import('../siteLevels');
const gate = await import('../actionGate');
const receipts = await import('../siteReceipts');

const ORIGIN = 'https://tale.fyi';
const GO_TO = {
  name: 'go_to',
  description: 'Go to a passage',
  inputSchema: { type: 'object', properties: { passage: { type: 'string' } } },
  annotations: { readOnlyHint: true },
};
const FIND = { ...GO_TO, name: 'find', description: 'Find text' };

type IpcTool = { name: string; binding: string };
const pushed = () => setTools.mock.calls.map((call) => call[1] as IpcTool[]);
const lastPushed = () => pushed().at(-1) ?? [];
const names = (tools: IpcTool[]) => tools.map((t) => t.name).filter((n) => n.includes('__'));

function document(documentId: string, origin = ORIGIN): void {
  emit({ type: 'document', sessionId: 's1', documentId, host: new URL(origin).host, origin });
}
function tools(documentId: string, list: unknown[]): void {
  emit({ type: 'tools', sessionId: 's1', documentId, tools: list });
}

async function openTale(): Promise<void> {
  await webPane.attachPagesSession('s1');
  grants.requestGrant('s1', ORIGIN);
  grants.getGrantPrompt()!.answer('always');
  emit({
    type: 'navigated',
    sessionId: 's1',
    url: `${ORIGIN}/walden`,
    title: '',
    canGoBack: false,
  });
  document('doc-1');
  tools('doc-1', [GO_TO, FIND]);
}

function callGoTo(callId = 'c1') {
  const goTo = lastPushed().find((t) => t.name.endsWith('__go_to'))!;
  return registry.handleCall('s1', callId, goTo.name, { passage: 'ch1' }, goTo.binding);
}

// A macrotask tick drains every pending microtask first, including the
// pin check's own failed-fast round trip (acp/siteToolApprovals.ts), so a
// call reaches the hold's queue before the next synchronous step.
function flushPinCheck(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("a site's tools across a reload on the same site", () => {
  beforeEach(() => {
    vi.useRealTimers();
    localStorage.clear();
    grants.resetPageGrantsForTests();
    receipts.resetSiteReceiptsForTests();
    levels.resetSiteLevelsForTests();
    gate.resetActionGateForTests();
    registry.resetPagesRegistryForTests();
    webPane.resetWebPaneForTests();
    vi.clearAllMocks();
    callTool.mockImplementation(
      async (_s: string, documentId: string, _c: string, name: string) => ({
        text: `${name} on ${documentId}`,
      })
    );
  });

  it('stay listed, unchanged, when the new page registers the same tools', async () => {
    await openTale();
    const before = lastPushed();
    expect(names(before)).toHaveLength(2);
    const pushesBefore = pushed().length;

    document('doc-2');
    tools('doc-2', [GO_TO, FIND]);

    for (const list of pushed().slice(pushesBefore)) expect(list).toEqual(before);
  });

  it('runs a call made while the page reloads on the new page, once it offers the same tool', async () => {
    await openTale();
    document('doc-2');
    const result = callGoTo();
    // The call checks its pin (acp/siteToolApprovals.ts), a round trip to
    // goose, before it reaches the hold's own queue.
    await flushPinCheck();
    tools('doc-2', [GO_TO, FIND]);

    await expect(result).resolves.toMatchObject({ text: 'go_to on doc-2' });
    expect(callTool).toHaveBeenCalledTimes(1);
  });

  it('fails a call made while the page reloads when the new page offers the tool differently', async () => {
    await openTale();
    document('doc-2');
    const result = callGoTo();
    await flushPinCheck();
    tools('doc-2', [{ ...GO_TO, description: 'Go somewhere else entirely' }, FIND]);

    const answer = await result;
    expect(answer.isError).toBe(true);
    expect(answer.text).toMatch(/no longer offers/i);
    expect(callTool).not.toHaveBeenCalled();
  });

  it('answers a call cancelled while it waits for the new page at once, and never runs it', async () => {
    await openTale();
    document('doc-2');
    const result = callGoTo('c-cancel');
    registry.handleCancel('s1', 'c-cancel');

    const answer = await Promise.race([
      result,
      new Promise((resolve) => setTimeout(() => resolve('still waiting'), 200)),
    ]);
    expect(answer).toMatchObject({ isError: true });
    tools('doc-2', [GO_TO, FIND]);
    await Promise.resolve();
    expect(callTool).not.toHaveBeenCalled();
  });

  it('withdraws the tools when the new page registers none within the hold', async () => {
    vi.useFakeTimers();
    await openTale();
    document('doc-2');
    const result = callGoTo();
    expect(names(lastPushed())).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(10_000);

    expect(names(lastPushed())).toHaveLength(0);
    expect((await result).isError).toBe(true);
    expect(callTool).not.toHaveBeenCalled();
  });

  it('withdraws the tools at once when the pane goes to another site', async () => {
    await openTale();
    document('doc-2', 'https://example.com');

    expect(names(lastPushed())).toHaveLength(0);
  });

  it('withdraws the tools at once when the pane goes to another site it may use too', async () => {
    await openTale();
    grants.requestGrant('s1', 'https://example.com');
    grants.getGrantPrompt()!.answer('always');
    document('doc-2', 'https://example.com');

    expect(names(lastPushed())).toHaveLength(0);
  });

  it('stops a call still running on the page that was replaced', async () => {
    await openTale();
    callTool.mockImplementationOnce(() => new Promise(() => {}));
    const running = callGoTo();
    await vi.waitFor(() => expect(callTool).toHaveBeenCalledTimes(1));

    document('doc-2');

    const answer = await running;
    expect(answer.isError).toBe(true);
    expect(answer.text).toMatch(/stopped offering/i);
  });

  it("never sends a held call to another site's page under the same id", async () => {
    await openTale();
    document('doc-2');
    const result = callGoTo();
    await flushPinCheck();
    const goTo = lastPushed().find((t) => t.name.endsWith('__go_to'))!;
    registry.setDocumentTools(
      's1',
      goTo.binding,
      'tale.fyi page',
      [GO_TO, FIND],
      { call: callTool, cancel: vi.fn() },
      'https://example.com'
    );

    expect((await result).isError).toBe(true);
    expect(callTool).not.toHaveBeenCalled();
  });

  it('withdraws the tools at once when the pane closes during the hold', async () => {
    await openTale();
    document('doc-2');
    emit({ type: 'closed', sessionId: 's1' });

    expect(names(lastPushed())).toHaveLength(0);
  });
});
