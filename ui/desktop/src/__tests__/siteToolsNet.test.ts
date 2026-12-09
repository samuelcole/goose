import { describe, expect, it } from 'vitest';
import { toolScript } from '../siteToolsNet';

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
