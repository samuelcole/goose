import { describe, expect, it, vi } from 'vitest';
import { createMeetingController, type MeetingControllerDeps } from './meetingController';
import type { Intervention, RecalledMemory } from './types';

const esc = (s: string) => s.replace(/([[\]():.,'!\\-])/g, '\\$1');
const now = new Date(2026, 11, 11, 14, 0, 0);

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
    now: () => now,
    newId: () => 'meeting-1',
    ...overrides,
  };
  return { controller: createMeetingController(deps), deps, notes, callTool };
}

describe('createMeetingController', () => {
  it('connects to the journal, surfaces a sourced note live, then a reflection, and keeps the meeting', async () => {
    const { controller, deps, notes, callTool } = setup();

    await controller.start('Call with Dana');
    expect(controller.state()).toEqual({
      listening: true,
      title: 'Call with Dana',
      since: now.toISOString(),
    });
    expect(deps.openJournal).toHaveBeenCalledTimes(1);

    await controller.poll();
    expect(callTool).toHaveBeenCalledWith('get_transcript', { day: '2026-12-11' });
    expect(notes.map((n) => [n.intervention.kind, n.title])).toEqual([
      ['recollection', 'Call with Dana'],
    ]);
    expect(notes[0].intervention.sources[0].memory).toBe(fredSaid);

    await controller.stop();
    expect(controller.state().listening).toBe(false);
    expect(notes.map((n) => n.intervention.kind)).toEqual(['recollection', 'reflection']);

    expect(deps.retainConversation).toHaveBeenCalledTimes(1);
    const [at, reference, text] = vi.mocked(deps.retainConversation).mock.calls[0];
    expect(at).toBe(new Date(2026, 11, 11, 14, 0, 5).toISOString());
    expect(reference).toEqual({ id: 'meeting-1', title: 'Call with Dana', lines: [0, 1] });
    expect(text).toContain('The user: only if it shows real people using it.');
  });

  it('keeps nothing and says nothing when nothing was said', async () => {
    const { controller, deps, notes } = setup({ openJournal: vi.fn(async () => journal([[]])) });
    await controller.start('Quiet');
    await controller.poll();
    await controller.stop();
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
    await expect(controller.start('Call')).rejects.toThrow('journal not running');
    expect(controller.state().listening).toBe(false);
  });

  it('treats an empty model reply as silence', async () => {
    const { controller, notes } = setup({ complete: vi.fn(async () => '') });
    await controller.start('Call');
    await controller.poll();
    await controller.stop();
    expect(notes).toEqual([]);
  });

  it('reuses the journal connection across meetings', async () => {
    const { controller, deps } = setup();
    await controller.start('One');
    await controller.stop();
    await controller.start('Two');
    await controller.stop();
    expect(deps.openJournal).toHaveBeenCalledTimes(1);
  });
});
