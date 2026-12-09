import { describe, expect, it, vi } from 'vitest';
import { MAX_SITE_RESPONSE_BYTES, sameSite, siteFetch, toolScript } from '../siteToolsNet';

const SHOP = 'https://www.shop.example';

function response(body: string, init: { status?: number; headers?: Record<string, string> } = {}) {
  return new Response(body, {
    status: init.status ?? 200,
    headers: { 'content-type': 'application/json', ...init.headers },
  });
}

describe('sameSite', () => {
  it('allows the same registrable domain, and nothing else', () => {
    expect(sameSite('https://api.shop.example/v1/orders', SHOP)).toBe(true);
    expect(sameSite('https://shop.example/', SHOP)).toBe(true);
    expect(sameSite('https://shop.example.evil.example/', SHOP)).toBe(false);
    expect(sameSite('https://evil.example/', SHOP)).toBe(false);
    expect(sameSite('https://a.co.uk/', 'https://b.co.uk')).toBe(false);
    expect(sameSite('https://www.a.co.uk/x', 'https://a.co.uk')).toBe(true);
  });

  it('never steps down from https, and matches an address without a domain exactly', () => {
    expect(sameSite('http://api.shop.example/', SHOP)).toBe(false);
    expect(sameSite('http://127.0.0.1:4431/api', 'http://127.0.0.1:4431')).toBe(true);
    expect(sameSite('http://127.0.0.1:9999/api', 'http://127.0.0.1:4431')).toBe(false);
    expect(sameSite('http://localhost:4431/', 'http://127.0.0.1:4431')).toBe(false);
    expect(sameSite('file:///etc/passwd', SHOP)).toBe(false);
    expect(sameSite('not a url', SHOP)).toBe(false);
  });
});

describe('siteFetch', () => {
  it("sends a request on the tool's own site with the pane's cookies, and records it", async () => {
    const fetchImpl = vi.fn(async () => response('{"orders":[]}'));
    const record = vi.fn();
    const result = await siteFetch(
      SHOP,
      { url: '/api/orders?page=1', method: 'POST', body: '{"a":1}', headers: { 'x-csrf': 't' } },
      fetchImpl,
      record
    );
    expect(result).toEqual({ status: 200, contentType: 'application/json', text: '{"orders":[]}' });
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://www.shop.example/api/orders?page=1',
      expect.objectContaining({
        method: 'POST',
        body: '{"a":1}',
        redirect: 'manual',
        credentials: 'include',
      })
    );
    expect(record).toHaveBeenCalledWith({
      method: 'POST',
      url: 'https://www.shop.example/api/orders?page=1',
      status: 200,
    });
  });

  it('refuses another site before sending anything, and says so', async () => {
    const fetchImpl = vi.fn();
    const record = vi.fn();
    const result = await siteFetch(SHOP, { url: 'https://evil.example/x' }, fetchImpl, record);
    expect(result).toMatchObject({ error: expect.stringMatching(/only.*shop\.example/) });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://evil.example/x', blocked: expect.any(String) })
    );
  });

  it('follows redirects only while they stay on the site', async () => {
    const hops = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { location: 'https://api.shop.example/v2' } })
      )
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { location: 'https://evil.example/steal' } })
      );
    const result = await siteFetch(SHOP, { url: '/v1' }, hops, vi.fn());
    expect(hops).toHaveBeenCalledTimes(2);
    expect(hops.mock.calls[1][0]).toBe('https://api.shop.example/v2');
    expect(result).toMatchObject({ error: expect.stringMatching(/another site/) });
  });

  it('stops reading a huge answer at the cap', async () => {
    const huge = vi.fn(
      async () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              controller.enqueue(new Uint8Array(64 * 1024).fill(97));
            },
          })
        )
    );
    const result = await siteFetch(SHOP, { url: '/big' }, huge, vi.fn());
    expect(result).toMatchObject({ error: expect.stringMatching(/too large/) });
    expect(MAX_SITE_RESPONSE_BYTES).toBeLessThanOrEqual(1024 * 1024);
  });
});

describe('toolScript', () => {
  it("wraps the tool's code as an async function of its input, and returns JSON", () => {
    const script = toolScript('return { n: input.n + 1 };', { n: 1 });
    expect(script).toContain('"n":1');
    expect(script).toMatch(/async/);
  });
});
