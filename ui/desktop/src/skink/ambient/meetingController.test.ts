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
    complete: vi.fn(async (task: 'judge' | 'reflect') =>
      task === 'judge'
        ? '{"action":"surface","memory":0,"note":"Fred said the grant only funds projects with real users."}'
        : '{"action":"surface","memories":[0],"note":"This connects to what Fred said on Dec 3."}'
    ),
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

    expect(deps.retainConversation).toHaveBeenCalledTimes(1);
    const [at, reference, text] = vi.mocked(deps.retainConversation).mock.calls[0];
    expect(at).toBe(new Date(2026, 11, 11, 14, 0, 5).toISOString());
    expect(reference).toEqual({ id: 'meeting-1', title: 'Conversation at 2:00 PM', lines: [0, 1] });
    expect(text).toContain('The user: only if it shows real people using it.');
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
