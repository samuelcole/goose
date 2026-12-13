import { describe, expect, it } from 'vitest';
import { siteServerToolPrefix } from '../extensionKey';

describe('siteServerToolPrefix', () => {
  it("matches goose's name for a site server's tools, whose host has dots and a port", () => {
    expect(siteServerToolPrefix('127.0.0.1:8771')).toBe('site_127_0_0_1_8771__');
    expect(siteServerToolPrefix('shop.example')).toBe('site_shop_example__');
  });
});
