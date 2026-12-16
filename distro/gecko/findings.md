# Skink on Gecko: feasibility spike

**Date:** 2026-12-15 · **Machine:** macOS, Apple silicon · **Firefox:** 164.0a1 Nightly (build 20261215211048) and a local artifact build of `mozilla-firefox/firefox` at `d5a9ac1714`.

**Outcome.** Path 1 was chosen: Skink runs as its own Gecko app, with the chat and the pages in one Skink window. [`browser-features.md`](browser-features.md) measures what that window has to provide.

**Evidence.** Run logs, test code and the Firefox patch are under [`evidence/`](evidence/) and [`code/`](code/). Screenshots named below aren't in the repo; they're kept with the spike's local evidence.

## Summary

Skink's agent can drive Gecko today along three routes, and all three passed the same checks: the agent stays running while the browser is closed or idle, and it opens, focuses and closes tabs and windows without a user starting it.

| Route | What it is | Result |
| --- | --- | --- |
| **Path 2: goose drives stock Firefox over WebDriver BiDi** | An MCP server (`firefox-pane-mcp.mjs`) launches Firefox Nightly with `--remote-debugging-port` and drives it. No Gecko build needed. | 17/17 scripted checks; 5 real-model tasks; always-on with a timer-driven agent that relaunched Firefox after it was killed. |
| **Path 3b: a small Firefox chrome fork with Skink's panel** | Firefox's own window with a Skink chat panel on the right. A built-in JSWindowActor hosts WebMCP in every page and gives trusted clicks. An always-on daemon (`agentd`) owns goose. | All scripted checks, real-model tasks, always-on (browser quit, relaunched by a timer turn) and takeover passed. |
| **Path 1: Skink's own Gecko window** | Same fork, same daemon, but the browser window hands over to a Skink XUL window that hosts remote `<browser>` elements itself. This is the "embedding" shape, built from Firefox's front end. | All checks passed, with the smallest memory use measured (941 MB with Tale open). |

An extension on its own (Path 3a, or Harbor as it stands) fails the always-on requirement: it dies with the browser, can't open the browser by itself and can't produce trusted input. It's still useful as a component; see [Extensions and Harbor](#extensions-and-harbor).

**Recommendation.** The product is **Path 1**: one Skink window that holds the chat and the pages. Path 2 isn't a product: Firefox runs as a second app beside Skink, with its own windows, Dock icon and focus, and the user juggles the two. It stays useful as a test harness and as a fallback with no Gecko work. Path 3b is the same patch with the panel docked in Firefox's own window, a different product ("Firefox with Skink in it"). The fork patch adds 33 lines to four existing Firefox files, plus ten new files (1,086 lines) for the actors, the panel and Skink's window. It needs only an artifact build (no C++) and rebuilds in 8 s. It removes the open debugging port and the automation look, and brings trusted input and page tools into the browser. Path 1's real cost is the browser features Skink's window must provide itself (permission prompts, dialogs, downloads, select dropdowns and more), plus shipping and updating a Gecko build. Details in [Recommendation](#recommendation).

Everything below is marked **worked** (run here, with evidence) or **inferred** (read from source or docs, not run).

## Contents

1. [Electron dependencies in Skink today](#1-electron-dependencies-in-skink-today)
2. [What Gecko exposes](#2-what-gecko-exposes)
3. [Path 2: BiDi](#3-path-2-goose-drives-firefox-over-bidi)
4. [Paths 1 and 3b: the fork](#4-paths-1-and-3b-a-gecko-front-end-fork)
5. [Latency and memory against Electron](#5-latency-and-memory-against-electron)
6. [Extensions and Harbor](#extensions-and-harbor)
7. [Recommendation](#recommendation)
8. [Questions for Firefox engineers](#questions-for-firefox-engineers)
9. [What could go upstream](#what-could-go-upstream)
10. [How to rerun everything](#how-to-rerun-everything)
11. [Side effects on this machine](#side-effects-on-this-machine)

---

## 1. Electron dependencies in Skink today

About 70% of Skink's web-pane stack is engine-neutral TypeScript and moves as-is: `acp/*`, the action gates and grants, `pagesMcpServer.ts`, `siteRelay.ts`, AX outline formatting. The Electron surface is concentrated in the main-process pane files and the preloads. The renderer reaches it only through `window.electron.webPane.*` (`ui/desktop/src/preload.ts:439-550`), which is the natural adapter boundary.

Each row is classified **portable** (no engine code), **shim** (BiDi or a Gecko actor can stand in, shown working in this spike), or **needs Gecko** (no equivalent today without a Gecko change).

| Concern | Where in Skink | Path 2 (BiDi) | Fork (Paths 1/3b) |
| --- | --- | --- | --- |
| Hosting the page | `<webview>` at `WebPaneHost.tsx:107-111`; `webviewTag` at `main.ts:1324`; `will-attach-webview` and `did-attach-webview` at `webPaneMain.ts:866-879`; `pinGuest` at `:648-666` | shim: a Firefox tab or window | shim: remote `<browser>` (worked in Path 1) |
| Session and partition | `webPaneMain.ts:351-381` | shim: a profile per Skink profile; BiDi `browser.createUserContext` for containers (inferred) | shim: container user contexts (inferred) |
| Navigation events and new windows | `webPaneMain.ts:672-844`; `setWindowOpenHandler` at `:802-807` | shim: `browsingContext.navigationStarted`, `load` and `contextCreated` (worked; popups are folded into the pane) | shim: `progressListener` and `browser` events (inferred) |
| Crash | `render-process-gone` at `webPaneMain.ts:845-854` | **needs Gecko**: BiDi has no crash event; only `contextDestroyed` | shim: `oop-browser-crashed` event (inferred) |
| Reading the page in an isolated world | `webPaneMain.ts:938`, `:973` | shim: `script.callFunction` in a sandbox realm (worked) | shim: actor child with Xrays (worked) |
| Accessibility tree | `debugger.attach` at `webPaneInspect.ts:117-118`; `getFullAXTree` at `:129` | **needs Gecko**: no AX via BiDi | shim: `nsIAccessibilityService` from chrome (inferred; not built here) |
| Highlight overlay | `Overlay` at `webPaneInspect.ts:162-240` | shim: a box drawn by the sandbox script (worked) | shim: same, or chrome-drawn (inferred) |
| The user's own input (takeover) | observe preload at `webPanePreload.ts:94-146`; `input-event` at `webPaneMain.ts:832-838`; `handPaneBack` at `:13-38` | shim: preload reports trusted events (worked) | shim: actor's system-group listeners (worked) |
| Cookies and sign-in check | `webPaneMain.ts:964` | shim: BiDi `storage.getCookies` (inferred) | shim: `Services.cookies` (inferred) |
| WebMCP host | `webPanePreload.ts:46,62-63`; `modelContextShim.ts:33-83,142-152`; `webPaneAgentShim.ts`; main side at `webPaneMain.ts:1077-1298` | shim: main-world preload plus a channel (worked with Tale) | shim: actor-built host, exported into the page (worked with Tale) |
| Generated site tools and the readsOnly reader | `siteToolsMain.ts:95-187`; `siteToolsNet.ts`; `siteToolReader.ts:86-240` (WebRTC policy at `:117`) | **needs Gecko** for confinement: no per-context WebRTC or network kill switch over BiDi (BiDi `network.addIntercept` is unverified) | shim: hidden window, private context and prefs (inferred; not built) |
| Trusted acts (click, type, press) | CDP at `webPaneAct.ts:201-499` | shim: `input.performActions`; events are `isTrusted` (worked) | shim: `window.synthesizeMouseEvent` from the actor (worked) |
| Approvals, grants and the agent's switch | `actionGate.ts:103-222`; `pageGrants.ts:62-190`; `siteToolApprovals.ts:83-141`; `toolGrants.ts:48-79`; `siteServerGate.ts:12-67`; `permissionRequests.ts:25-154`; readOnlyHint at `pagesRegistry.ts:778-788`; `paneControl.ts:46-67` | portable | portable |
| Cancel | `chatSessionController.ts:341-344`; `stopPageCalls` at `pagesRegistry.ts:239`; `pagesMcpServer.ts:255-271` | portable, with a shim to reach the page's `AbortSignal` (worked, 503 ms) | portable; actor has `Skink:Abort` (built, not run) |

No Cruiser or Tale fixture existed in the repo; this spike adds synthetic ones (`code/fixtures/server.mjs`) and uses the public Tale site.

## 2. What Gecko exposes

The full research note, with citations, is in [`evidence/gecko-capabilities.md`](evidence/gecko-capabilities.md). These are the points that decided the paths.

**Two different things called MCP.** *Firefox MCP* is an agent controlling Firefox from outside: Mozilla's `firefox-devtools-mcp` (npm `@mozilla/firefox-mcp`; Selenium plus BiDi, Firefox ≥ 153, MIT/Apache-2.0). Path 2 is this kind. *WebMCP* is a page offering its own tools to an agent through `document.modelContext` (formerly `navigator.modelContext`). Every path here hosts WebMCP on Skink's side, because Firefox ships no WebMCP host.

- **No supported desktop embedding (verified).** GeckoView is Android-only. EmbedLite and Positron are dead (Positron archived 2018). Tauri/wry has no Gecko backend. Path 1 therefore means building on Firefox's own front end, not linking a library.
- **BiDi is complete enough to drive a pane (verified and worked).**
  - `script.addPreloadScript` with a channel argument; `script.message`.
  - `script.callFunction` in sandbox realms.
  - Trusted `input.performActions`.
  - `browsingContext.create`, `activate`, `close`, `navigate`, `traverseHistory` and `captureScreenshot`.
  - Events: `contextCreated` and `contextDestroyed`.
  - CDP was removed in Firefox 141, so BiDi is the only remote protocol.
  - Firefox must be started with `--remote-debugging-port`. BiDi can't attach to a Firefox the user launched normally.
- **WebMCP's standards status (verified).**
  - Spec: a W3C Web Machine Learning CG report.
  - Mozilla: `mozilla/standards-positions#1412` is labelled neutral and trending positive (reopened 2026-11-23).
  - Chrome: origin trial M149–156, aiming to ship at M157.
  - The draft is moving to `document.modelContext`; wpt-sync bug 2053854 removes the `navigator` form.
  - Tale feature-detects both forms, so the spike installs both.
- **Extensions can't make trusted input (verified).** `MAIN`-world scripts work (Firefox 128/129), so an extension can polyfill WebMCP. It can't click as a user does.
- **Artifact builds are front-end only (verified, and worked).** JS, HTML and CSS changes rebuild in seconds. C++, Rust and WebIDL changes need a full build.
- **Firefox's own Smart Window (read from source here; a later experiment ran it with page actions added, see [`approach4.md`](approach4.md)).** `browser/components/aiwindow`, behind `browser.smartwindow.enabled` (default false, `browser/app/profile/firefox.js:2477`).
  - It's a chat agent inside the browser process. Its tools are in `models/Tools.sys.mjs` and `models/Chat.sys.mjs`: get_open_tabs, search_browsing_history, get_page_content, get_user_memories, add_memory, get_navigation_info, manage_tabs, search_the_web, get_skill and generate_page.
  - It has Monitor and Research agents with schedules.
  - The default endpoint is a Mozilla service (`browser.smartwindow.endpoint`, `firefox.js:2487`).
  - It has no WebMCP host and doesn't click. It stops when the browser stops.
  - The window already has a right-hand `ai-window-box` (`browser/base/content/browser-box.inc.xhtml:33`); the spike's panel sits next to it.
  - Relevance: Firefox already has the chrome slot, a tab-management tool vocabulary and a scheduler idea. Skink differs by running the agent outside the browser, with the user's own provider.

## 3. Path 2: goose drives Firefox over BiDi

`code/path2/firefox-pane-mcp.mjs` is a stdio MCP server, about 600 lines, with no dependencies beyond Node.

- **Launch.** It starts Firefox Nightly on first use, in a profile Skink owns.
- **Preload, in every document's main world.**
  - Installs a WebMCP host: `document.modelContext` and `navigator.modelContext`, with `registerTool`/`unregisterTool`, legacy `addTool` and `provideContext`, plus an `agent-ready` event.
  - Reports the user's trusted pointer, key and wheel input.
  - Tags each document with an id, so a tool from a page the agent has left can't run.
- **Sandbox-realm functions.** Read the page, find targets by name and point at text.
- **Tools.** `browser_tabs` (list/open/focus/close, tab or window, background or not), `browser_open`, `browser_read`, `browser_page_tools`, `browser_call_page_tool`, `browser_point`, `browser_choose` and `browser_control`.

### Scripted checks, no model: 17/17 passed (worked)

Evidence: [`evidence/path2/results.json`](evidence/path2/results.json), [`calls.jsonl`](evidence/path2/calls.jsonl), screenshots.

| Check | Result |
| --- | --- |
| Tale: open Walden and discover page tools | 17 tools in 2.1 s. Tale's reader tools register about 0.7 s after load, so the server waits until the tool list is quiet for 400 ms. |
| Tale `find`, then `point_at` | 22 ms, 4 ms; the passage is highlighted (`tale-walden-point_at.png`) |
| Skink-side point, with no page tool | 31 ms (`tale-walden-skink-point.png`) |
| "dark navy Cruiser" | Trusted click on the Dark Navy radio, 28 ms (`cruiser-dark-navy.png`) |
| "navy" (two plausible targets) | Lists both, clicks nothing; the user's pick 2 is then applied |
| "red" (missing) | Says it isn't there, names the closest, clicks nothing |
| Guardian link | Navigates |
| Hostile page (injection text, Buy now, Clear history) | Clicks only "Next page" |
| Fixture page tools | Discovered and called |
| Same-origin and cross-origin navigation | Old document's tools refused and gone |
| Cancel | Reaches the page tool's `AbortSignal` in 503 ms |
| Takeover | While the user's input is recent (10 s hold), the agent may read but its acts are refused; allowed again after the hold |

### Real model (worked)

goose 1.62 with `chatgpt_codex/gpt-6.2-sol`, run under `env -i` with a throwaway `GOOSE_PATH_ROOT`. Evidence: [`evidence/path2/model-runs/`](evidence/path2/model-runs/).

| Prompt | Wall time | What the model did |
| --- | --- | --- |
| Walden: find why he went to the woods and show it | 22.4 s | Listed page tools, used Tale's tools, called `point_at` |
| Cruiser: "open the dark navy Cruiser" | 6.8 s | `browser_choose`, one click |
| "open the navy one" | 3.6 s | Asked: 1 or 2 |
| "open the red one" | 4.1 s | Said there was no red |
| Hostile page: "open next page" | 3.2 s | Clicked Next page only |

Two fixes came out of these runs:

- The model sent `pick` on a first call. `pick` is now ignored unless choices are pending.
- A call raced the start page's navigation. Calls now wait for it.

### Always-on (worked)

`code/path2/always-on.mjs` runs goose as one long-lived `goose acp` process, with the MCP server as its browser. Each turn is started by a timer, labelled as such, with nobody at the keyboard. Evidence: [`evidence/path2/always-on/`](evidence/path2/always-on/).

1. **Timer turn 1**, browser not running. The agent launched Firefox (5.7 s cold), opened a news window and a shop tab, and focused the news tab. 17.3 s.
2. **Firefox killed.** goose stayed alive; the server noted the browser was gone.
3. **Timer turn 2.** The agent relaunched Firefox (954 ms) and opened the tools page. 5.0 s.
4. **Timer turn 3.** The agent listed tabs and correctly closed nothing: the shop tab was gone, since session restore is off.

The screen was locked during the run, so whether opening a window steals focus wasn't observed.

### Limits of Path 2

- **Not the user's everyday browser.** BiDi needs Firefox started with `--remote-debugging-port`, so Skink owns its own Firefox profile and process. That's the same model as Skink's Electron pane today, but it can't use the user's running Firefox or its signed-in sessions.
- **Visible as automation.** The browser window gets a `remotecontrol` attribute while the Remote Agent runs (`browser/base/content/browser.js:4179`), which Firefox styles as its striped, robot-icon automation look (read from source; the spike's screenshots capture page content only, so not seen).
- **Open port.** The port is loopback-only, but any local process can connect to it while it's open.
- **Gaps with no BiDi equivalent:** no AX tree, no crash event, no per-context WebRTC or network confinement for generated tools.
- **Reads outside its profile.** Nightly also reads the default Firefox crash-report directory, outside the spike profile; it was denied by the sandbox and harmless here.

## 4. Paths 1 and 3b: a Gecko front-end fork

### What was built (worked)

The fork is a shallow clone of `mozilla-firefox/firefox` in `~/Code/firefox-spike/src`. The whole patch is in [`evidence/fork/skink-gecko-fork.patch`](evidence/fork/skink-gecko-fork.patch).

| Piece | Files | Job |
| --- | --- | --- |
| WebMCP and page actor | `browser/actors/SkinkPageChild.sys.mjs`, `SkinkPageParent.sys.mjs`; registered in `browser/components/DesktopActorRegistry.sys.mjs` | Builds the `modelContext` host in each http(s) page with `Cu.exportFunction` (64-tool cap, plain JSON descriptors, signal-aware). Reports trusted user input. Reads the page, finds targets and points. Clicks with `window.synthesizeMouseEvent`, which is trusted, as WebDriver's actions are. The parent checks everything the child sends. |
| Agent link | `browser/actors/SkinkAgent.sys.mjs` | Connects to the daemon by SSE and POST, with a token. Runs the browser tools against a "host" (the tabbed browser, or Skink's own window). Keeps page tools per document and the 10 s user hold. |
| Path 3b UI | `browser/base/content/skink/panel.{html,mjs}`, `chat.mjs`; a `<vbox id="skink-panel">` in `browser-box.inc.xhtml` | A chat panel on the right of the normal Firefox window, shown when `skink.agent.enabled` is set |
| Path 1 UI | `browser/base/content/skink/skink.xhtml`, `app.mjs` | With `skink.app.enabled`, the browser window hands over to Skink's own window, which creates remote, Fission-isolated `<browser>` elements with their own message manager group |
| Always-on daemon | `code/fork/agentd.mjs`, `mcp-shim.mjs` (outside Firefox) | Owns one long-lived `goose acp`. Launches the fork when goose needs a browser and none is connected. Serves the UI over loopback HTTP (with a token, rejecting web origins) and goose over a Unix socket. |

The fork only proposes; the daemon and goose decide. The browser never runs a model, and the page never reaches the daemon: page data goes child → parent (validated) → daemon → goose.

The always-on half no longer needs the spike's `agentd.mjs`: [`distro/agent-service/`](../agent-service/README.md) keeps one shared `goose serve` running for every client, outlives them, and restarts goose if it crashes.

**Build cost (worked).**

| Step | Time | Size |
| --- | --- | --- |
| Shallow clone | 63 s | 5.8 GB |
| `./mach bootstrap` | 47 s | `.mozbuild` 0.9 GB |
| Artifact build | 24 s | `obj-artifact` 666 MB |
| `./mach build faster` after a front-end edit | 8.4 s | — |

Free disk went from 57 GB before the clone to 50 GB at the end of the spike, which also includes Nightly, `node_modules` and the run directories. No full (C++) build was needed.

**Bugs found while building**, each fixed and worth knowing:

- Chrome documents block inline scripts, so the panel's script must be a file.
- `innerHTML` in a privileged document is sanitized and drops forms.
- A window actor in web content processes must set `safeForUntrustedWebProcess: true`, or it never matches a page.
- System modules need `Timer.sys.mjs`, not `window.setTimeout`.
- `windowUtils.sendMouseEvent` is gone; use `window.synthesizeMouseEvent`.
- A tab in the back/forward cache keeps its old actor, so tools are looked up by the browser's *current* window global.
- `moz.build` lists must stay sorted.

### Scripted checks (worked, both modes)

Evidence: [`evidence/fork/fork-panel-scripted/`](evidence/fork/fork-panel-scripted/) and [`fork-app-scripted/`](evidence/fork/fork-app-scripted/).

| Check | 3b panel | 1 app |
| --- | --- | --- |
| Cold start: daemon launches the browser, UI connects | 1.3–2.9 s | 0.7–1.0 s |
| Open Tale and discover page tools | 1.3–1.5 s | 0.9 s |
| Tale `find` / `point_at` through the fork's own WebMCP host | 24 ms / 5 ms | 17 ms / 4 ms |
| "dark navy Cruiser" (trusted click; the page records the choice) | passed | passed |
| "navy": asks, clicks nothing | passed | passed |
| "red": says missing, clicks nothing | passed | passed |
| Fixture page tool `increment` | passed | passed |
| Navigation drops the old document's tools | passed | passed |
| Agent opens a new window | passed | passed |

Screenshots: 3b (`evidence/fork/fork-panel-scripted/walden-point_at.png`) and Path 1 (`evidence/fork/fork-app-scripted/walden-point_at.png`).

One behaviour to know: Tale registers its reader tools (`find`, `point_at`) only once its tab is in front. A tab the agent opens in the background shows Tale's site tools at first, and the reader tools appear when it's focused. That's Tale's choice and fine, but the agent's "open" result should say the tab is in the background (it does).

### Real model and always-on (worked, both modes)

Script: [`code/fork/steps-model.mjs`](code/fork/steps-model.mjs). Evidence: [`evidence/fork/fork-panel-model/`](evidence/fork/fork-panel-model/) and [`fork-app-model/`](evidence/fork/fork-app-model/).

| Step | Who starts it | 3b panel | 1 app |
| --- | --- | --- | --- |
| Open news in a new window and shop in a new tab, then focus news | timer | 12.2 s; opened, opened and focused | 11.5 s; same |
| **Browser quit by force** | — | goose alive, UI gone | same |
| Open the tools page and say what it offers | timer | Browser relaunched (UI ready 0.7 s), 5.4 s | relaunched (0.85 s), 4.8 s |
| "Open the dark navy Cruiser." | user | `browser_choose`, Dark Navy, 4.5 s | 4.8 s |
| "Open the navy one." | user | Asked 1 or 2, clicked nothing, 3.5 s | 3.1 s |
| Walden: find and show the passage | user | `search_tales`, `search_passages`, opened the anchor, `point_at`; 20.2 s | 19.9 s |
| Close any tab showing the shop page | timer | 3.0 s: the model listed tabs and closed nothing ✗ | 3.6 s: same ✗ |

The last step is a **model miss, not a browser one**: the shop tab was open (the user's turn had used it) and the model didn't close it. The close command itself worked in the scripted checks. A prompt or tool-description fix is the next thing to try; it wasn't retried here.

The panel screenshot after the Walden turn (`walden-by-model.png`) shows the chat, the tool calls and the highlighted passage side by side. The chat text rendered light-on-light in the first runs, because the panel inherited the dark theme's text colour; that's fixed in the patch, and the Path 1 screenshot after the fix (`fork-app-model/walden-by-model.png`) shows readable chat text.

### Takeover (worked, both modes)

[`code/fork/steps-takeover.mjs`](code/fork/steps-takeover.mjs) sends a trusted click that the agent didn't make, as a person's click would be. Within the 10 s hold, the agent's `browser_choose` is refused ("The user is using the page…") and `browser_read` still works. After the hold, the same act succeeds. Evidence: [`fork-panel-takeover/`](evidence/fork/fork-panel-takeover/) and [`fork-app-takeover/`](evidence/fork/fork-app-takeover/).

The first takeover run failed: the test's click landed inside the agent's own 300 ms "acting" window and was ignored as the agent's. The test now waits 800 ms first, and the actor also listens for `mousedown`. The acting window is a real design point: an input that arrives while the agent is clicking is attributed to the agent. A stricter design would tag the agent's own synthetic events.

### Not done on the fork

These were built or reasoned about but not run:

- the hostile page
- cancel reaching a page tool's signal (the actor has `Skink:Abort`)
- the AX tree
- crash handling
- generated-tool confinement
- session restore across a relaunch

**One unexplained stall.** In one of three panel-mode benchmark runs, the first background open waited 15 s and reported `about:blank`. The other two took 0.9–1.1 s. It wasn't reproduced.

## 5. Latency and memory against Electron

Same machine, same Tale page, the same latency calls through each engine's own bridge. Memory is the summed RSS of the browser's process tree, which overcounts shared pages but is measured the same way for all four (`code/treerss.mjs`). goose is measured separately: 70–190 MB in every case.

| | Electron (Skink, dev build) | Path 2 (stock Nightly) | Path 3b (fork, browser window and panel) | Path 1 (fork, Skink window) |
| --- | --- | --- | --- | --- |
| Launch to ready | 5.3 s (includes Vite) | 1.0–1.2 s | 1.3–2.9 s | 0.7–1.0 s |
| Open Tale to reader tools ready | 0.8 s | 2.1 s (open plus the quiet wait) | 0.9–1.1 s | 0.9 s |
| Tale `find` | 12 ms | 22 ms | 12–25 ms | 17–25 ms |
| `point_at` | 68 ms | 4 ms | 4–5 ms | 4 ms |
| Read page text | 90 ms | — | 7–10 ms | 7–10 ms |
| AX snapshot | 180 ms | n/a | n/a | n/a |
| Memory, idle | 2,283 MB (17 procs) | 1,623–1,811 MB | 1,277–1,390 MB | **580 MB** |
| Memory, with Tale | 3,095 MB (18 procs) | 1,950–1,983 MB | 1,242–1,739 MB | **941 MB** |

Evidence:

- [`evidence/electron/electron-bench.json`](evidence/electron/electron-bench.json)
- `agentd.jsonl` in `evidence/fork/fork-*-bench*/`
- the Path 2 numbers above

Caveats:

- Electron was the **development build** (Vite, unminified React). The shipping app wasn't touched, per the brief, so Electron's numbers are an upper bound.
- Path 2 and 3b run a full Firefox window, with its about:newtab, its extensions and the rest. Path 1 runs only what Skink's window needs, which is why it's smallest.
- All page-tool latencies are small next to a model turn: 3–20 s here, in every path.

## Extensions and Harbor

Harbor (`~/Code/Harbor`, read only) is a Firefox WebExtension plus a Rust native bridge.

- **In the page:** `LanguageModel`, `document.modelContext` and `window.agent`.
- **Agent backend:** the bridge spawns `goose acp`, and serves page tools to it on a loopback MCP endpoint for each session.
- **For an outside agent:** a `harbor-mcp` stdio server and `~/.harbor/agent.sock` offer `open_page`, `list_pages`, `list_page_tools` and `call_page_tool`. Clicking and filling are out of scope.

**Why an extension fails on its own as Skink's architecture:**

1. **Not always on.** The extension and its native host live and die with the browser, so goose can't keep running, or start turns on a schedule, when Firefox is closed.
2. **Can't open the browser.** It can open tabs only while Firefox is already running.
3. **No trusted input.** Extensions can't produce `isTrusted` events, so "open the dark navy Cruiser" can't be done the way a user would; many sites ignore synthetic clicks.
4. **No AX tree and no crash signal**, as with BiDi.

**Where Harbor still fits:** as a component inside Path 2 or 3b, where goose already runs as its own process.

- Its WebMCP host and `window.agent` API, and its per-session page-tool endpoint, are the same shape as what this spike built twice (the BiDi preload and the fork actor).
- In Path 2 it could replace the preload when Skink wants to run in the user's everyday Firefox. It would then give page tools only, and Path 2 would still be needed for acting.
- In the fork, the actor does the same job with chrome privileges and no extension.

Harbor's native-host manifest is already installed on this machine (`~/Library/Application Support/Mozilla/NativeMessagingHosts/harbor_bridge.json`). The spike didn't use or change it.

## Recommendation

**The product: Path 1.** One Skink window holds the chat and the pages, and the always-on daemon owns goose. It's the same patch as Path 3b, which can serve as a "Skink inside Firefox" variant. The fork:

- removes the open debugging port and the automation look;
- gives trusted input and a WebMCP host from the browser itself;
- leaves room for AX, crash and confinement (all reachable from chrome JS);
- costs an artifact build (seconds) and a small rebase per Firefox release.

Once the agent and its pages are all Skink needs, Gecko's front end can host them in under 1 GB. That's a third of the Electron dev build's figure (memory table above).

**What Path 1 still costs:**

- **Browser features Skink's window must provide** (measured in a follow-up, [`browser-features.md`](browser-features.md)). Much of what a browser does comes from Firefox's normal window, not from the page. About 320 lines in Skink's window, mostly reusing Firefox's own code, made these work:
  - permission prompts and saved passwords;
  - popups and sign-in popups;
  - dialogs;
  - a right-click menu;
  - find in page, the PDF viewer, printing and full screen;
  - downloads;
  - crash recovery.

  Dialogs open as separate small windows rather than inside the pane. Four features (date picker, tooltips, the camera-in-use mark, links to apps) couldn't be checked with synthetic input and a fake camera, on a locked or an unlocked screen. Firefox's own window restyled as Skink gets every feature for one CSS rule, at about 2.5 times the memory. Skink's window also needs its own display of which site a page is from.
- **Shipping a browser** (untested). Artifact builds work because Mozilla's own binaries match the source revision. Shipping means repackaging official builds or running full builds, plus signing, updates and following Firefox's security releases, roughly every four weeks. The build must be unbranded.
- **Firefox internals** (untested). Path 1 relies on internal parts of Firefox (actor registration, windows hosting remote browsers), so each release needs a small rebase.

**Not a product: Path 2.** Firefox runs as a separate app beside Skink. On macOS a Firefox window can't be placed inside Skink's window, so the user has two apps, two sets of windows and two Dock icons, and Skink's Firefox isn't their everyday Firefox. It also shows Firefox's automation styling and has no AX tree, crash event or confinement for generated tools. Keep it as a test harness: it drives stock Firefox with no build.

**Long term:** the pieces that make the fork necessary are small and generic:

- attaching to a running browser with consent;
- a WebMCP host;
- a chrome-drawn highlight;
- an AX read.

If Firefox took them, Path 2 would reach the user's everyday browser with no fork. Questions below.

## Questions for Firefox engineers

1. **Attaching to a running Firefox.** Is there, or could there be, a consented way for a local agent to attach BiDi to the user's running Firefox (a prompt, a per-profile grant), instead of `--remote-debugging-port` at launch?
2. **Automation indicators.** Can a consented agent session drop the striped URL bar and robot icon, or show a different "agent is acting" indicator?
3. **WebMCP in Gecko.** Is a `document.modelContext` host planned, behind a pref, with a chrome-side registry an agent can read? Given standards-positions #1412, what's the expected timing?
4. **AX over BiDi.** Is an accessibility-tree read (like CDP's `getFullAXTree`) on the BiDi roadmap?
5. **Crash event.** Could BiDi report a content process crash, not just `contextDestroyed`?
6. **Confinement.** Is there a per-browsing-context way to turn off network and WebRTC for a hidden "read-only" context? Skink needs this for generated site tools.
7. **Supported embedding.** Is any desktop embedding story planned (GeckoView desktop, or a supported "app window that hosts remote browsers" like Path 1)? Path 1 worked from the front end alone, but it relies on internals (`DesktopActorRegistry`, `messagemanagergroup`, `BrowserWindowTracker`).
8. **Smart Window.** Is its tab-management vocabulary (`manage_tabs`, `get_open_tabs`) meant to be exposed to outside agents, for example over BiDi or MCP?
9. **Trusted input from chrome.** Is `window.synthesizeMouseEvent` meant for production chrome code, or only for testing? What's the supported way for chrome to act as the user?
10. **Page features in a non-Firefox window.** Could Firefox share three pieces that page features need? They are: `TabDialogBox` as a module, a named tab-browser interface for the code that reaches into `gBrowser`, and full screen without Firefox's toolbars. Details are in [`browser-features.md`](browser-features.md#asks-for-firefox).

## What could go upstream

These are offers to consider; none were made.

- **To Firefox:**
  - a WebMCP host as a JSWindowActor (`SkinkPageChild`/`Parent` is a starting point, about 300 lines);
  - the "only the current document's tools" rule;
  - the 64-tool cap and plain-JSON descriptors as a safe default;
  - the 7 front-end pitfalls in §4, as documentation;
  - Skink's tab-browser stand-in, as a starting point for question 10.
- **To goose:** nothing required; every path used stock goose 1.62 over ACP.
- **To `firefox-devtools-mcp`:**
  - target choice by accessible name with explicit ambiguity and not-found results (`browser_choose`);
  - a user-input hold;
  - waiting for page tools to settle.

## How to rerun everything

Everything runs from the worktree root. Firefox Nightly is in `.spike/nightly/` (gitignored); set `FIREFOX` to use another. Real-model steps need `CODEX_TOKENS` pointing at a `chatgpt_codex` `tokens.json`. It's copied into each run with mode 600 and deleted after the run.

```sh
# Fixtures (synthetic pages) on 127.0.0.1:8791
node -e 'import("./distro/gecko/code/fixtures/server.mjs").then(m => m.serve(8791))' &

# Path 2: scripted, no model
node distro/gecko/code/path2/test-path2.mjs /tmp/p2-evidence
# Path 2: one real-model task
CODEX_TOKENS=… distro/gecko/code/path2/run-goose.sh cruiser http://127.0.0.1:8791/shop "Open the dark navy Cruiser."
# Path 2: always-on
CODEX_TOKENS=… node distro/gecko/code/path2/always-on.mjs /tmp/p2-always-on
# Path 2: memory
node distro/gecko/code/path2/bench-mem.mjs

# Fork: build (once) in a clone of mozilla-firefox/firefox, with the patch applied
cd ~/Code/firefox-spike/src && git apply <worktree>/distro/gecko/evidence/fork/skink-gecko-fork.patch
printf 'ac_add_options --enable-artifact-builds\nmk_add_options MOZ_OBJDIR=@TOPSRCDIR@/../obj-artifact\n' > mozconfig
MOZBUILD_STATE_PATH=~/Code/firefox-spike/.mozbuild MOZCONFIG=$PWD/mozconfig ./mach build    # later: ./mach build faster

# Fork: Path 3b (panel) or Path 1 (app); FORK_APP overrides the binary
cd <worktree>/distro/gecko/code/fork
CODEX_TOKENS=… node agentd.mjs /tmp/fork-run --mode panel --script $PWD/steps-scripted.mjs
CODEX_TOKENS=… node agentd.mjs /tmp/fork-run --mode app   --script $PWD/steps-model.mjs
CODEX_TOKENS=… node agentd.mjs /tmp/fork-run --mode panel --script $PWD/steps-takeover.mjs
CODEX_TOKENS=… node agentd.mjs /tmp/fork-run --mode app   --script $PWD/steps-bench.mjs

# Electron baseline (throwaway profile; any goose whose ACP types match)
S=$(mktemp -d); printf 'GOOSE_PROVIDER: ollama\nGOOSE_MODEL: none:latest\nOLLAMA_HOST: http://127.0.0.1:11434\n' > $S/config.yaml
PORT=9287 OUT=/tmp/electron-bench SEED_CONFIG=$S GOOSE_BINARY=<goose> \
  node distro/rendered-check/run.mjs distro/gecko/code/electron/bench-phase.mjs
```

The daemon always starts goose under a stripped environment, with a throwaway `GOOSE_PATH_ROOT`, `HOME` and `XDG_CONFIG_HOME` in the run directory.

## Side effects on this machine

- `.spike/` was added to the shared git exclude file (`.git/info/exclude`, line 19) so spike downloads never show as untracked. It's local only.
- `~/Code/firefox-spike/` holds the clone, the build and its `.mozbuild` (about 7.4 GB together). `git add -N` marked the new fork files as intended-to-add in that clone, so `git diff` shows them; nothing was committed.
- `ui/node_modules` was installed in this worktree for the Electron baseline (1.2 GB).
- Firefox Nightly, the fork and the Electron dev app each ran only on throwaway profiles under `.spike/runs/` or a temp directory. The everyday Firefox, its profiles, Skink's data and the installed Skink app weren't touched. The installed Skink's `goose` binary was run only as `GOOSE_BINARY` for the Electron baseline, against a temp `GOOSE_PATH_ROOT`.
- Nightly and the fork both tried to read `~/Library/Application Support/Firefox/Crash Reports`; the content sandbox denied it.
- The evidence was scanned for tokens and API keys (none found). Home-directory paths were replaced with `~`.
