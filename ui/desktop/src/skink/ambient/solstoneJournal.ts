// The app's own connection to the user's Solstone journal (SKK-166). goose
// connects to the journal's MCP server and signs in through the browser the
// first time; the app calls the journal's read tools directly, with no model
// in between. The journal is attached only to this hidden session, so the
// user's ordinary chats never gain its tools.

import { methods } from '@agentclientprotocol/sdk/unstable';
import type { GooseExtension } from '@aaif/goose-acp-client';
import { getAcpClient } from '../../acp/acpConnection';
import type { SolstoneCall, ToolResult } from './solstone';

export const SOLSTONE_URL = 'http://127.0.0.1:7659/mcp';

export const SOLSTONE_EXTENSION = {
  type: 'mcp',
  server: { type: 'http', name: 'solstone', url: SOLSTONE_URL, headers: [] },
  envKeys: [],
  scopes: [],
  // The first connection waits for the user to pair in the browser.
  timeout: 300,
} as unknown as GooseExtension;

const READ_TOOLS = new Set(['get_transcript']);

/** Why the journal couldn't be opened, for the app to explain in the user's language. */
export class JournalError extends Error {
  constructor(
    readonly reason: 'pairing' | 'unreachable' | 'other',
    message: string
  ) {
    super(message);
  }
}

function journalError(detail: string): JournalError {
  if (/auth required|oauth|timed out/i.test(detail)) {
    return new JournalError(
      'pairing',
      "Pairing with Solstone didn't finish. Try again, and enter the pairing code within 5 minutes."
    );
  }
  if (/connection refused|error sending request|connect error/i.test(detail)) {
    return new JournalError(
      'unreachable',
      "Couldn't reach your Solstone journal. Is Solstone running?"
    );
  }
  return new JournalError('other', `Couldn't connect to your Solstone journal: ${detail}`);
}

interface ExtensionResult {
  name: string;
  success: boolean;
  error?: string | null;
}

export async function openSolstoneJournal(cwd: string): Promise<SolstoneCall> {
  const client = await getAcpClient();
  const session = await client.connection.agent.request(methods.agent.session.new, {
    cwd,
    mcpServers: [],
    _meta: { hidden: true, enabledExtensions: [SOLSTONE_EXTENSION] },
  });
  const results = ((session._meta ?? {}) as { extensionResults?: ExtensionResult[] })
    .extensionResults;
  const solstone = results?.find((r) => r.name === 'solstone');
  if (!solstone?.success) throw journalError(solstone?.error ?? 'not loaded');
  const sessionId = String(session.sessionId);
  // goose lets the app call an extension's tools only in auto mode.
  await client.connection.agent.request(methods.agent.session.setMode, {
    sessionId,
    modeId: 'auto',
  });

  return async (name, args): Promise<ToolResult> => {
    if (!READ_TOOLS.has(name)) throw new Error(`${name} is not read from the journal`);
    const response = await client.goose.toolsCall_unstable({
      sessionId,
      extensionName: 'solstone',
      name: `solstone__${name}`,
      arguments: args,
    });
    return {
      content: (response.content ?? []) as ToolResult['content'],
      isError: response.isError ?? false,
    };
  };
}
