// The script that runs one call of the agent's own site tool, and what it
// reports, kept free of Electron so they can be tested on their own
// (siteToolsMain.ts runs them).

// A result is handed back whole up to this, and refused past it, never cut
// (acp/siteToolResults.ts splits a long one into parts for the agent).
export const MAX_TOOL_RESULT_CHARS = 1024 * 1024;

/** A request made while a tool ran, as recorded and shown to the user. */
export interface SiteRequestRecord {
  method: string;
  url: string;
  status?: number;
  failed?: string;
}

/**
 * The tool's code is the body of an async function of `input`. The value
 * comes back as JSON text, so only data crosses back, never a live object.
 */
export function toolScript(code: string, input: unknown): string {
  return `(async () => {
  const input = ${JSON.stringify(input ?? {})};
  try {
    const value = await (async (input) => {
${code}
    })(input);
    return { ok: true, value: JSON.stringify(value === undefined ? null : value) };
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error) };
  }
})()`;
}

/**
 * The script for a tool saved as reading only, run in its reader
 * (siteToolReader.ts). The code gets `page` and `site` to read with, and the
 * names a tool in the page would use instead say what to use here.
 */
export function readerScript(code: string, input: unknown): string {
  return `(async () => {
  const input = ${JSON.stringify(input ?? {})};
  const reader = window.skinkReader;
  // Main's refusal, without Electron's word for how it crossed.
  const call = (op, arg) =>
    reader.call(op, arg).catch((error) => {
      throw new Error(String((error && error.message) || error).replace(/^Error invoking remote method '[^']*': (Error: )?/, ''));
    });
  const page = Object.freeze({
    info: () => call('page'),
    snapshot: async (selector) => {
      const answer = await call('snapshot', { selector: selector == null ? null : String(selector) });
      return typeof answer?.html === 'string'
        ? new DOMParser().parseFromString(answer.html, 'text/html')
        : null;
    },
    selection: () => call('selection'),
  });
  const site = Object.freeze({
    fetch: async (url, init = {}) => {
      const headers = init.headers instanceof Headers ? Object.fromEntries(init.headers) : init.headers;
      const answer = await call('fetch', { url: String(url), method: init.method, headers });
      return {
        ok: answer.ok,
        status: answer.status,
        url: answer.url,
        headers: answer.headers,
        text: async () => answer.body,
        json: async () => JSON.parse(answer.body),
      };
    },
  });
  const elsewhere = (name, instead) => {
    const refuse = () => {
      throw new Error(\`A tool saved as reading only runs apart from the page, so it has no \${name}: \${instead}\`);
    };
    return new Proxy(function () {}, { get: refuse, apply: refuse, construct: refuse });
  };
  const forPage = 'use await page.snapshot(selector) to read the page as the user sees it, or page.info() for its address and title.';
  const forSite = 'use await site.fetch(url) to GET from the site.';
  try {
    const value = await (async (input, page, site, document, window, location, fetch, XMLHttpRequest) => {
${code}
    })(
      input,
      page,
      site,
      elsewhere('document', forPage),
      elsewhere('window', forPage),
      elsewhere('location', forPage),
      elsewhere('fetch', forSite),
      elsewhere('XMLHttpRequest', forSite)
    );
    return { ok: true, value: JSON.stringify(value === undefined ? null : value) };
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error) };
  }
})()`;
}
