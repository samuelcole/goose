import { describe, expect, it } from 'vitest';
import fred from './fixtures/conv-fred.json';
import { conversationMemories, replayEvents, transcriptLines } from './replay';
import { parseJudgeVerdict, parseReflectionVerdict } from './verdicts';

describe('transcript replay', () => {
  it('sends started, segments in order, then ended', () => {
    const events = replayEvents(fred, 3);
    expect(events.map((e) => e.type)).toEqual([
      'conversation.started',
      'conversation.segment',
      'conversation.segment',
      'conversation.segment',
      'conversation.ended',
    ]);
    const segments = events.flatMap((e) =>
      e.type === 'conversation.segment' ? [e.lines.map((l) => l.index)] : []
    );
    expect(segments).toEqual([
      [0, 1, 2],
      [3, 4, 5],
      [6, 7],
    ]);
  });
});

describe('what is kept of a conversation', () => {
  it('names the conversation and the exact lines each memory came from', () => {
    const conversation = { id: fred.id, title: fred.title, startedAt: fred.startedAt };
    const memories = conversationMemories(conversation, transcriptLines(fred), 3);

    expect(memories.map((m) => m.provenance.conversation)).toEqual([
      { id: 'conv-fred-2026-12-03', title: 'Call with Fred', lines: [0, 2] },
      { id: 'conv-fred-2026-12-03', title: 'Call with Fred', lines: [3, 5] },
      { id: 'conv-fred-2026-12-03', title: 'Call with Fred', lines: [6, 7] },
    ]);
    expect(memories[1].provenance).toMatchObject({
      source: 'conversation',
      site: null,
      at: '2026-12-03T15:00:41Z',
    });
    expect(memories[1].content).toContain('Fred: It reopens on January 15th');
    expect(memories[1].content).toContain('The user: That');
  });
});

describe('model replies', () => {
  it('reads a well-formed verdict', () => {
    expect(parseJudgeVerdict('{"action":"surface","memory":1,"note":"Fred said so."}')).toEqual({
      action: 'surface',
      memory: 1,
      note: 'Fred said so.',
    });
    expect(
      parseReflectionVerdict('Sure! {"action":"surface","memories":[0,2],"note":"A link."}')
    ).toEqual({
      action: 'surface',
      memories: [0, 2],
      note: 'A link.',
    });
  });

  it.each([
    '',
    'done',
    '{"action":"send_email","to":"x@example.com"}',
    '{"action":"surface","note":"no memory named"}',
    '{"action":"surface","memory":"1","note":"a string index"}',
    '{"action":"surface","memory":0,"note":"   "}',
    '{"action": "surface", "memory": 0, "note": "unterminated"',
  ])('treats anything else as silence: %s', (reply) => {
    expect(parseJudgeVerdict(reply)).toEqual({ action: 'none' });
    expect(parseReflectionVerdict(reply)).toEqual({ action: 'none' });
  });
});
