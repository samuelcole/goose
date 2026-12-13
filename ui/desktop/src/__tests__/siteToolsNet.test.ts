import { afterEach, describe, expect, it, vi } from 'vitest';
import { readerScript, toolScript } from '../siteToolsNet';

describe('toolScript', () => {
  it("runs the tool's code as an async function of its input, and returns JSON text", async () => {
    const run = (script: string) =>
      (0, eval)(script) as Promise<{ ok: boolean; value?: string; error?: string }>;
    expect(await run(toolScript('return { n: input.n + 1 };', { n: 1 }))).toEqual({
      ok: true,
      value: '{"n":2}',
    });
    expect(await run(toolScript('return undefined;', {}))).toEqual({ ok: true, value: 'null' });
    expect(await run(toolScript("throw new Error('no orders page');", {}))).toEqual({
      ok: false,
      error: 'no orders page',
    });
  });
});

describe('readerScript', () => {
  type Result = { ok: boolean; value?: string; error?: string };
  const run = (script: string) => (0, eval)(script) as Promise<Result>;
  const call = vi.fn(async (op: string, arg?: unknown): Promise<unknown> => {
    if (op === 'snapshot') {
      return { html: '<main><p class="order">#1</p><input value="shoes"></main>' };
    }
    if (op === 'fetch') return { ok: true, status: 200, url: 'u', headers: {}, body: '{"n":3}' };
    return { op, arg };
  });
  (window as unknown as { skinkReader: unknown }).skinkReader = { call };
  afterEach(() => call.mockClear());

  it('reads the page through the reader: a snapshot parsed into a document of its own', async () => {
    const result = await run(
      readerScript(
        "const doc = await page.snapshot('main'); return [doc.querySelector('.order').textContent, doc.querySelector('input').value, input.n];",
        { n: 1 }
      )
    );
    expect(result).toEqual({ ok: true, value: '["#1","shoes",1]' });
    expect(call).toHaveBeenCalledWith('snapshot', { selector: 'main' });
  });

  it('gives the element a selector names, as it stood, so a field reads like a field', async () => {
    call.mockResolvedValueOnce({ html: '<input id="q" value="rice">' });
    call.mockResolvedValueOnce({ html: '<li class="order">#1</li>' });
    const result = await run(
      readerScript(
        "const q = await page.snapshot('#q'); const li = await page.snapshot('li'); return [q.value, li.textContent];",
        {}
      )
    );
    expect(result).toEqual({ ok: true, value: '["rice","#1"]' });
  });

  it('returns a page element as its HTML, rather than as an empty object', async () => {
    call.mockResolvedValueOnce({ html: '<p class="total">£4</p>' });
    const result = await run(readerScript("return { total: await page.snapshot('.total') };", {}));
    expect(result).toEqual({ ok: true, value: '{"total":"<p class=\\"total\\">£4</p>"}' });
  });

  it('GETs from the site through the reader, as the tool asked', async () => {
    const result = await run(
      readerScript(
        "const r = await site.fetch('/api/n', { headers: { Accept: 'application/json' } }); return (await r.json()).n;",
        {}
      )
    );
    expect(result).toEqual({ ok: true, value: '3' });
    expect(call).toHaveBeenCalledWith('fetch', {
      url: '/api/n',
      method: undefined,
      headers: { Accept: 'application/json' },
    });
  });

  it("hands the tool main's refusal in main's words, not Electron's", async () => {
    call.mockRejectedValueOnce(
      new Error(
        "Error invoking remote method 'site-tools:reader': Error: /leave redirected to another site."
      )
    );
    const result = await run(readerScript("await site.fetch('/leave');", {}));
    expect(result).toEqual({ ok: false, error: '/leave redirected to another site.' });
  });

  it('says what to use instead of the names a tool in the page would reach for', async () => {
    for (const code of [
      "return document.querySelector('main');",
      'return window.location.href;',
      'return location.href;',
      "return fetch('/api/n');",
      'return new XMLHttpRequest();',
    ]) {
      const result = await run(readerScript(code, {}));
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(
        /reading only runs apart from the page.*(page\.snapshot|site\.fetch)/
      );
    }
  });
});
