import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMeetingController, type MeetingControllerDeps } from './meetingController';
import type { Intervention, RecalledMemory } from './types';

const esc = (s: string) => s.replace(/([[\]():.,'!\\-])/g, '\\$1');
let clock = new Date(2026, 11, 11, 14, 0, 0);

const fredSaid: RecalledMemory = {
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

function journal(days: string[][]) {
  let call = 0;
  return vi.fn(async (_name: string, _args: Record<string, unknown>) => {
    const entries = days[Math.min(call++, days.length - 1)];
    return {
      content: [
        { type: 'text', text: JSON.stringify({ segments: [{ entries }], next_cursor: null }) },
      ],
    };
  });
}

function setup(overrides: Partial<MeetingControllerDeps> = {}) {
  const notes: { intervention: Intervention; title: string }[] = [];
  const callTool = journal([
    [esc('[14:00:05] Dana: should we do a livestream for the grant?')],
    [
      esc('[14:00:05] Dana: should we do a livestream for the grant?'),
      esc('[14:00:20] Sam (owner): only if it shows real people using it.'),
    ],
  ]);
  const deps: MeetingControllerDeps = {
    openJournal: vi.fn(async () => callTool),
    recall: vi.fn(async () => [fredSaid]),
    complete: vi.fn(async (task: 'judge' | 'reflect' | 'summarize') =>
      task === 'judge'
        ? '{"action":"surface","memory":0,"note":"Fred said the grant only funds projects with real users."}'
        : task === 'reflect'
          ? '{"action":"surface","memories":[0],"note":"This connects to what Fred said on Dec 3."}'
          : '{"summary":"Dana asked about a livestream; you said only with real users."}'
    ),
    onSummary: vi.fn(),
    retainConversation: vi.fn(async () => undefined),
    onNote: (intervention, title) => notes.push({ intervention, title }),
    now: () => clock,
    newId: () => 'meeting-1',
    ...overrides,
  };
  return { controller: createMeetingController(deps), deps, notes, callTool };
}

const now = new Date(2026, 11, 11, 14, 0, 0);

describe('createMeetingController', () => {
  beforeEach(() => {
    clock = now;
  });

  it('connects to the journal, surfaces a sourced note live, then a reflection once the talk goes quiet, and keeps it', async () => {
    const { controller, deps, notes, callTool } = setup();

    await controller.follow();
    expect(controller.state()).toEqual({ following: true, title: undefined });
    expect(deps.openJournal).toHaveBeenCalledTimes(1);

    await controller.poll();
    expect(callTool).toHaveBeenCalledWith('get_transcript', { day: '2026-12-11' });
    expect(controller.state().title).toBe('Conversation at 2:00 PM');
    expect(notes.map((n) => [n.intervention.kind, n.title])).toEqual([
      ['recollection', 'Conversation at 2:00 PM'],
    ]);
    expect(notes[0].intervention.sources[0].memory).toBe(fredSaid);

    await controller.poll();
    clock = new Date(2026, 11, 11, 14, 13, 0); // quiet past the gap and the lag
    await controller.poll();
    expect(controller.state()).toEqual({ following: true, title: undefined });
    expect(notes.map((n) => n.intervention.kind)).toEqual(['recollection', 'reflection']);

    expect(deps.retainConversation).toHaveBeenCalledTimes(2);
    const [at, reference, text] = vi.mocked(deps.retainConversation).mock.calls[0];
    expect(at).toBe(new Date(2026, 11, 11, 14, 0, 5).toISOString());
    expect(reference).toEqual({ id: 'meeting-1', title: 'Conversation at 2:00 PM', lines: [0, 1] });
    expect(text).toContain('The user: only if it shows real people using it.');
  });

  it('keeps a short summary of a conversation when it ends, as its own memory', async () => {
    const { controller, deps } = setup();
    await controller.follow();
    await controller.poll();
    await controller.poll();
    await controller.pause();
    const summarize = vi.mocked(deps.complete).mock.calls.find(([task]) => task === 'summarize');
    expect(summarize?.[1]).toContain('only if it shows real people using it.');
    const [at, reference, text] = vi.mocked(deps.retainConversation).mock.calls[1];
    expect(at).toBe(new Date(2026, 11, 11, 14, 0, 20).toISOString());
    expect(reference).toEqual({ id: 'meeting-1', title: 'Conversation at 2:00 PM', lines: [0, 1] });
    expect(text).toBe(
      'Summary of "Conversation at 2:00 PM": Dana asked about a livestream; you said only with real users.'
    );
    expect(deps.onSummary).toHaveBeenCalledWith(
      'meeting-1',
      'Dana asked about a livestream; you said only with real users.'
    );
  });

  it('writes a missing summary later from the journal, only from that conversation', async () => {
    const callTool = journal([
      [
        esc('[13:00:00] Dana: an earlier chat.'),
        esc('[14:00:05] Dana: should we do a livestream for the grant?'),
        esc('[14:00:20] Sam (owner): only if it shows real people using it.'),
        esc('[14:04:00] Dana: fine, real users first.'),
        esc('[14:20:00] Dana: a later chat.'),
      ],
    ]);
    const { controller, deps } = setup({ openJournal: vi.fn(async () => callTool) });

    const summary = await controller.summarizeFromJournal({
      id: 'meeting-0',
      title: 'Conversation at 2:00 PM',
      at: new Date(2026, 11, 11, 14, 0, 20).toISOString(),
    });

    expect(summary).toBe('Dana asked about a livestream; you said only with real users.');
    expect(callTool).toHaveBeenCalledWith('get_transcript', { day: '2026-12-11' });
    const prompt = vi.mocked(deps.complete).mock.calls.find(([task]) => task === 'summarize')?.[1];
    expect(prompt).toContain('should we do a livestream');
    expect(prompt).toContain('fine, real users first.');
    expect(prompt).not.toContain('an earlier chat.');
    expect(prompt).not.toContain('a later chat.');
    expect(deps.retainConversation).toHaveBeenCalledWith(
      new Date(2026, 11, 11, 14, 4, 0).toISOString(),
      { id: 'meeting-0', title: 'Conversation at 2:00 PM', lines: [0, 2] },
      'Summary of "Conversation at 2:00 PM": Dana asked about a livestream; you said only with real users.'
    );
    expect(deps.onSummary).toHaveBeenCalledWith(
      'meeting-0',
      'Dana asked about a livestream; you said only with real users.'
    );
  });

  it('writes no summary later when the journal has nothing near that time', async () => {
    const { controller, deps } = setup({
      openJournal: vi.fn(async () => journal([[esc('[09:00:00] Dana: a morning chat.')]])),
    });
    expect(
      await controller.summarizeFromJournal({
        id: 'meeting-0',
        title: 'Conversation at 2:00 PM',
        at: new Date(2026, 11, 11, 14, 0, 20).toISOString(),
      })
    ).toBeUndefined();
    expect(deps.complete).not.toHaveBeenCalled();
    expect(deps.retainConversation).not.toHaveBeenCalled();
  });

  it('keeps no summary when the model gives none', async () => {
    const { controller, deps } = setup({
      complete: vi.fn(async (task: 'judge' | 'reflect' | 'summarize') =>
        task === 'summarize' ? '' : '{"action":"none"}'
      ),
    });
    await controller.follow();
    await controller.poll();
    await controller.pause();
    expect(deps.retainConversation).toHaveBeenCalledTimes(1);
    expect(deps.onSummary).not.toHaveBeenCalled();
  });

  it('keeps nothing and says nothing when nothing was said', async () => {
    const { controller, deps, notes } = setup({ openJournal: vi.fn(async () => journal([[]])) });
    await controller.follow();
    await controller.poll();
    await controller.pause();
    expect(notes).toEqual([]);
    expect(deps.complete).not.toHaveBeenCalled();
    expect(deps.retainConversation).not.toHaveBeenCalled();
  });

  it('stays off, and says why, when the journal can’t be reached', async () => {
    const { controller } = setup({
      openJournal: vi.fn(async () => {
        throw new Error('journal not running');
      }),
    });
    await expect(controller.follow()).rejects.toThrow('journal not running');
    expect(controller.state().following).toBe(false);
  });

  it('treats an empty model reply as silence', async () => {
    const { controller, notes } = setup({ complete: vi.fn(async () => '') });
    await controller.follow();
    await controller.poll();
    await controller.pause();
    expect(notes).toEqual([]);
  });

  it('ends the conversation going on when paused, and reuses the journal connection after', async () => {
    const { controller, deps, notes } = setup();
    await controller.follow();
    await controller.poll();
    await controller.pause();
    expect(controller.state().following).toBe(false);
    expect(notes.map((n) => n.intervention.kind)).toEqual(['recollection', 'reflection']);
    await controller.follow();
    await controller.pause();
    expect(deps.openJournal).toHaveBeenCalledTimes(1);
  });
});
