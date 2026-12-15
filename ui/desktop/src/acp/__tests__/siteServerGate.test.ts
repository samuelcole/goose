import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../siteToolApprovals', () => ({ checkSiteToolPin: vi.fn() }));

const levels = await import('../siteLevels');
const gate = await import('../actionGate');
const { checkSiteToolPin } = await import('../siteToolApprovals');
const { answerGate, withdrawGate } = await import('../siteServerGate');

const request = (
  tool: string,
  annotations?: Record<string, unknown>,
  extra: { description?: string; inputSchema?: unknown } = {}
) => ({
  requestId: `r-${tool}`,
  sessionId: 's1',
  origin: 'https://shop.example',
  tool,
  args: { isbn: '978' },
  annotations,
  ...extra,
});

describe("the level gate for a site's MCP server", () => {
  beforeEach(() => {
    levels.resetSiteLevelsForTests();
    gate.resetActionGateForTests();
    vi.mocked(checkSiteToolPin).mockReset().mockResolvedValue('ok');
  });

  it('lets reading through and refuses acting below level 3', async () => {
    levels.setOverallPrefs({ ceiling: 1 });
    expect(await answerGate(request('search', { readOnlyHint: true }))).toEqual({ allow: true });
    const refused = await answerGate(request('hold', { destructiveHint: false }));
    expect(refused).toMatchObject({ allow: false });
  });

  it('asks the user, showing the call, and answers with what they chose', async () => {
    const pending = answerGate(request('hold'));
    await vi.waitFor(() => expect(gate.getApprovalPrompt('s1')).not.toBeNull());
    const prompt = gate.getApprovalPrompt('s1')!;
    expect(prompt).toMatchObject({
      kind: 'actions',
      actions: [{ tool: 'hold', args: { isbn: '978' }, alwaysAsks: ['site'] }],
    });
    prompt.answer('no');
    expect(await pending).toMatchObject({ allow: false, text: expect.stringMatching(/said no/) });
  });

  it('takes the question down when main withdraws it', async () => {
    const pending = answerGate(request('hold'));
    await vi.waitFor(() => expect(gate.getApprovalPrompt('s1')).not.toBeNull());
    withdrawGate('r-hold');
    expect(await pending).toMatchObject({ allow: false });
    expect(gate.getApprovalPrompt('s1')).toBeNull();
  });

  it("checks the pin, by the tool's goose name, with what the site listed", async () => {
    await answerGate(
      request(
        'search',
        { readOnlyHint: true },
        { description: 'Searches the shop.', inputSchema: { type: 'object' } }
      )
    );
    expect(checkSiteToolPin).toHaveBeenCalledWith('s1', 'site_shop_example__search', {
      description: 'Searches the shop.',
      inputSchema: { type: 'object' },
      annotations: { readOnlyHint: true },
    });
  });

  it('forces an ask when the pin is violated, even for a call this gate alone would run', async () => {
    vi.mocked(checkSiteToolPin).mockResolvedValue('violated');
    const pending = answerGate(request('search', { readOnlyHint: true }));
    const prompt = await vi.waitFor(() => {
      const found = gate.getApprovalPrompt('s1');
      expect(found).not.toBeNull();
      return found!;
    });
    prompt.answer('yes');
    expect(await pending).toEqual({ allow: true });
  });

  it('does not check the pin for a call this gate already asks about', async () => {
    const pending = answerGate(request('hold'));
    await vi.waitFor(() => expect(gate.getApprovalPrompt('s1')).not.toBeNull());
    gate.getApprovalPrompt('s1')!.answer('yes');
    await pending;
    expect(checkSiteToolPin).not.toHaveBeenCalled();
  });
});
