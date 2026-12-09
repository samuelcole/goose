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
