import { beforeEach, describe, expect, it, vi } from 'vitest';
import packageJson from '../../package.json';

const sessionSystemPromptSet_unstable = vi.fn().mockResolvedValue({});

vi.mock('../acp/acpConnection', () => ({
  getAcpClient: () => Promise.resolve({ goose: { sessionSystemPromptSet_unstable } }),
}));

const { applySkinkIdentity } = await import('./identity');

describe('applySkinkIdentity', () => {
  beforeEach(() => {
    sessionSystemPromptSet_unstable.mockClear();
  });

  it("appends an identity section under the app's own name to the session's system prompt", async () => {
    await applySkinkIdentity('session-1');

    expect(sessionSystemPromptSet_unstable).toHaveBeenCalledTimes(1);
    const request = sessionSystemPromptSet_unstable.mock.calls[0][0];
    expect(request).toMatchObject({ sessionId: 'session-1', mode: 'append' });
    expect(request.key).toBeTruthy();
    expect(request.text).toContain(`Your name is ${packageJson.productName}.`);
  });

  it('sends the same key every time, so reopening a chat replaces the section instead of adding another', async () => {
    await applySkinkIdentity('session-1');
    await applySkinkIdentity('session-1');

    const [first, second] = sessionSystemPromptSet_unstable.mock.calls.map(([request]) => request);
    expect(second).toEqual(first);
  });
});
