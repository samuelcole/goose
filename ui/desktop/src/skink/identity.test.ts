import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import packageJson from '../../package.json';

const sessionSystemPromptSet_unstable = vi.fn();

vi.mock('../acp/acpConnection', () => ({
  getAcpClient: () => Promise.resolve({ goose: { sessionSystemPromptSet_unstable } }),
}));

const { applySkinkIdentity, resetSkinkIdentityForTests, whenIdentityApplied } =
  await import('./identity');

describe('applySkinkIdentity', () => {
  beforeEach(() => {
    resetSkinkIdentityForTests();
    sessionSystemPromptSet_unstable.mockReset();
    sessionSystemPromptSet_unstable.mockResolvedValue({});
  });

  it("appends an identity section under the app's own name to the session's system prompt", async () => {
    await applySkinkIdentity('session-1');

    expect(sessionSystemPromptSet_unstable).toHaveBeenCalledTimes(1);
    const request = sessionSystemPromptSet_unstable.mock.calls[0][0];
    expect(request).toMatchObject({ sessionId: 'session-1', mode: 'append' });
    expect(request.key).toBeTruthy();
    expect(request.text).toContain(`Your name is ${packageJson.productName}.`);
  });

  it('sends once per session, however often a chat mounts or reopens', async () => {
    await Promise.all([applySkinkIdentity('session-1'), applySkinkIdentity('session-1')]);
    await applySkinkIdentity('session-1');
    await applySkinkIdentity('session-2');

    expect(sessionSystemPromptSet_unstable.mock.calls.map(([r]) => r.sessionId)).toEqual([
      'session-1',
      'session-2',
    ]);
  });

  it('tries again after a failed attempt', async () => {
    sessionSystemPromptSet_unstable.mockRejectedValueOnce(new Error('not connected'));

    await expect(applySkinkIdentity('session-1')).rejects.toThrow('not connected');
    await applySkinkIdentity('session-1');

    expect(sessionSystemPromptSet_unstable).toHaveBeenCalledTimes(2);
  });
});

describe('whenIdentityApplied', () => {
  beforeEach(() => {
    resetSkinkIdentityForTests();
    sessionSystemPromptSet_unstable.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('holds the first message until the name has reached goose', async () => {
    let finish: () => void = () => {};
    sessionSystemPromptSet_unstable.mockReturnValue(
      new Promise((resolve) => {
        finish = () => resolve({});
      })
    );

    let settled = false;
    const waiting = whenIdentityApplied('session-1').then(() => {
      settled = true;
    });
    await vi.waitFor(() => expect(sessionSystemPromptSet_unstable).toHaveBeenCalled());
    expect(settled).toBe(false);

    finish();
    await waiting;
    expect(settled).toBe(true);
  });

  it('never fails, and gives up waiting after the limit', async () => {
    vi.useFakeTimers();
    sessionSystemPromptSet_unstable.mockReturnValue(new Promise(() => {}));

    const waiting = whenIdentityApplied('session-1', 50);
    await vi.advanceTimersByTimeAsync(50);
    await expect(waiting).resolves.toBeUndefined();

    sessionSystemPromptSet_unstable.mockRejectedValue(new Error('not connected'));
    resetSkinkIdentityForTests();
    await expect(whenIdentityApplied('session-2', 50)).resolves.toBeUndefined();
  });
});
