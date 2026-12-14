import { beforeEach, describe, expect, it, vi } from 'vitest';

const steer = vi.hoisted(() => vi.fn());
const snapshot = vi.hoisted(() => ({ activeRunId: 'run-1' as string | null }));
vi.mock('../prompt', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../prompt')>()),
  acpSteerAppContext: steer,
}));
vi.mock('../chatSessionStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../chatSessionStore')>();
  return {
    ...actual,
    acpChatSessionStore: {
      ...actual.acpChatSessionStore,
      getSnapshot: () => ({ activeRunId: snapshot.activeRunId }),
    },
  };
});

const { handPaneBackToAgent } = await import('../handPaneBack');
const paneControl = await import('../paneControl');

const scroll = { kind: 'scroll' as const, url: 'https://shop.example/', at: Date.now() };

describe('handing the web pane back to the agent', () => {
  beforeEach(() => {
    paneControl.resetPaneControlForTests();
    steer.mockReset().mockResolvedValue(undefined);
    snapshot.activeRunId = 'run-1';
  });

  it('lets the agent drive again and tells it at once, in the running turn, out of the chat', async () => {
    paneControl.letAgentDrivePane('s1', 'turn');
    paneControl.takePaneFromAgent('s1', scroll);

    await handPaneBackToAgent('s1');

    expect(paneControl.agentMayDrivePane('s1')).toBe(true);
    expect(steer).toHaveBeenCalledTimes(1);
    const [sessionId, blocks, runId] = steer.mock.calls[0];
    expect(sessionId).toBe('s1');
    expect(runId).toBe('run-1');
    expect(blocks).toEqual([
      expect.objectContaining({
        type: 'resource',
        annotations: { audience: ['assistant'] },
        resource: expect.objectContaining({
          text: expect.stringMatching(/handed the web pane back/i),
        }),
      }),
    ]);
  });

  it('does nothing outside a turn the user started, where there is nothing to hand back', async () => {
    paneControl.takePaneFromAgent('s1', scroll);

    await handPaneBackToAgent('s1');

    expect(paneControl.agentMayDrivePane('s1')).toBe(false);
    expect(steer).not.toHaveBeenCalled();
  });

  it('hands the pane back without a note when no run is active to steer into', async () => {
    snapshot.activeRunId = null;
    paneControl.letAgentDrivePane('s1', 'turn');
    paneControl.takePaneFromAgent('s1', scroll);

    await handPaneBackToAgent('s1');

    expect(paneControl.agentMayDrivePane('s1')).toBe(true);
    expect(steer).not.toHaveBeenCalled();
  });

  it('tells the agent once when the user presses Hand back twice', async () => {
    paneControl.letAgentDrivePane('s1', 'turn');
    paneControl.takePaneFromAgent('s1', scroll);

    await Promise.all([handPaneBackToAgent('s1'), handPaneBackToAgent('s1')]);

    expect(steer).toHaveBeenCalledTimes(1);
  });

  it('keeps the pane handed back when the note fails to reach the agent', async () => {
    steer.mockRejectedValue(new Error('no run'));
    paneControl.letAgentDrivePane('s1', 'turn');
    paneControl.takePaneFromAgent('s1', scroll);

    await expect(handPaneBackToAgent('s1')).resolves.toBeUndefined();

    expect(paneControl.agentMayDrivePane('s1')).toBe(true);
  });
});
