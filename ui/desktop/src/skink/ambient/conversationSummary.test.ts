import { describe, expect, it, vi } from 'vitest';
import {
  findSummary,
  summarizeConversation,
  summaryFrom,
  summaryMemory,
  type SummaryDeps,
} from './conversationSummary';
import type { RecalledMemory, TranscriptLine } from './types';

const conversation = {
  id: 'meeting-1',
  title: 'Conversation at 2:00 PM',
  startedAt: '2026-12-11T19:00:05.000Z',
};
const lines: TranscriptLine[] = [
  {
    index: 0,
    at: '2026-12-11T19:00:05.000Z',
    speaker: 'Dana',
    isUser: false,
    text: 'should we do a livestream for the grant?',
  },
  {
    index: 1,
    at: '2026-12-11T19:00:20.000Z',
    speaker: 'Sam',
    isUser: true,
    text: 'only if it shows real people using it.',
  },
];

function deps(reply: string): SummaryDeps {
  return {
    complete: vi.fn(async () => reply),
    retainConversation: vi.fn(async () => undefined),
  };
}

describe('summarizeConversation', () => {
  const long = (n: number): TranscriptLine[] =>
    Array.from({ length: n }, (_, i) => ({
      index: i,
      at: new Date(Date.parse('2026-12-11T19:00:00Z') + i * 5000).toISOString(),
      speaker: i % 2 ? 'You' : 'Others on the call',
      isUser: i % 2 === 1,
      text: `line ${i}`,
    }));

  it('splits a long conversation into equal parts, never a few leftover lines', async () => {
    const d = deps('{"topic":"Part","points":["Something was discussed."],"nextSteps":[]}');
    await summarizeConversation(d, conversation, long(705));
    const sizes = vi
      .mocked(d.complete)
      .mock.calls.map(([, prompt]) => (prompt.match(/line \d+/g) ?? []).length);
    expect(sizes).toHaveLength(7);
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(705);
    for (const size of sizes) expect(size).toBeGreaterThanOrEqual(100);
  });

  it('keeps a conversation a little over one part in one piece', async () => {
    const d = deps('{"topic":"Part","points":["Something was discussed."],"nextSteps":[]}');
    await summarizeConversation(d, conversation, long(130));
    expect(d.complete).toHaveBeenCalledTimes(1);
  });

  it('summarizes a long conversation in parts, with a section for each and the next steps by who', async () => {
    const replies = [
      '{"topic":"Invoices","points":["The first invoice was paid.","Small costs go on the invoice."],"nextSteps":[{"who":"you","what":"Add Linear to the next invoice."}]}',
      '{"topic":"Schedule","points":["The 22nd stays."],"nextSteps":[{"who":"others","what":"Check the January plan."},{"who":"you","what":"Cancel the 29th."}]}',
    ];
    const d: SummaryDeps = {
      complete: vi.fn(async () => replies.shift() ?? ''),
      retainConversation: vi.fn(async () => undefined),
    };
    const summary = await summarizeConversation(d, conversation, long(150));
    expect(d.complete).toHaveBeenCalledTimes(2);
    const prompts = vi.mocked(d.complete).mock.calls.map(([, prompt]) => prompt);
    expect(prompts[0]).toContain('line 0');
    expect(prompts[0]).not.toContain('line 149');
    expect(prompts[1]).toContain('line 149');
    expect(prompts[1]).toContain('part 2 of 2');
    expect(summary).toBe(
      [
        '## Invoices',
        '- The first invoice was paid.',
        '- Small costs go on the invoice.',
        '## Schedule',
        '- The 22nd stays.',
        '## Next steps',
        '- You: Add Linear to the next invoice.',
        '- You: Cancel the 29th.',
        '- The others: Check the January plan.',
      ].join('\n')
    );
  });

  const points = (n: number) =>
    JSON.stringify({
      topic: 'Part',
      points: Array.from({ length: n }, (_, i) => `Point ${i + 1}.`),
      nextSteps: [],
    });
  const pointsPerSection = (summary: string | undefined) =>
    (summary ?? '')
      .split('## ')
      .slice(1)
      .map((section) => section.split('\n- ').length - 1);

  it('gives a short meeting more points a part than a long one', async () => {
    const short = deps(points(9));
    expect(pointsPerSection(await summarizeConversation(short, conversation, long(279)))).toEqual([
      5, 5, 5,
    ]);
    expect(vi.mocked(short.complete).mock.calls[0][1]).toContain('at most 5 sentences');

    const hourLong = deps(points(9));
    expect(
      pointsPerSection(await summarizeConversation(hourLong, conversation, long(705)))
    ).toEqual([4, 4, 4, 4, 4, 4, 4]);
  });

  it('covers a ten-minute chat in one part of up to nine points', async () => {
    const d = deps(points(12));
    expect(pointsPerSection(await summarizeConversation(d, conversation, long(100)))).toEqual([9]);
  });

  it('keeps at most three points a part in a two-hour meeting, and each next step once', async () => {
    const replies = [
      '{"topic":"Plans","points":["One.","Two.","Three.","Four."],"nextSteps":[{"who":"you","what":"Cancel the 29th."}]}',
      '{"topic":"Dates","points":["Five."],"nextSteps":[{"who":"you","what":"cancel the 29th"},{"who":"others","what":"Cancel the 29th."}]}',
    ];
    const d: SummaryDeps = {
      complete: vi.fn(async () => replies.shift() ?? ''),
      retainConversation: vi.fn(async () => undefined),
    };
    expect(await summarizeConversation(d, conversation, long(1400))).toBe(
      [
        '## Plans',
        '- One.',
        '- Two.',
        '- Three.',
        '## Dates',
        '- Five.',
        '## Next steps',
        '- You: Cancel the 29th.',
        '- The others: Cancel the 29th.',
      ].join('\n')
    );
  });

  it('leaves out a part the model gives nothing for, and keeps the rest', async () => {
    const replies = ['', '{"topic":"Schedule","points":["The 22nd stays."],"nextSteps":[]}'];
    const d: SummaryDeps = {
      complete: vi.fn(async () => replies.shift() ?? ''),
      retainConversation: vi.fn(async () => undefined),
    };
    expect(await summarizeConversation(d, conversation, long(150))).toBe(
      '## Schedule\n- The 22nd stays.'
    );
  });

  it('asks the summary model about what was said, and keeps the summary as its own memory', async () => {
    const d = deps('{"summary":"Dana asked about a livestream; you said only with real users."}');
    expect(await summarizeConversation(d, conversation, lines)).toBe(
      'Dana asked about a livestream; you said only with real users.'
    );
    const [task, prompt] = vi.mocked(d.complete).mock.calls[0];
    expect(task).toBe('summarize');
    expect(prompt).toContain('only if it shows real people using it.');
    expect(d.retainConversation).toHaveBeenCalledWith(
      '2026-12-11T19:00:20.000Z',
      { id: 'meeting-1', title: 'Conversation at 2:00 PM', lines: [0, 1] },
      'Summary of "Conversation at 2:00 PM": Dana asked about a livestream; you said only with real users.'
    );
  });

  it('keeps nothing when the model gives no summary, fails, or nothing was said', async () => {
    for (const d of [deps('{"action":"none"}'), deps('')]) {
      expect(await summarizeConversation(d, conversation, lines)).toBeUndefined();
      expect(d.retainConversation).not.toHaveBeenCalled();
    }
    const failing: SummaryDeps = {
      complete: vi.fn(async () => {
        throw new Error('offline');
      }),
      retainConversation: vi.fn(async () => undefined),
    };
    expect(await summarizeConversation(failing, conversation, lines)).toBeUndefined();
    expect(failing.retainConversation).not.toHaveBeenCalled();

    const quiet = deps('{"summary":"Nothing."}');
    expect(await summarizeConversation(quiet, conversation, [])).toBeUndefined();
    expect(quiet.complete).not.toHaveBeenCalled();
  });
});

describe('summaryMemory and summaryFrom', () => {
  it('reads back only a summary of that conversation', () => {
    const kept = summaryMemory('Call with "Fred"', 'Fred explained the grant rules.');
    expect(summaryFrom(kept, 'Call with "Fred"')).toBe('Fred explained the grant rules.');
    expect(summaryFrom(kept, 'Call with Fred')).toBeUndefined();
    expect(summaryFrom('In "Call with Fred": Fred: hello.', 'Call with "Fred"')).toBeUndefined();
  });
});

describe('findSummary', () => {
  const said: RecalledMemory = {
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
  const summary = (id: string, text: string): RecalledMemory => ({
    content: summaryMemory('Call with Fred', text),
    provenance: {
      source: 'conversation',
      chat_id: id,
      at: '2026-12-03T15:30:00.000Z',
      site: null,
      fragment: null,
      conversation: { id, title: 'Call with Fred', lines: [0, 9] },
    },
  });

  it('finds the summary of that conversation in memory, and no other', async () => {
    const recall = vi.fn(async () => [
      said,
      summary('another-call', 'Not this one.'),
      summary('meeting-fred', 'Fred explained the grant rules.'),
    ]);
    expect(
      await findSummary(recall, { conversationId: 'meeting-fred', title: 'Call with Fred' })
    ).toBe('Fred explained the grant rules.');
    expect(recall).toHaveBeenCalledWith('Summary of "Call with Fred"');
    expect(
      await findSummary(recall, { conversationId: 'never-summarized', title: 'Call with Fred' })
    ).toBeUndefined();
  });

  it('finds nothing for a memory from no conversation, or when recall fails', async () => {
    const recall = vi.fn(async (): Promise<RecalledMemory[]> => {
      throw new Error('memory off');
    });
    expect(await findSummary(recall, { title: 'A chat' })).toBeUndefined();
    expect(recall).not.toHaveBeenCalled();
    expect(
      await findSummary(recall, { conversationId: 'meeting-fred', title: 'Call with Fred' })
    ).toBeUndefined();
  });
});

describe('summary wording', () => {
  it('calls the user "you", whatever the model wrote', async () => {
    const d = deps(
      '{"topic":"Donation form","points":["The user shared building a donation form in 2020.","Someone asked about the user\'s plan, and the user is drafting it.","They said the speaker was late."],"nextSteps":[{"who":"unclear","what":"Send the user the spec."}]}'
    );
    const summary = await summarizeConversation(d, conversation, lines);
    expect(summary).toBe(
      [
        '## Donation form',
        '- You shared building a donation form in 2020.',
        '- Someone asked about your plan, and you are drafting it.',
        '- They said someone was late.',
        '## Next steps',
        '- Someone: Send you the spec.',
      ].join('\n')
    );
  });

  it('never shows a transcript speaker label as a name', async () => {
    const d = deps(
      '{"topic":"Security","points":["Others on the call is nervous about security.","Someone in the room wants a co-founder, and others on the call has a prototype.","You told others on the call about audits, and others on the call was glad."],"nextSteps":[{"who":"others","what":"Others on the call will share the code."},{"who":"you","what":"Read others on the call\u2019s draft and the others on the call\'s notes."}]}'
    );
    const summary = await summarizeConversation(d, conversation, lines);
    expect(summary).toBe(
      [
        '## Security',
        '- The others are nervous about security.',
        '- Someone wants a co-founder, and the others have a prototype.',
        '- You told the others about audits, and the others were glad.',
        '## Next steps',
        '- You: Read the others\u2019 draft and the others\' notes.',
        '- The others: The others will share the code.',
      ].join('\n')
    );
  });
});
