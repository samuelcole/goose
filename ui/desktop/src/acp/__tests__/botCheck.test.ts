import { describe, expect, it } from 'vitest';
import { isBotCheck } from '../botCheck';

describe('isBotCheck', () => {
  it('knows the common checks by their title or address', () => {
    expect(isBotCheck('https://papers.example/x', 'Just a moment...')).toBe(true);
    expect(isBotCheck('https://openreview.net/challenge?redirect=%2Fpdf', 'OpenReview')).toBe(true);
    expect(isBotCheck('https://site.example/', 'Verifying your browser | OpenReview')).toBe(true);
    expect(isBotCheck('https://site.example/', 'Attention Required! | Cloudflare')).toBe(true);
    expect(isBotCheck('https://www.google.com/sorry/index?continue=x', 'Google')).toBe(true);
  });

  it("doesn't take a page about bot checks for one", () => {
    expect(isBotCheck('https://news.example/a', 'How CAPTCHAs work | News')).toBe(false);
    expect(isBotCheck('https://news.example/a', 'Airport security checks explained')).toBe(false);
    expect(isBotCheck('https://news.example/challenges', 'Weekly challenges')).toBe(false);
  });
});
