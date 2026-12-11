import type { McpServer, McpServerHttp, SessionInfo } from '@agentclientprotocol/sdk/unstable';
import type { Session } from '../types/session';

/** This run's pages MCP server for a chat session, as goose connects to it. */
export async function pagesMcpServer(sessionId: string): Promise<McpServerHttp & { type: 'http' }> {
  const { url, token } = await window.electron.pages.attach(sessionId);
  return {
    type: 'http',
    name: 'pages',
    url,
    headers: [{ name: 'Authorization', value: `Bearer ${token}` }],
  };
}

// goose saves a chat's pages server, whose port and token change every run.
// Sent with `session/load`, this run's server replaces the saved one before
// goose starts the chat's extensions, so the last run's address is never
// tried. Subagent chats get none, as the chat view attaches none to them.
// Never failing: a chat must load even when the pane can't be offered, and
// goose then reports the saved server as failed, which is true.
export async function pagesServersForLoad(info: SessionInfo): Promise<McpServer[]> {
  const sessionType = (info._meta as { sessionType?: Session['session_type'] } | null | undefined)
    ?.sessionType;
  if (sessionType === 'sub_agent') return [];
  try {
    return [await pagesMcpServer(info.sessionId)];
  } catch (error) {
    console.error("Failed to offer this run's pages server when loading the chat:", error);
    return [];
  }
}
