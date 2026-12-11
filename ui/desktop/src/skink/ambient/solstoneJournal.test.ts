import { beforeEach, describe, expect, it, vi } from 'vitest';

const request = vi.fn();
const toolsCall = vi.fn();
vi.mock('../../acp/acpConnection', () => ({
  getAcpClient: async () => ({
    connection: { agent: { request } },
    goose: { toolsCall_unstable: toolsCall },
  }),
}));

import { SOLSTONE_EXTENSION, openSolstoneJournal } from './solstoneJournal';

describe('openSolstoneJournal', () => {
  beforeEach(() => {
    request.mockReset();
    toolsCall.mockReset();
  });

  it('opens a hidden session with the journal as its only extension, in auto mode', async () => {
    request
      .mockResolvedValueOnce({
        sessionId: 's-1',
        _meta: { extensionResults: [{ name: 'solstone', success: true }] },
      })
      .mockResolvedValueOnce({});
    toolsCall.mockResolvedValue({ content: [{ type: 'text', text: '{}' }], isError: false });

    const call = await openSolstoneJournal('/tmp/work');

    expect(request.mock.calls[0]).toEqual([
      'session/new',
      {
        cwd: '/tmp/work',
        mcpServers: [],
        _meta: { hidden: true, enabledExtensions: [SOLSTONE_EXTENSION] },
      },
    ]);
    expect(request.mock.calls[1]).toEqual([
      'session/set_mode',
      { sessionId: 's-1', modeId: 'auto' },
    ]);
    expect((SOLSTONE_EXTENSION as unknown as { server: unknown }).server).toMatchObject({
      type: 'http',
      url: 'http://127.0.0.1:7659/mcp',
    });

    expect(await call('get_transcript', { day: '2026-12-11' })).toEqual({
      content: [{ type: 'text', text: '{}' }],
      isError: false,
    });
    expect(toolsCall).toHaveBeenCalledWith({
      sessionId: 's-1',
      extensionName: 'solstone',
      name: 'solstone__get_transcript',
      arguments: { day: '2026-12-11' },
    });
  });

  it.each([
    [
      'failed to initialize MCP client: Send message error Transport [rmcp::transport::worker::WorkerTransport<…>] error: Auth required, when send discover request',
      "Pairing with Solstone didn't finish. Try again, and enter the pairing code within 5 minutes.",
    ],
    [
      'failed to initialize MCP client: error sending request: Connection refused (os error 61)',
      "Couldn't reach your Solstone journal. Is Solstone running?",
    ],
  ])('explains a failed connection in plain words', async (error, message) => {
    request.mockResolvedValueOnce({
      sessionId: 's-1',
      _meta: { extensionResults: [{ name: 'solstone', success: false, error }] },
    });
    await expect(openSolstoneJournal('/tmp/work')).rejects.toThrow(message);
  });

  it('fails with the reason when the journal did not connect', async () => {
    request.mockResolvedValueOnce({
      sessionId: 's-1',
      _meta: {
        extensionResults: [{ name: 'solstone', success: false, error: 'server said 500' }],
      },
    });
    await expect(openSolstoneJournal('/tmp/work')).rejects.toThrow(/server said 500/);
  });

  it('only calls the journal’s read tools', async () => {
    request
      .mockResolvedValueOnce({
        sessionId: 's-1',
        _meta: { extensionResults: [{ name: 'solstone', success: true }] },
      })
      .mockResolvedValueOnce({});
    const call = await openSolstoneJournal('/tmp/work');
    await expect(call('save_memory', {})).rejects.toThrow(/not read/);
    expect(toolsCall).not.toHaveBeenCalled();
  });
});
