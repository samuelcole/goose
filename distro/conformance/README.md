# Conformance: what a host offers sites

A site written once should offer its tools to the user's agent in any host: Skink's desktop app, Harbor in a browser, or a Gecko build of either. These checks say which parts of that contract a host keeps today.

## How it works

- **The site** (`site/`): small pages, each exercising one thing a site can do, two MCP servers on the site's own origin, and an agent guide. No dependencies.
- **The scripted model** (`model.mjs`): an OpenAI-compatible chat completions server that plays the model for goose. It sees exactly the tools goose offers, calls them in the order a case says, and judges the answers. The agent is real goose; only the model's choices are scripted. So a run checks what the host gives the agent, not what a model makes of it.
- **The cases** (`cases.mjs`): written once for every host.
- **A host runner** (`hosts/<host>.mjs`): starts the host with throwaway data and the scripted model, and maps "open a page", "a page's tool" and "the site server's tool" to the names that host gives goose. It plays the user too: when the host asks whether the agent may open the site, it says yes.

Each case ends **passed**, **failed**, or **unsupported**. Unsupported means the host never offered a feature the case depends on. That's a gap in what the host offers, not a bug in it.

## The cases

| Case | Checks |
| --- | --- |
| `webmcp-call` | A page registers a tool with WebMCP's `document.modelContext.registerTool`; the agent sees it and calls it. |
| `webmcp-error` | A page tool that throws: its message reaches the agent. |
| `webmcp-remove` | A tool registered with an `AbortSignal` stops being offered once the page aborts it. |
| `navigation` | Going to another page drops the first page's tools and offers the new page's. |
| `site-server-link` | A page names its site's MCP server with `<link rel="mcp-server">`; the agent can call that server's tool. |
| `site-server-script` | A page registers its site's MCP server with `window.agent.mcp.register()` (Harbor's Web Agent API); the agent can call it. |
| `agent-guide` | The site's `/.well-known/agent-guide.json` (the WebMCP site-guide proposal, webmachinelearning/webmcp#340) reaches the agent. |
| `page-apis` | Not judged: which agent-related APIs a page can see, including any that reach outside the page's own document (`window.agent.browser`, tabs), which Skink doesn't offer by design: a site shouldn't control anything outside its document. A browser's own APIs count too; Skink's `LanguageModel`, for one, is Chromium's built-in Prompt API, not something Skink adds. |

Page tools return plain strings, the most neutral WebMCP answer. Tool annotations (`readOnlyHint`) are declared on every tool so hosts that ask before acting tools don't stop the run; whether a host honors them isn't checked here, since goose doesn't show annotations to the model.

## Running it against Skink

From the repo root, after `cd ui && pnpm install && pnpm --filter @aaif/goose-acp-client run build`:

```sh
GOOSE_BINARY=/path/to/goose node distro/conformance/hosts/skink.mjs --out report.json
```

- `GOOSE_BINARY` is required: a fresh worktree has no goose build, and a stock release works.
- `--only webmcp-call,navigation` runs some cases. `--keep` keeps the temp directory and the app's log.
- Every data directory is a temp directory: `GOOSE_PATH_ROOT`, `XDG_CONFIG_HOME` and Electron's `--user-data-dir`. Ports are picked free. It takes about two minutes and exits non-zero if any case failed.
- It starts one app from this worktree; don't run it while another app runs from the same worktree.

The harness checks itself: `node --test distro/conformance/test/harness.test.mjs` (pass the file; Node 24 doesn't take the directory).

## Skink today

Five runs on 2026-12-08 UTC against `skink` 6ac6af5b7, stock goose 1.61.1:

| Case | Skink |
| --- | --- |
| `webmcp-call` | failed in one of the two runs that check where an open landed: the first page opened in the freshly started app was reported to the agent as `about:blank` (a Skink bug, being fixed separately). Passed otherwise. |
| `webmcp-error`, `webmcp-remove`, `navigation` | passed |
| `site-server-link` | passed |
| `site-server-script` | unsupported: Skink has no `window.agent` |
| `agent-guide` | passed |

Page APIs: `document.modelContext.registerTool` and `navigator.modelContext` yes; `window.agent` (and its `mcp.register`, `run`, `chat.open`) and `window.ai` no; `LanguageModel` yes, from Chromium.

## Adding a host

Write `hosts/<host>.mjs`: start the host with the scripted model as its goose provider (`GOOSE_PROVIDER: openai`, `OPENAI_HOST: <model url>`), give the model an adapter with `find(tools, step)`, `openArgs(url)` and `opened(text, url)` (did the open tool really reach the page?), answer the host's consent prompts, and run `CASES`. Harbor's runner is next.
