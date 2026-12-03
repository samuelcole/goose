# Web panes and page tools

Skink opens real web pages beside the chat, and lets a page, and the MCP App fragments shown in chat, offer tools to the agent. All of it reaches goose as one standard MCP server that the desktop app hosts itself, so it runs on stock goose with no custom ACP methods.

## How it fits together

- **The pages server** (`ui/desktop/src/pagesMcpServer.ts`) is a streamable-HTTP MCP server in Electron's main process, on `127.0.0.1` at a random port. Each chat session gets its own random path and bearer token, bound to the window that attached it. A token only ever lists and calls its own session's tools. Main hosts the transport and forwards calls by name; it has no opinion about what the tools do.
- **The registry** (`ui/desktop/src/acp/pagesRegistry.ts`) in the renderer is the source of truth for each session's tools: the pane's own `webpane_open` and `webpane_close`, the open page's tools, and any fragment's tools. It names them, binds each to the document that registered it, and pushes the list to main, which sends `tools/list_changed`.
- **Attaching**: when a chat is shown, the desktop app adds the server to the session with `_goose/unstable/session/extensions/add` (`acp/webPane.ts`). It adds it again after an ACP reconnect, and a chat's first message waits briefly for it. Attaching again from the same window keeps the same binding. goose prefixes the tools, so the agent sees `pages__webpane_open` and `pages__tale_fyi_page__point_at`.
- **The pane** itself is a `WebContentsView` (`webPaneMain.ts`, `webPanePreload.ts`). Pages register tools with WebMCP's `document.modelContext.registerTool` (`modelContextShim.ts`) and can name their site's MCP server with `<link rel="mcp">` or `rel="mcp-server"`.

## What a site may reach

There are three separate permissions. Granting one never grants another.

1. **Expose**: may this site offer its capabilities to the agent? One answer per origin covers both the page's own tools and the site's MCP server. The agent opening a site asks "Let the agent open tale.fyi and use what it offers?" with **This session** (the default), **Always** or **No**. A site the user navigates to in the pane offers nothing until granted; a banner asks. Grants are revoked from the pane or from Settings → Site access, and revocation takes effect in running chats at once (`acp/pageGrants.ts`).
2. **Execute**: may the agent run this tool? That's goose's normal tool approval. An expose grant doesn't skip it.
3. **Disclose**: may the agent send personal context to this site? Defined, not built yet. Until it is, the app refuses page and fragment tool calls that carry recalled memory text, and marks site-server receipts that do (see [memory.md](memory.md#what-pages-can-reach)). Receipts (below) show what each site received.

A site's MCP server is added as `site_<host>` only with an expose grant, and only when it's on the page's own origin. It's removed when the pane leaves that origin, closes or loses its grant.

Tools are dropped when their document goes away: on navigation, on a change of origin, when the page is destroyed and when the grant is revoked. Each call is pinned to the document the agent was shown. A call that arrives after that document is gone fails; it never runs on whatever registered the same name since. A page's tool annotations, such as `readOnlyHint`, are its own claim: the app validates them but doesn't offer them to goose, because goose's Smart approve mode runs a tool marked read-only without asking. Tool results are untrusted page content.

MCP App fragments come from extensions the user installed, so their tools are offered without an origin grant.

## Receipts

Every time the agent sends something to a site, the app records a receipt: which site, and exactly what it received (`acp/siteReceipts.ts`). Three things count:

- **A page tool call**, recorded by the registry as it hands the call to the page, with the arguments the page gets. Fragment tools get no receipt: they belong to an installed extension, not a site.
- **A visit**: the agent opening a page, recorded once it has loaded. The site sees the visit and its URL; if it redirects to another site, that site gets a visit receipt too.
- **A call to the site's own MCP server.** goose calls that server directly, so the app learns of it from the chat's tool call stream (`acp/siteServerReceipts.ts`). It records the arguments goose reported, once the call has run. Calls the user declined, calls cancelled while awaiting approval, and replays of a loaded chat aren't recorded. goose also adds this chat's ID, the path of its working folder and a call ID to every MCP call (`agent-session-id`, `agent-working-dir`, `agent-tool-call-request-id` in `_meta`), so the receipt says so. goose reports nothing when a call goes out, and fails calls it blocks itself (an earlier "Always deny", its own checks) without asking the app, so a failed call is shown as one the site may have received. Not on the receipt: with OpenTelemetry tracing configured, goose also adds a trace ID (`traceparent`) to each call; and when the server is attached, goose lists its tools, sending the chat's ID before any call.

In the chat, each such step shows "tale.fyi received: …". Below it, a collapsed **What stayed with you** section shows what the agent had to work with: the request that started the turn, how much of the conversation came before, the memories it recalled for that turn and where each came from, and which sites it had called earlier, since what they returned was available to it. Tool steps don't count as conversation. It makes no claim about which of these led to the call; the agent's reasoning isn't visible to the app.

Settings → What sites received lists everything each site has received. It's kept on this computer, up to 500 entries per site, until the user clears that site.

Receipts cover what the agent sends, and the chat says so ("The agent sent tale.fyi only what is listed above"). They don't cover what a site learns some other way: what any request carries, such as cookies and headers, or the user browsing it in the pane. Two identical calls in one chat (same tool, same arguments) show the same receipt.

## Accepted risk

goose stores the pages server's bearer token in the session's extension record. It's only valid on `127.0.0.1` and changes every time the app starts, so a stored value is useless after a restart.
