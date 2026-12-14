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

const settings: Record<string, unknown> = {};
const bridge = {
  getSetting: vi.fn(async (key: string) => settings[key]),
  setSetting: vi.fn(async (key: string, value: unknown) => {
    settings[key] = value;
  }),
  memory: {
    recallForTurn: vi.fn(async (_sessionId: string, _text: string): Promise<unknown[]> => [
      fredSaid,
    ]),
    retainConversation: vi.fn(
      async (_at: string, _conversation: { id: string }, _text: string) => undefined
    ),
  },
  ambient: {
    complete: vi.fn(async (task: string): Promise<string> =>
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
    bridge.memory.retainConversation.mockClear();
    bridge.memory.recallForTurn.mockImplementation(async () => [fredSaid]);
    bridge.ambient.complete.mockClear();
    bridge.ambient.complete.mockImplementation(async (task: string) =>
      task === 'judge'
        ? '{"action":"surface","memory":0,"note":"Fred said the grant only funds real users."}'
        : '{"action":"none"}'
    );
    for (const key of Object.keys(settings)) delete settings[key];
  });
  afterEach(() => vi.useRealTimers());

  it('follows once switched on, polls on a timer, collects sourced notes, and remembers the switch', async () => {
    const store = createMeetingStore({ pollMs: 20_000 });
    const seen: string[] = [];
    store.subscribe(() => seen.push(store.get().phase));

    await store.follow();
    expect(openSolstoneJournal).toHaveBeenCalledWith('/tmp/work');
    expect(settings.skinkFollowConversations).toBe(true);
    expect(store.get().phase).toBe('listening');
    expect(seen).toEqual(['connecting', 'listening']);

    await vi.advanceTimersByTimeAsync(20_000);
    expect(journalCall).toHaveBeenCalledTimes(1);
    expect(store.get().conversation).toBe('Conversation at 2:00 PM');
    expect(store.get().notes).toEqual([
      expect.objectContaining({
        at: new Date().toISOString(),
        kind: 'recollection',
        meeting: 'Conversation at 2:00 PM',
        note: 'Fred said the grant only funds real users.',
        sources: [
          {
            title: 'Call with Fred',
            lines: [3, 5],
            at: '2026-12-03T15:00:00.000Z',
            conversationId: 'meeting-fred',
            content: fredSaid.content,
          },
        ],
      }),
    ]);
  });

  it('ends and keeps a conversation by itself once the talk goes quiet', async () => {
    const store = createMeetingStore({ pollMs: 20_000 });
    await store.follow();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(bridge.memory.retainConversation).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(13 * 60_000);
    expect(bridge.memory.retainConversation).toHaveBeenCalledTimes(1);
    expect(store.get()).toMatchObject({ phase: 'listening', conversation: undefined });
  });

  it('pauses: ends the conversation going on, stops reading, and remembers the switch is off', async () => {
    const store = createMeetingStore({ pollMs: 20_000 });
    await store.follow();
    await vi.advanceTimersByTimeAsync(20_000);
    await store.pause();
    expect(store.get().phase).toBe('off');
    expect(settings.skinkFollowConversations).toBe(false);
    expect(bridge.memory.retainConversation).toHaveBeenCalledTimes(1);
    const reads = journalCall.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(journalCall).toHaveBeenCalledTimes(reads);
  });

  it('picks up where the user left it when the app starts', async () => {
    const off = createMeetingStore({ pollMs: 20_000 });
    await off.resume();
    expect(off.get().phase).toBe('off');
    expect(openSolstoneJournal).not.toHaveBeenCalled();

    settings.skinkFollowConversations = true;
    const on = createMeetingStore({ pollMs: 20_000 });
    await Promise.all([on.resume(), on.resume()]); // StrictMode runs effects twice
    expect(on.get().phase).toBe('listening');
    expect(openSolstoneJournal).toHaveBeenCalledTimes(1);
  });

  it('carries on from where it got to after a restart, so an open conversation isn’t lost', async () => {
    const first = createMeetingStore({ pollMs: 20_000 });
    await first.follow();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(settings.skinkFollowFrom).toBe(new Date(2026, 11, 11, 14, 0, 5).toISOString());

    vi.setSystemTime(new Date(2026, 11, 11, 14, 10, 0)); // the app restarts mid-conversation
    journalCall.mockResolvedValue(
      page([
        esc('[14:00:05] Dana: a livestream for the grant?'),
        esc('[14:04:00] Dana: still on the grant'),
        esc('[14:09:00] Dana: and still'),
      ])
    );
    const second = createMeetingStore({ pollMs: 20_000 });
    await second.resume();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(second.get().conversation).toBe('Conversation at 2:00 PM');
  });

  it('moves past a conversation once it is kept, and forgets the place when paused', async () => {
    const store = createMeetingStore({ pollMs: 20_000 });
    await store.follow();
    await vi.advanceTimersByTimeAsync(20_000 + 13 * 60_000);
    expect(bridge.memory.retainConversation).toHaveBeenCalledTimes(1);
    expect(settings.skinkFollowFrom).toBe(new Date(2026, 11, 11, 14, 0, 6).toISOString());
    await store.pause();
    expect(settings.skinkFollowFrom).toBeUndefined();
  });

  it('doesn’t reach back more than two hours after a long time closed', async () => {
    settings.skinkFollowConversations = true;
    settings.skinkFollowFrom = new Date(2026, 11, 11, 9, 0, 0).toISOString();
    journalCall.mockResolvedValue(
      page([esc('[11:30:00] Dana: long before'), esc('[12:30:00] Dana: within reach')])
    );
    const store = createMeetingStore({ pollMs: 20_000 });
    await store.resume();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(bridge.memory.retainConversation).toHaveBeenCalledTimes(1);
    expect(bridge.memory.retainConversation.mock.calls[0]).toEqual([
      expect.any(String),
      expect.objectContaining({ title: 'Conversation at 12:30 PM', lines: [0, 0] }),
      expect.any(String),
    ]);
  });

  it('has the summary of a conversation it just kept, without asking memory', async () => {
    bridge.ambient.complete.mockImplementation(async (task: string) =>
      task === 'summarize' ? '{"summary":"Dana asked about a livestream."}' : '{"action":"none"}'
    );
    const store = createMeetingStore({ pollMs: 20_000 });
    await store.follow();
    await vi.advanceTimersByTimeAsync(20_000);
    await store.pause();
    const id = vi.mocked(bridge.memory.retainConversation).mock.calls[0][1].id;
    bridge.memory.recallForTurn.mockClear();
    expect(
      await store.summaryFor({ title: 'Conversation at 2:00 PM', at: '', conversationId: id })
    ).toBe('Dana asked about a livestream.');
    expect(bridge.memory.recallForTurn).not.toHaveBeenCalled();
  });

  it('finds an earlier conversation’s summary in memory, only from that conversation', async () => {
    const summary = (id: string, text: string) => ({
      content: `Summary of "Call with Fred": ${text}`,
      provenance: {
        ...fredSaid.provenance,
        conversation: { id, title: 'Call with Fred', lines: [0, 9] },
      },
    });
    bridge.memory.recallForTurn.mockResolvedValueOnce([
      fredSaid,
      summary('another-call', 'Not this one.'),
      summary('meeting-fred', 'Fred explained the grant rules.'),
    ]);
    const store = createMeetingStore({ pollMs: 20_000 });
    const source = { title: 'Call with Fred', at: '', conversationId: 'meeting-fred' };
    expect(await store.summaryFor(source)).toBe('Fred explained the grant rules.');
    expect(bridge.memory.recallForTurn).toHaveBeenCalledWith(
      'ambient-meeting',
      'Summary of "Call with Fred"'
    );
    bridge.memory.recallForTurn.mockResolvedValueOnce([]);
    expect(
      await store.summaryFor({ ...source, conversationId: 'never-summarized' })
    ).toBeUndefined();
    expect(await store.summaryFor({ title: 'A chat', at: '' })).toBeUndefined();
  });

  it('writes a summary from the journal when an earlier conversation has none, once', async () => {
    bridge.memory.recallForTurn.mockResolvedValue([]);
    journalCall.mockResolvedValue(
      page([
        esc('[10:07:00] Dana: should we do a livestream for the grant?'),
        esc('[10:07:30] Sam (owner): only if it shows real people using it.'),
      ])
    );
    bridge.ambient.complete.mockImplementation(async (task: string) =>
      task === 'summarize' ? '{"summary":"Dana asked about a livestream."}' : '{"action":"none"}'
    );
    const store = createMeetingStore({ pollMs: 20_000 });
    const source = {
      title: 'Conversation at 10:07 AM',
      at: new Date(2026, 11, 11, 10, 7, 30).toISOString(),
      conversationId: 'morning',
    };

    const [first, second] = await Promise.all([store.summaryFor(source), store.summaryFor(source)]);
    expect(first).toBe('Dana asked about a livestream.');
    expect(second).toBe('Dana asked about a livestream.');
    expect(await store.summaryFor(source)).toBe('Dana asked about a livestream.');
    const summarized = bridge.ambient.complete.mock.calls.filter(([task]) => task === 'summarize');
    expect(summarized).toHaveLength(1);
    expect(bridge.memory.retainConversation).toHaveBeenCalledWith(
      new Date(2026, 11, 11, 10, 7, 30).toISOString(),
      { id: 'morning', title: 'Conversation at 10:07 AM', lines: [0, 1] },
      'Summary of "Conversation at 10:07 AM": Dana asked about a livestream.'
    );
  });

  it('shows why it could not connect, and stays off', async () => {
    openSolstoneJournal.mockRejectedValueOnce(
      new Error("Couldn't connect to your Solstone journal")
    );
    const store = createMeetingStore({ pollMs: 20_000 });
    await store.follow();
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
    await store.follow();
    expect(store.get()).toMatchObject({ phase: 'error', errorReason: 'pairing' });
    openSolstoneJournal.mockRejectedValueOnce(new Error('something else'));
    await store.follow();
    expect(store.get().errorReason).toBeUndefined();
  });

  it('dismisses a note', async () => {
    const store = createMeetingStore({ pollMs: 20_000 });
    await store.follow();
    await vi.advanceTimersByTimeAsync(20_000);
    const [note] = store.get().notes;
    store.dismiss(note.id);
    expect(store.get().notes).toEqual([]);
  });
});
