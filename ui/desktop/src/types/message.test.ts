import { describe, expect, it } from 'vitest';
import { getTextAndImageContent, isEmptyAfterSkinkLearnedStrip, type Message } from './message';

function assistantMessage(text: string): Message {
  return {
    id: 'm1',
    role: 'assistant',
    created: 1,
    content: [{ type: 'text', text }],
    metadata: { userVisible: true, agentVisible: true },
  };
}

describe('getTextAndImageContent strips <skink-learned> from assistant text', () => {
  it('strips a complete block and keeps the rest', () => {
    const { textContent } = getTextAndImageContent(
      assistantMessage('<skink-learned>a guess</skink-learned>\n\nNice!')
    );
    expect(textContent.trim()).toBe('Nice!');
  });

  it('never leaves this markup visible for a user message (role guard is assistant-only, but confirms no crash)', () => {
    const userMsg: Message = {
      id: 'm2',
      role: 'user',
      created: 1,
      content: [{ type: 'text', text: 'hello' }],
      metadata: { userVisible: true, agentVisible: true },
    };
    expect(getTextAndImageContent(userMsg).textContent).toBe('hello');
  });
});

describe('isEmptyAfterSkinkLearnedStrip', () => {
  it('is true when the only content was the skink-learned block', () => {
    expect(isEmptyAfterSkinkLearnedStrip(assistantMessage('<skink-learned>a guess</skink-learned>'))).toBe(
      true
    );
  });

  it('is false once a friendly line follows the block', () => {
    expect(
      isEmptyAfterSkinkLearnedStrip(
        assistantMessage('<skink-learned>a guess</skink-learned>\n\nFound it!')
      )
    ).toBe(false);
  });

  it('is false for an assistant message that never had the markup, even if empty', () => {
    expect(isEmptyAfterSkinkLearnedStrip(assistantMessage(''))).toBe(false);
  });

  it('is false for a user message', () => {
    const userMsg: Message = {
      id: 'm3',
      role: 'user',
      created: 1,
      content: [{ type: 'text', text: '' }],
      metadata: { userVisible: true, agentVisible: true },
    };
    expect(isEmptyAfterSkinkLearnedStrip(userMsg)).toBe(false);
  });
});
