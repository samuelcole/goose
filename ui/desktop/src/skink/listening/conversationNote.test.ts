import { describe, expect, it } from 'vitest';
import { noteFor } from './conversationNote';
import type { HeardConversation } from './conversationKeeper';

const heard = (summary?: string): HeardConversation => ({
  conversation: { id: 'c1', title: 'Conversation at 10:00 AM', startedAt: '2026-12-15T10:00:00Z' },
  endedAt: '2026-12-15T10:20:00Z',
  summary,
  lines: [
    {
      index: 0,
      at: '2026-12-15T10:00:00Z',
      speaker: 'Others on the call',
      isUser: false,
      text: 'Can you send it?',
    },
    { index: 1, at: '2026-12-15T10:00:05Z', speaker: 'You', isUser: true, text: 'Tonight.' },
  ],
});

describe('noteFor', () => {
  it('shows the summary, with the conversation and what was said as its source', () => {
    expect(noteFor(heard('You agreed to send it tonight.'))).toEqual({
      id: 'c1',
      at: '2026-12-15T10:20:00Z',
      heading: 'Conversation at 10:00 AM',
      note: 'You agreed to send it tonight.',
      sources: [
        {
          title: 'Conversation at 10:00 AM',
          at: '2026-12-15T10:00:00Z',
          conversationId: 'c1',
          content: 'Others on the call: Can you send it?\nYou: Tonight.',
        },
      ],
    });
  });

  it('opens with the first words said when there is no summary', () => {
    expect(noteFor(heard()).note).toBe('“Can you send it?” …');
  });
});
