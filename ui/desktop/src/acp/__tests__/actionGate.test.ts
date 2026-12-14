import { beforeEach, describe, expect, it, vi } from 'vitest';

// goose answers that it isn't always allowing these tools, so a page tool's
// pin check (acp/siteToolApprovals.ts) passes without asking.
vi.mock(import('../permissions'), async (importOriginal) => ({
  ...(await importOriginal()),
  listTools: vi.fn().mockResolvedValue([]),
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

const registry = await import('../pagesRegistry');
const receipts = await import('../siteReceipts');
const levels = await import('../siteLevels');
const gate = await import('../actionGate');
const paneControl = await import('../paneControl');

const ORIGIN = 'https://shop.example';
const READ = { readOnlyHint: true };
const ACT = { readOnlyHint: false, destructiveHint: false };

function offer(annotations?: Record<string, unknown>) {
  const call = vi.fn(async (name: string) => ({ text: `ran ${name}` }));
  registry.setDocumentTools(
    's1',
    'doc-1',
    'shop page',
    [{ name: 'do_it', description: 'does it', annotations }],
    { call, cancel: vi.fn() },
    ORIGIN
  );
  return call;
}

function callIt(callId = 'c1') {
  return registry.handleCall('s1', callId, 'shop_page__do_it', { title: 'Hatchet' }, 'doc-1');
}

async function nextPrompt() {
  await vi.waitFor(() => expect(gate.getApprovalPrompt('s1')).not.toBeNull());
  return gate.getApprovalPrompt('s1')!;
}

describe('classifyTool', () => {
  it('follows MCP annotation defaults', () => {
    expect(gate.classifyTool(READ)).toBe('read');
    expect(gate.classifyTool(ACT)).toBe('act');
    expect(gate.classifyTool(undefined)).toBe('destructive');
    expect(gate.classifyTool({})).toBe('destructive');
    expect(gate.classifyTool({ readOnlyHint: false })).toBe('destructive');
    expect(gate.classifyTool({ readOnlyHint: true, destructiveHint: true })).toBe('destructive');
  });
});

describe('the level gate on page tools', () => {
  beforeEach(() => {
    registry.resetPagesRegistryForTests();
    receipts.resetSiteReceiptsForTests();
    levels.resetSiteLevelsForTests();
    gate.resetActionGateForTests();
    // These calls stand for the agent's, in a turn the user started.
    paneControl.letAgentDrivePane('s1', 'turn');
  });

  it('runs a read-only tool at level 1 without asking', async () => {
    levels.setOverallPrefs({ ceiling: 1 });
    const call = offer(READ);
    expect(await callIt()).toEqual({ text: 'ran do_it' });
    expect(gate.getApprovalPrompt('s1')).toBeNull();
    expect(call).toHaveBeenCalled();
  });

  it('refuses an acting tool below level 3, sends nothing and says why', async () => {
    levels.setOverallPrefs({ ceiling: 1 });
    const call = offer(ACT);
    const result = await callIt();
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/act_with_ok/);
    expect(result.text).not.toMatch(/level \d|\b[1-4]\b/i);
    expect(result.text).toMatch(/allows at most/i);
    expect(call).not.toHaveBeenCalled();
    expect(receipts.receiptsForOrigin(ORIGIN)).toEqual([]);
  });

  it('asks at level 3, showing the tool and its arguments, and runs on yes', async () => {
    const call = offer(ACT);
    const pending = callIt();
    const prompt = await nextPrompt();
    expect(prompt).toMatchObject({
      kind: 'actions',
      origin: ORIGIN,
      actions: [{ tool: 'do_it', args: { title: 'Hatchet' }, destructive: false }],
    });
    expect(call).not.toHaveBeenCalled();
    prompt.answer('yes');
    expect(await pending).toEqual({ text: 'ran do_it' });
    expect(receipts.receiptsForOrigin(ORIGIN)).toHaveLength(1);
  });

  it('does nothing on no, and asks the agent to talk it over on talk', async () => {
    const call = offer(ACT);
    const first = callIt('c1');
    (await nextPrompt()).answer('no');
    expect((await first).text).toMatch(/said no/i);

    const second = callIt('c2');
    (await nextPrompt()).answer('talk');
    const talked = await second;
    expect(talked.isError).toBe(true);
    expect(talked.text).toMatch(/talk/i);
    expect(call).not.toHaveBeenCalled();
    expect(receipts.receiptsForOrigin(ORIGIN)).toEqual([]);
  });

  it('runs an acting tool at level 4 without asking, but still asks for a destructive one', async () => {
    levels.setOverallPrefs({ ceiling: 4, askBeforeRaising: false });
    levels.changeLevel('s1', ORIGIN, 4, 'user');
    offer(ACT);
    expect(await callIt('c1')).toEqual({ text: 'ran do_it' });

    offer(undefined);
    const pending = callIt('c2');
    const prompt = await nextPrompt();
    expect(prompt).toMatchObject({ actions: [{ destructive: true }] });
    prompt.answer('yes');
    expect(await pending).toEqual({ text: 'ran do_it' });
  });

  it("takes the question down and fails the call when the user stops the pane's calls", async () => {
    const call = offer(ACT);
    const pending = callIt();
    await nextPrompt();
    registry.stopPageCalls('s1');
    expect((await pending).text).toMatch(/stopped/i);
    expect(gate.getApprovalPrompt('s1')).toBeNull();
    expect(call).not.toHaveBeenCalled();
  });

  it('takes the question down when goose cancels the call', async () => {
    offer(ACT);
    const pending = callIt();
    await nextPrompt();
    registry.handleCancel('s1', 'c1');
    expect((await pending).isError).toBe(true);
    expect(gate.getApprovalPrompt('s1')).toBeNull();
  });
});

describe('site levels', () => {
  beforeEach(() => {
    levels.resetSiteLevelsForTests();
    gate.resetActionGateForTests();
  });

  it('defaults to a ceiling of 3, asking before moving up, and starts each site at 3', () => {
    expect(levels.ceilingFor(ORIGIN)).toBe(3);
    expect(levels.asksBeforeRaising(ORIGIN)).toBe(true);
    expect(levels.currentLevel('s1', ORIGIN)).toBe(3);
  });

  it("lets a site's own setting replace the overall one, and keeps the level under the ceiling", () => {
    levels.setOverallPrefs({ ceiling: 4 });
    levels.setOriginPrefs('https://bank.example', { ceiling: 1, askBeforeRaising: true });
    expect(levels.ceilingFor('https://bank.example')).toBe(1);
    expect(levels.currentLevel('s1', 'https://bank.example')).toBe(1);
    expect(levels.currentLevel('s1', ORIGIN)).toBe(3);

    levels.changeLevel('s1', ORIGIN, 4, 'user');
    levels.setOverallPrefs({ ceiling: 1 });
    expect(levels.currentLevel('s1', ORIGIN)).toBe(1);
  });

  it('persists preferences', () => {
    levels.setOverallPrefs({ ceiling: 4, askBeforeRaising: false });
    levels.reloadSiteLevelsForTests();
    expect(levels.ceilingFor(ORIGIN)).toBe(4);
    expect(levels.asksBeforeRaising(ORIGIN)).toBe(false);
  });

  it('refuses an agent request above the ceiling', async () => {
    const result = await gate.requestLevel('s1', ORIGIN, 4, 'forty posts to tidy');
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/only they can allow more/i);
    expect(result.text).not.toMatch(/level \d|\b[1-4]\b/i);
    expect(levels.currentLevel('s1', ORIGIN)).toBe(3);
  });

  it('asks before moving up, then records who changed it and why, with an undo', async () => {
    levels.setOverallPrefs({ ceiling: 4 });
    const pending = gate.requestLevel('s1', ORIGIN, 4, 'forty posts to tidy');
    const prompt = await nextPrompt();
    expect(prompt).toMatchObject({ kind: 'level', from: 3, to: 4, reason: 'forty posts to tidy' });
    prompt.answer('yes');
    const result = await pending;
    expect(result.isError).toBeFalsy();
    expect(levels.currentLevel('s1', ORIGIN)).toBe(4);

    const change = levels.latestChange('s1', ORIGIN)!;
    expect(change).toMatchObject({ from: 3, to: 4, by: 'agent', reason: 'forty posts to tidy' });
    levels.undoLevelChange(change.id);
    expect(levels.currentLevel('s1', ORIGIN)).toBe(3);
    expect(levels.getLevelChange(change.id)?.undone).toBe(true);
  });

  it('moves up without asking when the user said it may, and moves down without asking', async () => {
    levels.setOverallPrefs({ ceiling: 4, askBeforeRaising: false });
    expect((await gate.requestLevel('s1', ORIGIN, 4, 'batch')).isError).toBeFalsy();
    expect(levels.currentLevel('s1', ORIGIN)).toBe(4);

    levels.setOverallPrefs({ askBeforeRaising: true });
    expect((await gate.requestLevel('s1', ORIGIN, 1, 'just reading')).isError).toBeFalsy();
    expect(gate.getApprovalPrompt('s1')).toBeNull();
    expect(levels.currentLevel('s1', ORIGIN)).toBe(1);
  });
});

describe('site tools are judged by their annotations, not their names', () => {
  it("doesn't read a tool's name, in any language", () => {
    for (const name of ['delete_listing', 'sendMessage', 'pay_invoice', 'supprimer_annonce']) {
      expect(gate.classifyTool(ACT)).toBe('act');
      expect(gate.decide('s1', ORIGIN, name, READ)).toEqual({ kind: 'run' });
    }
  });
});

describe('answering an approval card while the user holds the web pane', () => {
  const ask = () =>
    gate.askApproval({
      kind: 'actions',
      sessionId: 's1',
      origin: ORIGIN,
      actions: [{ tool: 'do_it', args: {}, destructive: false }],
    });

  beforeEach(() => paneControl.resetPaneControlForTests());

  it('hands the pane back on Yes: approving in the chat is the user using the chat', async () => {
    paneControl.letAgentDrivePane('s1', 'turn');
    paneControl.takePaneFromAgent('s1', { kind: 'scroll', url: ORIGIN + '/', at: Date.now() });
    const { answer } = ask();
    (await nextPrompt()).answer('yes');
    expect(await answer).toBe('yes');
    expect(paneControl.paneRefusalText('s1', 'webpane_open')).toBeNull();
  });

  it.each(['no', 'talk'] as const)('keeps the hold on %s', async (choice) => {
    paneControl.takePaneFromAgent('s1', { kind: 'scroll', url: ORIGIN + '/', at: Date.now() });
    const { answer } = ask();
    (await nextPrompt()).answer(choice);
    await answer;
    expect(paneControl.paneRefusalText('s1', 'webpane_open')).not.toBeNull();
  });

  it('keeps the hold when the card is withdrawn', async () => {
    paneControl.takePaneFromAgent('s1', { kind: 'scroll', url: ORIGIN + '/', at: Date.now() });
    const { answer, withdraw } = ask();
    withdraw();
    await answer;
    expect(paneControl.paneRefusalText('s1', 'webpane_open')).not.toBeNull();
  });

  it("leaves another chat's hold alone", async () => {
    paneControl.takePaneFromAgent('s2', { kind: 'click', url: ORIGIN + '/', at: Date.now() });
    const { answer } = ask();
    (await nextPrompt()).answer('yes');
    await answer;
    expect(paneControl.paneRefusalText('s2', 'webpane_open')).not.toBeNull();
  });

  it("doesn't turn the switch on for a Yes outside a turn the user started, as in a hidden turn", async () => {
    const { answer } = ask();
    (await nextPrompt()).answer('yes');
    await answer;
    expect(paneControl.agentMayDrivePane('s1')).toBe(false);
  });
});

describe('one level for guiding and pointing', () => {
  it('reads a saved "point at things" as guiding, overall and per site', () => {
    localStorage.setItem(
      'skink.acting',
      JSON.stringify({
        ceiling: 2,
        askBeforeRaising: false,
        origins: { 'https://bank.example': { ceiling: 2, askBeforeRaising: true } },
      })
    );
    levels.reloadSiteLevelsForTests();
    expect(levels.getActingPrefs()).toMatchObject({
      ceiling: 1,
      askBeforeRaising: false,
      origins: { 'https://bank.example': { ceiling: 1, askBeforeRaising: true } },
    });
    localStorage.removeItem('skink.acting');
    levels.reloadSiteLevelsForTests();
  });

  it('offers the agent three levels, and still understands "point" as guiding', () => {
    expect(Object.values(gate.LEVEL_NAMES)).toEqual(['guide', 'act_with_ok', 'act_on_own']);
    expect(gate.levelFromName('point')).toBe(1);
    expect(gate.levelWords(1)).toMatch(/point/);
    expect(levels.isActingLevel(2)).toBe(false);
  });
});
