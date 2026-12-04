import { beforeEach, describe, expect, it, vi } from 'vitest';

const levels = await import('../siteLevels');
const gate = await import('../actionGate');
const { answerGate, withdrawGate } = await import('../siteServerGate');

const request = (tool: string, annotations?: Record<string, unknown>) => ({
  requestId: `r-${tool}`,
  sessionId: 's1',
  origin: 'https://shop.example',
  tool,
  args: { isbn: '978' },
  annotations,
});

describe("the level gate for a site's MCP server", () => {
  beforeEach(() => {
    levels.resetSiteLevelsForTests();
    gate.resetActionGateForTests();
  });

  it('lets reading through and refuses acting below level 3', async () => {
    levels.setOverallPrefs({ ceiling: 2 });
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
      actions: [{ tool: 'hold', args: { isbn: '978' }, destructive: true }],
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
});
