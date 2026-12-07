import { describe, expect, it } from 'vitest';
import { addressToUrl } from './address';

describe('addressToUrl', () => {
  it.each([
    ['https://www.amtrak.com/', 'https://www.amtrak.com/'],
    ['http://example.com/a?b=c', 'http://example.com/a?b=c'],
    ['amtrak.com', 'https://amtrak.com/'],
    ['  amtrak.com/tickets  ', 'https://amtrak.com/tickets'],
    ['HTTPS://Example.com', 'https://example.com/'],
    ['localhost:3000', 'https://localhost:3000/'],
    ['http://localhost:3000/x', 'http://localhost:3000/x'],
  ])('takes %j as %s', (input, url) => {
    expect(addressToUrl(input)).toBe(url);
  });

  it.each([
    '',
    '   ',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'mailto:a@example.com',
    'about:blank',
    'data:text/html,hi',
    'ftp://example.com',
    'trains to boston',
    'amtrak',
  ])('takes %j as no web address', (input) => {
    expect(addressToUrl(input)).toBeNull();
  });
});
