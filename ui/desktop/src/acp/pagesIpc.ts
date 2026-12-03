// The wire shape for window.electron.pages (see preload.ts and
// ../pagesMcpServer.ts). Kept separate from pagesRegistry.ts so preload.ts,
// which has no renderer globals of its own yet, can import only the type.
export interface PagesIpcTool {
  name: string;
  // The document (or fragment) that registered the tool. Main never shows it to
  // goose; it pins each call to the document the agent was shown.
  binding: string;
  description: string;
  inputSchema?: Record<string, unknown>;
  annotations?: Record<string, unknown>;
}

export interface PagesIpcResult {
  text: string;
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
}
