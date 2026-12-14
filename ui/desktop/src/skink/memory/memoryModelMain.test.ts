import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { createWindowModel } from './memoryModelMain';

function fakeWindow() {
  const sent: Array<{ channel: string; payload: { id: string } }> = [];
  const webContents = {
    send: vi.fn((channel: string, payload: { id: string }) => sent.push({ channel, payload })),
  };
  return { sent, destroyed: false, webContents, isDestroyed: () => false };
}

function setUp(timeoutMs = 1000) {
  const ipc = new EventEmitter();
  const win = fakeWindow();
  const complete = createWindowModel({
    ipcMain: ipc as never,
    pickWindow: () => win as never,
    timeoutMs,
  });
  const reply = (sender: unknown, id: string, answer: unknown) =>
    ipc.emit('skink-memory:model-result', { sender }, id, answer);
  return { ipc, win, complete, reply };
}

const REQUEST = { system: 'Judge.', messages: [{ role: 'user' as const, text: 'I like green' }] };

describe("the memory server's model calls, answered by a chat window", () => {
  it('asks a window and resolves with its answer', async () => {
    const { win, complete, reply } = setUp();
    const answer = complete(REQUEST);
    expect(win.sent).toHaveLength(1);
    expect(win.sent[0].channel).toBe('skink-memory:model-request');
    expect(win.sent[0].payload).toMatchObject({ request: REQUEST });
    reply(win.webContents, win.sent[0].payload.id, { text: 'verdict' });
    await expect(answer).resolves.toBe('verdict');
  });

  it("ignores an answer from a window it didn't ask", async () => {
    const { win, complete, reply } = setUp(200);
    const answer = complete(REQUEST);
    reply({ other: true }, win.sent[0].payload.id, { text: 'forged' });
    await expect(answer).rejects.toThrow('did not answer');
  });

  it('fails when the window reports an error', async () => {
    const { win, complete, reply } = setUp();
    const answer = complete(REQUEST);
    reply(win.webContents, win.sent[0].payload.id, { error: 'No model is set up.' });
    await expect(answer).rejects.toThrow('No model is set up.');
  });

  it('fails at once when there is no window to ask', async () => {
    const complete = createWindowModel({
      ipcMain: new EventEmitter() as never,
      pickWindow: () => undefined,
      timeoutMs: 1000,
    });
    await expect(complete(REQUEST)).rejects.toThrow('No window');
  });
});
