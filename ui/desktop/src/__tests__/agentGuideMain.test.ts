import { describe, expect, it, vi } from 'vitest';
import {
  fetchAgentGuide,
  fetchGuidePage,
  fetchLlmsTxt,
  MAX_GUIDE_BYTES,
  MAX_SITE_TEXT_BYTES,
} from '../agentGuideMain';

function response(body: string, init: { status?: number; type?: string } = {}) {
  return new Response(body, {
    status: init.status ?? 200,
    headers: { 'content-type': init.type ?? 'application/json' },
  });
}

describe('fetchAgentGuide', () => {
  it("asks only the site's own well-known address, without cookies or following redirects", async () => {
    const fetchImpl = vi.fn(async () => response('{"version":1}'));
    expect(await fetchAgentGuide('https://shop.example', fetchImpl)).toBe('{"version":1}');
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://shop.example/.well-known/agent-guide.json',
      expect.objectContaining({ credentials: 'omit', redirect: 'error' })
    );
  });

  it('gives up on anything that is not a small JSON answer from an http(s) site', async () => {
    const ok = vi.fn(async () => response('{}'));
    expect(await fetchAgentGuide('file://', ok)).toBeNull();
    expect(await fetchAgentGuide('https://shop.example/some/page', ok)).toBeNull();
    expect(ok).not.toHaveBeenCalled();

    expect(
      await fetchAgentGuide('https://a.example', async () => response('', { status: 404 }))
    ).toBeNull();
    expect(
      await fetchAgentGuide('https://a.example', async () =>
        response('<html>', { type: 'text/html' })
      )
    ).toBeNull();
    expect(
      await fetchAgentGuide('https://a.example', async () =>
        response('x'.repeat(MAX_GUIDE_BYTES + 1))
      )
    ).toBeNull();
    const huge = vi.fn(
      async () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              controller.enqueue(new Uint8Array(16 * 1024).fill(32));
            },
          }),
          { headers: { 'content-type': 'application/json' } }
        )
    );
    expect(await fetchAgentGuide('https://a.example', huge)).toBeNull();
    expect(
      await fetchAgentGuide('https://a.example', async () => {
        throw new Error('offline');
      })
    ).toBeNull();
  });
});

describe('fetchLlmsTxt', () => {
  it("asks only the site's own /llms.txt, without cookies or following redirects", async () => {
    const fetchImpl = vi.fn(async () => response('# Shop\n> Books', { type: 'text/plain' }));
    expect(await fetchLlmsTxt('https://shop.example', fetchImpl)).toBe('# Shop\n> Books');
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://shop.example/llms.txt',
      expect.objectContaining({ credentials: 'omit', redirect: 'error' })
    );
    expect(
      await fetchLlmsTxt('https://a.example', async () =>
        response('# A', { type: 'text/markdown; charset=utf-8' })
      )
    ).toBe('# A');
  });

  it('refuses an HTML page, which is what a site without one serves for every path', async () => {
    expect(
      await fetchLlmsTxt('https://a.example', async () =>
        response('<!doctype html><title>Shop</title>', { type: 'text/html' })
      )
    ).toBeNull();
    expect(
      await fetchLlmsTxt('https://a.example', async () => response('', { status: 404 }))
    ).toBeNull();
    const long = `# Docs\n${'- [Page](/p.md): about it\n'.repeat(8000)}`;
    expect(long.length).toBeGreaterThan(MAX_GUIDE_BYTES);
    expect(
      await fetchLlmsTxt('https://a.example', async () => response(long, { type: 'text/plain' }))
    ).toBe(long);
    expect(
      await fetchLlmsTxt('https://a.example', async () =>
        response('x'.repeat(MAX_SITE_TEXT_BYTES + 1), { type: 'text/plain' })
      )
    ).toBeNull();
    expect(await fetchLlmsTxt('https://shop.example/page', vi.fn())).toBeNull();
  });
});

describe('refetching', () => {
  it("asks again with the site's ETag, and keeps its copy when the site says it hasn't changed", async () => {
    const fetchImpl = vi.fn(async (_url: string, init: Parameters<typeof fetch>[1]) => {
      const sent = (init?.headers as Record<string, string> | undefined)?.['if-none-match'];
      if (sent === '"v1"') return new Response(null, { status: 304 });
      return new Response('# Docs\n> Version one.', {
        headers: { 'content-type': 'text/markdown', etag: '"v1"' },
      });
    });
    expect(await fetchLlmsTxt('https://etag.example', fetchImpl)).toBe('# Docs\n> Version one.');
    expect(await fetchLlmsTxt('https://etag.example', fetchImpl)).toBe('# Docs\n> Version one.');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls[1][1]?.headers).toMatchObject({ 'if-none-match': '"v1"' });
  });
});

describe('fetchGuidePage', () => {
  it("loads a text page on the site's own origin, without cookies or redirects, and nothing elsewhere", async () => {
    const fetchImpl = vi.fn(async () => response('# Selling', { type: 'text/markdown' }));
    expect(
      await fetchGuidePage(
        'https://shop.example',
        'https://shop.example/docs/selling.md',
        fetchImpl
      )
    ).toBe('# Selling');
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://shop.example/docs/selling.md',
      expect.objectContaining({ credentials: 'omit', redirect: 'error' })
    );
    expect(
      await fetchGuidePage('https://shop.example', 'https://other.example/x.md', fetchImpl)
    ).toBeNull();
    expect(
      await fetchGuidePage('https://shop.example', 'javascript:alert(1)', fetchImpl)
    ).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(
      await fetchGuidePage('https://shop.example', 'https://shop.example/a', async () =>
        response('<html>', { type: 'text/html' })
      )
    ).toBeNull();
  });
});
