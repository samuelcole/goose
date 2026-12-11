import { describe, expect, it } from 'vitest';
import { feedbackMailto, SKINK_FEEDBACK_EMAIL } from './feedback';

describe('feedbackMailto', () => {
  it("writes to Skink's maintainer, not goose's issue tracker", () => {
    const url = new URL(feedbackMailto('Skink bug', 'It broke'));
    expect(url.protocol).toBe('mailto:');
    expect(url.pathname).toBe(SKINK_FEEDBACK_EMAIL);
    expect(SKINK_FEEDBACK_EMAIL).toMatch(/@mozilla\.org$/);
  });

  it('encodes spaces as %20, which mail apps show as spaces', () => {
    const url = feedbackMailto('Skink bug: 1 & 2', 'Line one\nVersion: 1.2');
    expect(url).toContain('subject=Skink%20bug%3A%201%20%26%202');
    expect(url).toContain('body=Line%20one%0AVersion%3A%201.2');
    expect(url).not.toContain('+');
  });
});
