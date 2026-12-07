import { describe, expect, it } from 'vitest';
import { extractSkinkLearned, hasSkinkLearnedMarkup, stripSkinkLearned } from './skinkLearned';

describe('extractSkinkLearned', () => {
  it('returns the trimmed text inside a complete block', () => {
    expect(extractSkinkLearned('<skink-learned> planning a trip </skink-learned>')).toBe(
      'planning a trip'
    );
  });

  it('returns null when there is no block', () => {
    expect(extractSkinkLearned('just a normal reply')).toBeNull();
  });

  it('returns null for an unclosed block (still streaming)', () => {
    expect(extractSkinkLearned('<skink-learned> still going')).toBeNull();
  });

  it('returns null for an empty block', () => {
    expect(extractSkinkLearned('<skink-learned></skink-learned>')).toBeNull();
  });

  it('reads text that follows the block separately', () => {
    const text = '<skink-learned>likes tea</skink-learned>\n\nNice choice!';
    expect(extractSkinkLearned(text)).toBe('likes tea');
  });
});

describe('hasSkinkLearnedMarkup', () => {
  it('is true for a complete or partial open tag', () => {
    expect(hasSkinkLearnedMarkup('<skink-learned>x</skink-learned>')).toBe(true);
    expect(hasSkinkLearnedMarkup('<skink-lea')).toBe(true);
  });

  it('is false for ordinary text', () => {
    expect(hasSkinkLearnedMarkup('hello there')).toBe(false);
  });
});

describe('stripSkinkLearned', () => {
  it('removes a complete block at the very start, leaving the rest', () => {
    expect(stripSkinkLearned('<skink-learned>guess</skink-learned>\n\nGot it!')).toBe(
      '\n\nGot it!'
    );
  });

  it('removes a complete block after leading whitespace', () => {
    expect(stripSkinkLearned('  \n<skink-learned>guess</skink-learned>\n\nGot it!')).toBe(
      '  \n\n\nGot it!'
    );
  });

  it('removes an open tag with no close yet, at the start (streaming, not yet closed)', () => {
    expect(stripSkinkLearned('<skink-learned>still going')).toBe('');
  });

  it('removes a partial open tag at the start, char by char as it streams in', () => {
    expect(stripSkinkLearned('<skink-lea')).toBe('');
    expect(stripSkinkLearned('<')).toBe('');
  });

  it('leaves a dangling partial open tag alone when it is not at the very start: a normal message mentioning the tag is unchanged', () => {
    expect(stripSkinkLearned('Nice <skink-lea')).toBe('Nice <skink-lea');
    expect(stripSkinkLearned('Nice <')).toBe('Nice <');
  });

  it('leaves a complete <skink-learned> tag written mid-message, or in a code block, visible', () => {
    const midMessage = 'By the way, the hidden turn opens with <skink-learned>...</skink-learned>.';
    expect(stripSkinkLearned(midMessage)).toBe(midMessage);

    const codeBlock = '```\n<skink-learned>example</skink-learned>\n```';
    expect(stripSkinkLearned(codeBlock)).toBe(codeBlock);
  });

  it('leaves ordinary text untouched', () => {
    expect(stripSkinkLearned('hello there')).toBe('hello there');
  });

  it('removes the block even mid-stream when a partial close tag follows an open one, at the start', () => {
    expect(stripSkinkLearned('<skink-learned>guess</skink-lea')).toBe('');
  });
});
