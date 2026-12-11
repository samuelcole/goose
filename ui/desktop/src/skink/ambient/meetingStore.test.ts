import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { journalCall, openSolstoneJournal } = vi.hoisted(() => {
  const journalCall = vi.fn();
  return { journalCall, openSolstoneJournal: vi.fn(async (_cwd: string) => journalCall) };
});
vi.mock('./solstoneJournal', () => ({ openSolstoneJournal }));
vi.mock('../../utils/workingDir', () => ({ getInitialWorkingDir: () => '/tmp/work' }));

import { createMeetingStore } from './meetingStore';

const esc = (s: string) => s.replace(/([[\]():.,'!\\-])/g, '\\$1');

function page(entries: string[]) {
  return {
    content: [
      { type: 'text', text: JSON.stringify({ segments: [{ entries }], next_cursor: null }) },
    ],
  };
}

const fredSaid = {
  content: 'In "Call with Fred": Fred: the grant only funds projects with real users.',
  provenance: {
    source: 'conversation',
    chat_id: 'meeting-fred',
    at: '2026-12-03T15:00:00.000Z',
    site: null,
    fragment: null,
    conversation: { id: 'meeting-fred', title: 'Call with Fred', lines: [3, 5] },
  },
};

const bridge = {
  memory: {
    recallForTurn: vi.fn(async () => [fredSaid]),
    retainConversation: vi.fn(async () => undefined),
  },
  ambient: {
    complete: vi.fn(async (task: string) =>
      task === 'judge'
        ? '{"action":"surface","memory":0,"note":"Fred said the grant only funds real users."}'
        : '{"action":"none"}'
    ),
  },
};

describe('meetingStore', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(new Date(2026, 11, 11, 14, 0, 0));
    (window as unknown as { electron: unknown }).electron = bridge;
    journalCall.mockReset();
    journalCall.mockResolvedValue(page([esc('[14:00:05] Dana: a livestream for the grant?')]));
    openSolstoneJournal.mockClear();
  });
  afterEach(() => vi.useRealTimers());

  it('connects, listens, polls on a timer, collects sourced notes, and stops', async () => {
    const store = createMeetingStore({ pollMs: 20_000 });
    const seen: string[] = [];
    store.subscribe(() => seen.push(store.get().phase));

    await store.start();
    expect(openSolstoneJournal).toHaveBeenCalledWith('/tmp/work');
    expect(store.get()).toMatchObject({ phase: 'listening', title: 'Meeting at 2:00 PM' });
    expect(seen).toEqual(['connecting', 'listening']);

    await vi.advanceTimersByTimeAsync(20_000);
    expect(journalCall).toHaveBeenCalledTimes(1);
    expect(store.get().notes).toEqual([
      expect.objectContaining({
        kind: 'recollection',
        meeting: 'Meeting at 2:00 PM',
        note: 'Fred said the grant only funds real users.',
        sources: [{ title: 'Call with Fred', lines: [3, 5], at: '2026-12-03T15:00:00.000Z' }],
      }),
    ]);

    await store.stop();
    expect(store.get().phase).toBe('idle');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(journalCall).toHaveBeenCalledTimes(2); // the last read on stop, then nothing
    expect(bridge.memory.retainConversation).toHaveBeenCalledTimes(1);
  });

  it('shows why it could not connect, and stays off', async () => {
    openSolstoneJournal.mockRejectedValueOnce(
      new Error("Couldn't connect to your Solstone journal")
    );
    const store = createMeetingStore({ pollMs: 20_000 });
    await store.start();
    expect(store.get()).toMatchObject({
      phase: 'error',
      error: "Couldn't connect to your Solstone journal",
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(journalCall).not.toHaveBeenCalled();
  });

  it('keeps the reason a connection failed, for the app to explain', async () => {
    openSolstoneJournal.mockRejectedValueOnce(
      Object.assign(new Error('pairing timed out'), { reason: 'pairing' })
    );
    const store = createMeetingStore({ pollMs: 20_000 });
    await store.start();
    expect(store.get()).toMatchObject({ phase: 'error', errorReason: 'pairing' });
    openSolstoneJournal.mockRejectedValueOnce(new Error('something else'));
    await store.start();
    expect(store.get().errorReason).toBeUndefined();
  });

  it('dismisses a note', async () => {
    const store = createMeetingStore({ pollMs: 20_000 });
    await store.start();
    await vi.advanceTimersByTimeAsync(20_000);
    const [note] = store.get().notes;
    store.dismiss(note.id);
    expect(store.get().notes).toEqual([]);
  });
});
