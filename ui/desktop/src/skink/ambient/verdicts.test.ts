import { describe, expect, it } from 'vitest';
import { parseConnectionCheck, parseGroundedReflectionVerdict } from './verdicts';
import type { RecalledMemory, TranscriptLine } from './types';

const lines: TranscriptLine[] = [
  {
    index: 0,
    at: '',
    speaker: 'Dana',
    isUser: false,
    text: 'Maybe the grant Fred runs could fund it?',
  },
  {
    index: 1,
    at: '',
    speaker: 'You',
    isUser: true,
    text: "Let's sketch the first three episodes.",
  },
];
const related = [
  { content: 'Fred said the community grant only funds projects with real users.' },
  { content: 'The user said they miss the direct human impact of their earlier work.' },
] as RecalledMemory[];

const reply = (over: Record<string, unknown>) =>
  JSON.stringify({
    action: 'surface',
    memories: [0],
    about: 'the community grant Fred runs',
    now: 'the grant Fred runs could fund it',
    before: 'community grant only funds projects with real users',
    note: 'Dana suggested Fred’s grant, which only funds projects with real users.',
    ...over,
  });

describe('a grounded reflection', () => {
  it('surfaces when both quotes are found where they claim to be', () => {
    expect(parseGroundedReflectionVerdict(reply({}), lines, related)).toMatchObject({
      action: 'surface',
      memories: [0],
      about: 'the community grant Fred runs',
    });
  });

  it('ignores case, curly quotes and spacing when matching a quote', () => {
    const v = parseGroundedReflectionVerdict(
      reply({ now: 'The  Grant Fred runs’' }),
      lines,
      related
    );
    expect(v.action).toBe('surface');
  });

  it('is silent when the quote from the call was never said', () => {
    expect(
      parseGroundedReflectionVerdict(reply({ now: 'Fred will fund it' }), lines, related)
    ).toEqual({
      action: 'none',
    });
  });

  it('is silent when the earlier quote is not in a memory it cites', () => {
    // The quote is real, but from memory 1, which this verdict doesn't cite.
    const v = parseGroundedReflectionVerdict(
      reply({ before: 'miss the direct human impact' }),
      lines,
      related
    );
    expect(v).toEqual({ action: 'none' });
  });

  it.each([
    ['no shared subject', { about: '' }],
    ['no quote from the call', { now: undefined }],
    ['no earlier quote', { before: '   ' }],
    ['a quote too short to mean anything', { now: 'the', before: 'the' }],
  ])('is silent with %s', (_, over) => {
    expect(parseGroundedReflectionVerdict(reply(over), lines, related)).toEqual({ action: 'none' });
  });

  it('is silent when a cited memory does not exist', () => {
    expect(parseGroundedReflectionVerdict(reply({ memories: [99, -1] }), lines, related)).toEqual({
      action: 'none',
    });
  });

  it('accepts the earlier quote from any memory it cites', () => {
    const v = parseGroundedReflectionVerdict(
      reply({ memories: [1, 0], before: 'miss the direct human impact' }),
      lines,
      related
    );
    expect(v.action).toBe('surface');
  });

  it('needs at least 12 characters in each quote', () => {
    const short = parseGroundedReflectionVerdict(reply({ now: 'grant fred ' }), lines, related);
    const enough = parseGroundedReflectionVerdict(reply({ now: 'grant fred r' }), lines, related);
    expect(short).toEqual({ action: 'none' });
    expect(enough.action).toBe('surface');
  });

  it('matches a quote the model copied in the escaped form it was shown', () => {
    const tagged = [{ ...lines[0], text: 'Ship it as <beta> to Fred first.' }];
    const v = parseGroundedReflectionVerdict(
      reply({ now: 'as \\u003cbeta\\u003e to Fred' }),
      tagged,
      related
    );
    expect(v.action).toBe('surface');
  });

  // A real reply that was dropped: two lines joined, each with its speaker's name.
  it('accepts a quote that joins whole lines with their speakers', () => {
    const v = parseGroundedReflectionVerdict(
      reply({
        now: "Dana: Maybe the grant Fred runs could fund it? The user: Let's sketch the first three episodes.",
      }),
      lines,
      related
    );
    expect(v.action).toBe('surface');
  });

  it('is silent when one joined piece was never said', () => {
    const v = parseGroundedReflectionVerdict(
      reply({
        now: 'Dana: Maybe the grant Fred runs could fund it? You: Fred already said yes to us.',
      }),
      lines,
      related
    );
    expect(v).toEqual({ action: 'none' });
  });

  it('stays silent when the model says none', () => {
    expect(parseGroundedReflectionVerdict('{"action":"none"}', lines, related)).toEqual({
      action: 'none',
    });
  });
});

describe('the connection check', () => {
  it('passes only an explicit yes', () => {
    expect(parseConnectionCheck('{"same":true}')).toBe(true);
    expect(parseConnectionCheck('{"same":false}')).toBe(false);
    expect(parseConnectionCheck('{"same":"true"}')).toBe(false);
    expect(parseConnectionCheck('yes')).toBe(false);
    expect(parseConnectionCheck('')).toBe(false);
  });
});
