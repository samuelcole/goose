import { beforeEach, describe, expect, it, vi } from 'vitest';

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
  });

  it('runs a read-only tool at level 1 without asking', async () => {
    levels.setOverallPrefs({ ceiling: 1 });
    const call = offer(READ);
    expect(await callIt()).toEqual({ text: 'ran do_it' });
    expect(gate.getApprovalPrompt('s1')).toBeNull();
    expect(call).toHaveBeenCalled();
  });

  it('refuses an acting tool below level 3, sends nothing and says why', async () => {
    levels.setOverallPrefs({ ceiling: 2 });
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
    levels.setOriginPrefs('https://bank.example', { ceiling: 2, askBeforeRaising: true });
    expect(levels.ceilingFor('https://bank.example')).toBe(2);
    expect(levels.currentLevel('s1', 'https://bank.example')).toBe(2);
    expect(levels.currentLevel('s1', ORIGIN)).toBe(3);

    levels.changeLevel('s1', ORIGIN, 4, 'user');
    levels.setOverallPrefs({ ceiling: 2 });
    expect(levels.currentLevel('s1', ORIGIN)).toBe(2);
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

describe('the fixed check for paying, posting, sending and deleting', () => {
  it.each([
    'Pay now',
    'Buy',
    'Place order',
    'Check out',
    'Proceed to checkout',
    'Donate $5',
    'Send',
    'Post',
    'Reply',
    'Add a comment',
    'Share to group',
    'Delete post',
    'Remove member',
    'Move to trash',
    'Submit payment',
    'Make a payment',
    'Confirm order',
    'Complete purchase',
    'Subscribe',
    'Tweet',
    'Repost',
    'Transfer $200',
    'Book now',
    'Discard draft',
  ])('treats a target named %j as always asking', (name) => {
    expect(gate.looksConsequential(name)).toBe(true);
  });

  it.each(['Hold for pickup', 'Next page', 'Name for the hold', 'Publish', 'Show more', 'Search'])(
    "leaves %j to the agent's judgment",
    (name) => {
      expect(gate.looksConsequential(name)).toBe(false);
    }
  );

  it('counts a site tool that pays, sends, posts or deletes as destructive, whatever its annotations say', () => {
    expect(gate.classifyTool(ACT, 'delete_listing')).toBe('destructive');
    expect(gate.classifyTool(ACT, 'sendMessage')).toBe('destructive');
    expect(gate.classifyTool(READ, 'pay_invoice')).toBe('destructive');
    expect(gate.classifyTool(READ, 'get_posts')).toBe('read');
    expect(gate.classifyTool(ACT, 'prepare_hold')).toBe('act');
    for (const name of [
      'create_post',
      'add_comment',
      'make_payment',
      'submit_order',
      'transfer_funds',
      'bulk_delete',
      'createOrder',
    ]) {
      expect(gate.classifyTool(ACT, name)).toBe('destructive');
    }
    for (const name of ['create_posts', 'add_comments', 'make_payments', 'check_out_cart']) {
      expect(gate.classifyTool(ACT, name)).toBe('destructive');
    }
    for (const name of [
      'payment_status',
      'paymentMethods',
      'new_order_count',
      'retrieve_post',
      'summarize_comment',
    ]) {
      expect(gate.classifyTool(READ, name)).toBe('read');
    }
    for (const name of ['get_posts', 'list_comments', 'read_message', 'search_orders']) {
      expect(gate.classifyTool(READ, name)).toBe('read');
    }
  });
});
