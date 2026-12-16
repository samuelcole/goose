# Gecko/Firefox capabilities for an AI-agent desktop app on macOS (as of 2026-12-15)

Scope: what desktop Firefox/Gecko exposes today to a third-party AI-agent desktop app. "Firefox MCP" (agent controls Firefox) is kept distinct from "WebMCP" (a site exposes tools via `navigator.modelContext`). Facts are cited; items without a primary-source citation are flagged in the Uncertain/Inferred list at the end.

## 1. Desktop embedding of Gecko

**GeckoView is Android-only, confirmed.** Mozilla's own docs describe GeckoView as the library that lets Android apps embed Gecko, and its contributor docs are filed entirely under `mobile/android/geckoview` in the tree (`firefox-source-docs.mozilla.org/mobile/android/geckoview/contributor/geckoview-architecture.html`; `m.wiki.mozilla.org/Mobile/GeckoView`). There is no desktop GeckoView target in the current source tree.

An open bug, [Bugzilla 1945252](https://bugzilla.mozilla.org/show_bug.cgi?id=1945252) (opened ~mid-2026, still open), tracks aligning GeckoView's Android rendering/event-loop architecture with iOS/macOS-style requirements, but it is internal architecture work, not a published desktop-embedding API, and nothing has shipped from it.

**Past Gecko-embedding efforts, all dead or stalled:**
- **EmbedLite** — a lightweight Gecko embedding API (`wiki.mozilla.org/Embedding/IPCLiteAPI`) from the XULRunner/B2G era, with a Qt wrapper (`qtmozembed`). The wiki page's tooling and build instructions are stale; there is no evidence of current maintenance.
- **Positron** (`github.com/mozilla/positron`) — an experimental Electron-compatible runtime built on Gecko. The repo was **archived by Mozilla on 2018-07-03** and is explicitly discontinued ("Positron Discontinued" blog post referenced from a fork's README); confirmed via the GitHub repo and `awesome.ecosyste.ms/projects/github.com%2Fmozilla%2Fpositron`.
- A live Mozilla Connect idea thread, ["Ability to embed Gecko as an alternative to Chromium embedding"](https://connect.mozilla.org/t5/ideas/ability-to-embed-gecko-as-an-alternative-to-chromium-embedding/idi-p/186), is still open/"In review" as a community request — i.e., still just an ask, not a feature. Commenters there state CEF and WebKit-based engines (WPE) are "the go to" for this today, and reference Positron as Mozilla's earlier, abandoned attempt.
- **Servo** is a separate engine (not Gecko) and out of scope by the user's own framing; **Ultralight** is its own WebKit-derived engine, not Gecko (background knowledge, not independently re-verified this session — see Uncertain list).
- **Tauri/wry** has no Gecko backend: `wry`'s supported webviews are WebKitGTK (Linux), WebView2/Chromium (Windows), and system WKWebView (macOS) — confirmed from the `tauri-apps/wry` README and Tauri's webview-versions docs. No Gecko option exists.

**Practical substitute found: a driven, real Firefox window, not an embedded one.**
- `--kiosk` is a real, currently documented Firefox flag (`firefox-source-docs.mozilla.org` command-line docs; `support.mozilla.org/kb/firefox-enterprise-kiosk-mode`) that opens a full-screen window with no browser chrome, context menu, or URL bar, launched like `firefox --kiosk 'https://example.com'`. On macOS, Mozilla's own support article notes the macOS system menu bar cannot be hidden (an Apple-side limitation) — so kiosk mode on macOS is not a fully chromeless embed.
- **SSB (Site Specific Browser)** support was removed from Firefox itself years ago; the only current option is the third-party add-on **FireSSB** (addons.mozilla.org, marked experimental, last updated Nov 2025) — not an official Mozilla feature.
- The practical path for an agent app is therefore: launch a real Firefox process (kiosk-mode window for a clean UI, or a normal window) and drive it over **WebDriver BiDi** via `--remote-debugging-port` (see §2). This gives programmatic control without any in-process embedding, at the cost of running a separate OS process/window rather than a library you link into your app.
- **Fork-based embedding cost note:** building and shipping your own Gecko-embedding layer (reviving EmbedLite-style work, or a new wrapper) would mean carrying a long-lived fork of Gecko's embedding surface, re-syncing it against every Firefox release, and owning macOS packaging/codesigning/updates yourself — there is no supported embedding API to build against, so this is a from-scratch, high-maintenance undertaking, not a thin wrapper.

## 2. Remote control: WebDriver BiDi

**Module/command inventory** (MDN, `developer.mozilla.org/en-US/docs/Web/WebDriver/Reference/BiDi/Modules`, cross-checked against the W3C WebDriver BiDi working drafts dated through 2026):
- `browsingContext`: `activate`, `captureScreenshot`, `close`, `create`, `getTree`, `handleUserPrompt`, `locateNodes`, `navigate`, `print`, `reload`, `setViewport`, `startScreencast`, `stopScreencast`, `traverseHistory`; events include `contextCreated/Destroyed`, `domContentLoaded`, `load`, `navigationStarted/Committed/Failed`, `userPromptOpened/Closed`, `downloadWillBegin/End`, `historyUpdated`, `fragmentNavigated`.
- `script`: `addPreloadScript`, `callFunction`, `disown`, `evaluate`, `getRealms`, `removePreloadScript`; events `realmCreated/Destroyed`, plus `script.message` (see below).
- `network`: commands `setCacheBehavior`, `setExtraHeaders`; events `beforeRequestSent`, `fetchError`, `responseStarted/Completed`. (MDN's module list did not show a dedicated `network.addIntercept` command among the documented commands; interception support should be re-checked against the live MDN `network` module page or spec before relying on it — flagged below.)
- `input`: `performActions`, `releaseActions`, `setFiles`; event `fileDialogOpened`.
- `session`: `end`, `new`, `status`, `subscribe`, `unsubscribe`.
- `browser`: `close`, `createUserContext`, `getClientWindows`, `getUserContexts`, `removeUserContext`, `setDownloadBehavior`.
- `storage`, `emulation` (`setGeolocationOverride`), `webExtension`, `log` (`entryAdded`), plus stub entries for `bluetooth`, `permissions`, `userAgentClientHints`.

**Sandbox realms, confirmed:** a BiDi client can pass a sandbox name to `script.addPreloadScript`/`script.evaluate`/`script.callFunction` to execute in a separate realm that shares the page's DOM but has its own globals, isolated from page-script tampering (MDN `script` module page).

**Page→client callback, confirmed:** `script.addPreloadScript` and `script.callFunction` accept a `ChannelValue` argument; when the injected page-side function invokes that channel, Firefox emits a `script.message` event (after the client subscribes to it via `session.subscribe`) carrying the channel name and serialized data. This is the mechanism for a preload script to call back into the BiDi client (MDN `script` module page; exact wire-format field names should be verified against the live spec before coding against them).

**Enabling BiDi, confirmed:** the Remote Agent starts only when Firefox is launched with `--remote-debugging-port`, and it accepts only loopback connections (`firefox-source-docs.mozilla.org/remote/Security.html`). The older `remote.active-protocols` preference, once used to pick between protocols, **was removed in Firefox 141** — WebDriver BiDi is now the only protocol the Remote Agent speaks (`firefox-source-docs.mozilla.org/remote/Prefs.html`). Broader system/UI access (beyond page content) requires the separate `--remote-allow-system-access` flag, which the docs warn should be used sparingly.

**CDP removal, confirmed:** Mozilla's own blog (fxdx.dev) and MDN's Firefox 141 release notes confirm the experimental CDP implementation was removed in Firefox Nightly 141, with the `remote.active-protocols` pref removed alongside it; CDP was already disabled by default starting at Firefox 129 (Mozilla dev-platform mailing list thread). Firefox ESR 140 and earlier still carried CDP. Selenium dropped Firefox CDP support in 4.29.0; Puppeteer and Cypress moved to BiDi for Firefox.

**Marionette status:** still present and actively used — it's what `geckodriver` uses internally to implement the classic WebDriver (HTTP) spec, and `--connect-existing` modes of tools like firefox-devtools-mcp use it alongside BiDi (`firefox-source-docs.mozilla.org/remote` docs; firefox-devtools-mcp README). No Bugzilla meta-bug or Mozilla statement was found announcing Marionette's deprecation in favor of BiDi — the two currently coexist. Note: enabling Marionette sets `navigator.webdriver = true`, which can trigger site bot-detection (firefox-devtools-mcp README warning).

## 3. `mozilla/firefox-devtools-mcp` (the actual repo; `mozilla/firefox-mcp` is not the canonical name)

Searches consistently resolved the project to **`github.com/mozilla/firefox-devtools-mcp`**, published to npm as both `@mozilla/firefox-devtools-mcp` and `@mozilla/firefox-mcp`; third-party listings use `firefox-mcp` as an alias name, but the GitHub repo itself is `firefox-devtools-mcp` (confirmed via `firefox-source-docs.mozilla.org/ai-agent-tools/firefox-devtools-mcp.html` and the repo's own README fetched from GitHub).

- **What it is:** an MCP server for agentic browsing and agent-assisted web development (console/network/debugger/profiler inspection), for use with Claude Code, Claude Desktop, Cursor, Cline, etc.
- **Protocol:** controls Firefox via **WebDriver BiDi through Selenium WebDriver**; CDP is never mentioned. A `--connect-existing` mode additionally uses classic WebDriver via **Marionette**, requiring Firefox to be started with both `--marionette` and `--remote-debugging-port`.
- **Tools:** examples named in the docs include `list_pages`, `select_page`, `navigate_page`, `take_snapshot`, `click_by_uid`, `fill_by_uid`, `list_network_requests`, `get_network_request`, `list_downloads`, `set_download_behavior`, `screenshot_page`, `list_console_messages`, `evaluate_script`; tools are grouped into presets (`slim`, `basic`, `developer`, `mozilla`, `all`), full list in `docs/tools.md` of the repo.
- **Run it:** `npx @mozilla/firefox-devtools-mcp@latest` (or `@mozilla/firefox-mcp@latest`), or via the provided Dockerfile; it needs a local Firefox install and cannot run on cloud hosting.
- **Requirements:** Node.js ≥ 20.19.0, **Firefox 153 or later**. Firefox Nightly is *not* required on desktop (Nightly is only mentioned for an Android device mode). Some modules (`prefs`, `privileged`) need `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1`; a `launch`/`bidi` module pair is Mozilla-internal-only and excluded from the public npm package.
- **License:** dual MIT/Apache-2.0. Repo stats at check time: roughly 679 stars / 83 forks (third-party aggregators showed different, lower counts — treat star counts as approximate/point-in-time).
- **Other Firefox MCP servers found:** none beyond this one and generic references to "browser-use"/Playwright-style automation (which can drive Firefox via Playwright's own BiDi support, not a Mozilla project). No separate, distinct Mozilla "firefox-mcp" project exists from "firefox-devtools-mcp" — they are the same project under two package names.

## 4. WebExtensions

- **Sidebar:** `sidebar_action` is a stable manifest key/API (MDN, `developer.mozilla.org/.../WebExtensions/Sidebars`) letting an extension register a panel with arbitrary HTML — so yes, an extension can host an arbitrary chat UI in the sidebar. Separately, Firefox is mid-rollout of a new sidebar UI gated by the `sidebar.revamp` pref, which was reported turned on by default for Nightly users starting around Nightly 148 (Mozilla Connect thread); this governs the browser's own sidebar chrome/UX, not the `sidebar_action` API surface itself, which is unaffected.
- **Native messaging on macOS, confirmed location:** MDN specifies the manifest lives at `/Library/Application Support/Mozilla/NativeMessagingHosts/<name>.json` (global) with a per-user equivalent under `~/Library/Application Support/Mozilla/NativeMessagingHosts/` (Mozilla wiki). **Message size limits (1 MB host→extension, 4 GB extension→host) were not found in a primary Mozilla/MDN source in this session** — these numbers are commonly cited for Chrome's native messaging and are plausible for Firefox's (which mirrors Chrome's protocol), but should be verified against the current MDN native-messaging page before being treated as confirmed for Firefox specifically. Flagged in Uncertain list.
- **`scripting.executeScript` world `MAIN` vs `ISOLATED`:** supported. Bugzilla 1736575 tracked adding `MAIN`-world support; a related fix landed in Firefox 128/129 (Bugzilla 1900410, marked fixed for firefox128/firefox129). MDN documents `scripting.ExecutionWorld` exposing `ISOLATED` and `MAIN`.
- **`userScripts` API (MV3):** documented on MDN as a separate, newer API from the legacy MV2 version; scripts registered via `userScripts.register()`/`update()` can run in an isolated `USER_SCRIPT` world or the `MAIN` world, and `userScripts.configureWorld()` can set a CSP for the `USER_SCRIPT` world.
- **Injecting before page scripts to polyfill `navigator.modelContext`:** achievable via a content script with `"run_at": "document_start"` and `world: "MAIN"` (or the `userScripts` API with `MAIN` world) — this is a direct, confirmed consequence of the `MAIN`-world support above, not independently found stated this way in a doc, so treat the specific "polyfill navigator.modelContext" framing as inference from confirmed primitives.
- **MDN explicitly warns the MAIN world is shared, unisolated script space** — a page can detect/interfere with code injected there (MDN `ExecutionWorld` page).
- **`tabs`/`webNavigation` APIs:** standard, longstanding WebExtension APIs; not specifically re-verified this session beyond general knowledge (see Uncertain list), but their existence and stability are not in doubt.
- **Can an extension synthesize trusted input?** No — confirmed as a design limitation. Script-dispatched DOM events always have `isTrusted = false` per spec (MDN `Event.isTrusted`), and Mozilla Bugzilla discussion (e.g., a comment on simulated Ctrl-click behavior) confirms WebExtensions have no API to emit trusted input events; the old XUL-era "trustedKeyEvent" capability has no WebExtension equivalent. (One Stack Overflow source cited is explicitly self-flagged outdated/pre-Firefox-57, used here only as corroboration, not primary evidence.)
- **Firefox built-in AI:** `browser.trial.ml` is a real, documented trial API (`firefox-source-docs.mozilla.org/toolkit/components/ml/extensions.html`) exposing Firefox's local AI/ML platform (`createEngine`, `runEngine`) to extensions since Firefox 134, gated by an optional `trialML` manifest permission; on by default in Nightly, requires about:config flags on Beta/Release. Separately, Firefox's **sidebar can host a user-chosen AI chatbot** (Gemini, Mistral "Vibe", etc., per Mozilla support docs), with Mozilla stating Firefox itself has no access to those conversations. No evidence was found of a distinct "Smart Window"/"AI window" feature as of 2026; this appears not to exist as a named Mozilla feature (absence-of-evidence, not strong confirmation).

## 5. WebMCP (`navigator.modelContext` / `document.modelContext`) standards status

- **Spec home:** `github.com/webmachinelearning/webmcp`, incubated in the **W3C Web Machine Learning Community Group** (published draft at `webmachinelearning.github.io/webmcp`); explicitly **not** on the W3C Standards Track — a Community Group Report only.
- **API is moving from `navigator.modelContext` to `document.modelContext`.** Mozilla's wpt-sync Bugzilla bug [2053854](https://bugzilla.mozilla.org/show_bug.cgi?id=2053854) ("WebMCP: Remove navigator.modelContext") targets Firefox 154 for the wpt test sync, consistent with the W3C TAG design-review thread ([#1231](https://tag-github-bot.w3.org/gh/w3ctag/design-reviews/1231)) recommending the `document`-scoped form. Note: these Bugzilla "wpt-sync" bugs track Firefox running/syncing upstream web-platform-tests for the spec, **not** Firefox shipping the feature — important to not conflate test-sync activity with implementation status.
- **Mozilla's standards-position:** `mozilla/standards-positions` **issue #1412** ("WebMCP"), currently labeled **`position: neutral`**, venue W3C CG. Comment history (dates per GitHub): Ben Vandersloot proposed neutral (citing prompt-injection/adversarial risk and the "MCP" naming) on 2026-06-01; a back-and-forth with spec authors (Dominic Farolino) through August 2026 over imperative-vs-declarative API shape; issue closed 2026-08-05, **reopened 2026-11-23** after spec convergence (webmachinelearning/webmcp#375); as of 2026-12-04 Vandersloot suggested moving toward **positive** given planned generic tool-calling changes, though the repo's visible label still reads neutral at last check — i.e., Mozilla's position is actively in flux, trending more favorable, not settled.
- **Chrome/Blink status:** an "Intent to Experiment" was approved on the blink-dev mailing list (~2026-05-15) for Chrome milestones **M149–M156** as an origin trial, targeting **ship at M157**; flag is under the generic "Experimental Web Platform features" entry, Finch feature name `WebMCP`; a dedicated WebMCP DevTools Protocol domain is also planned/in progress for tool listing/invocation/logging. Treat these milestone numbers as planning-stage and subject to change.
- **WebKit:** a corresponding WebKit standards-position issue (#670) is referenced from the Mozilla issue but was not independently fetched this session — flagged in Uncertain list.

## 6. Nightly download URL and geckodriver necessity

- The classic scripted-download alias pattern is `https://download.mozilla.org/?product=firefox-nightly-latest-ssl&os=osx&lang=en-US`; direct confirmation of this exact product string in 2026 was not found (only an older, adjacent `firefox-nightly-pkg-latest-ssl&os=osx` confirmation from a Bugzilla thread, and the analogous Aurora pattern). Treat the exact nightly alias as **likely correct by convention but not freshly confirmed** — verify with a live `curl -I` against download.mozilla.org before relying on it in a script. An always-reliable fallback is Mozilla's FTP nightly index (`ftp.mozilla.org/pub/firefox/nightly/...`), which uses explicit dated/versioned filenames.
- **geckodriver is not needed for direct BiDi, confirmed by composition of facts above:** the Remote Agent (BiDi) is started directly by Firefox itself via `--remote-debugging-port`, independent of geckodriver (`firefox-source-docs.mozilla.org/remote/Security.html`); geckodriver instead wraps **Marionette** to implement the classic HTTP WebDriver spec (`firefox-source-docs.mozilla.org/remote` docs). A BiDi client (e.g., Selenium's BiDi support, or a raw WebSocket client) can talk straight to Firefox's Remote Agent without geckodriver in the loop.

## 7. Building Firefox

- **Artifact builds, confirmed from `firefox-source-docs.mozilla.org/contributing/build/artifact_builds.html`:** supported — JS/HTML/CSS changes including **browser chrome**, string/FTL files, Android Java/resources, mochitests/xpcshell/Marionette tests. **Not supported** — any C/C++/Rust source changes anywhere in the tree, Telemetry histograms, non-Firefox-Desktop/Android products, most build-system config changes. **Not yet supported** — WebIDL changes (even JS-implemented ones), non-mochitest/xpcshell/Marionette test suites. Enable via mozconfig: `ac_add_options --enable-artifact-builds` plus `mk_add_options MOZ_OBJDIR=./objdir-frontend`; debug artifacts need `--enable-debug`, and are explicitly supported on macOS (alongside Linux/Windows) per the doc. **This confirms the user's premise: artifact builds allow front-end/chrome JS/HTML/CSS changes only, never C++.**
- **Disk/time:** official docs state a general minimum of ~30 GB free disk space and 4 GB RAM (8 GB+ recommended) for building Firefox on macOS (`firefox-source-docs.mozilla.org/setup/macos_build.html`); no artifact-build-specific (smaller) figure was found — treat 30 GB as the baseline, with artifact builds likely needing less disk than a full compile since C++ isn't built locally (inference, not independently confirmed with a number).
- **GitHub mirror `mozilla-firefox/firefox`:** confirmed to exist and be the current canonical GitHub mirror; a Tor Project infrastructure issue reported a *full* clone's `.git` reaching ~12 GB after adding it as a remote. A Mozilla contributor doc recommends `git clone --depth 1` for a much faster/smaller shallow clone, though no exact shallow-clone size figure was found this session.
- **Prerequisites/bootstrap:** `./mach bootstrap` is the standard entry point (referenced throughout the official build docs); Xcode/macOS SDK requirements are described on the macOS build doc page but were not re-extracted verbatim this session — treat as needing direct confirmation from `firefox-source-docs.mozilla.org/setup/macos_build.html` before relying on specifics (e.g., exact Xcode version pinned).

---

## Verified vs. inferred — quick index

**Solidly verified from primary sources (Mozilla docs, Bugzilla, MDN, W3C, GitHub repos):**
- GeckoView is Android-only; no shipped desktop embedding API exists.
- Positron is archived/discontinued (2018).
- CDP removed in Firefox 141 (Nightly), disabled by default since 129; `remote.active-protocols` pref removed in 141.
- BiDi module/command list (per MDN), sandbox realms, and the preload-script → `script.message` channel mechanism.
- `--remote-debugging-port` starts the Remote Agent directly; no geckodriver required for BiDi.
- `firefox-devtools-mcp` (aka `@mozilla/firefox-mcp`) uses BiDi (+ optional Marionette), requires Firefox ≥153, MIT/Apache-2.0.
- `scripting.executeScript`/`userScripts` support `MAIN` world (landed Firefox 128/129).
- Extensions cannot synthesize trusted (`isTrusted=true`) input events.
- `browser.trial.ml` extension AI API exists since Firefox 134; sidebar supports a user-chosen AI chatbot.
- WebMCP is a W3C CG (non-standards-track) spec; Mozilla's standards-positions issue #1412 is labeled neutral but trending positive as of Dec 2026; Chrome has an approved origin trial for M149–156.
- Artifact builds: front-end/chrome JS/HTML/CSS only, never C/C++/Rust; macOS supported.
- `mozilla-firefox/firefox` is the live GitHub mirror; full clone is large (~12 GB reported), shallow clone recommended.
- `--kiosk` is a real, current, documented flag; macOS can't hide the system menu bar in kiosk mode (Apple limitation).

**Inferred / not independently confirmed this session — verify before relying on them:**
- Native messaging message-size limits (1 MB host→extension, 4 GB extension→host) for **Firefox specifically** — commonly cited for Chrome, not found in a Firefox-primary source this session.
- Exact `network.addIntercept` command support/shape in Firefox's BiDi implementation — MDN's module summary didn't surface it explicitly; check the live `network` module page and Firefox's BiDi support matrix directly.
- The literal `firefox-nightly-latest-ssl` product alias on download.mozilla.org for macOS — pattern is conventional but not freshly confirmed in 2026; verify with a live request.
- Exact artifact-build disk-size footprint (vs. the general ~30 GB full-build figure) and exact shallow-clone size for `mozilla-firefox/firefox`.
- Xcode/macOS SDK version requirements for `./mach bootstrap` — not re-extracted verbatim.
- WebKit's standards-position on WebMCP (issue #670) — referenced but not independently fetched.
- Ultralight being WebKit-derived (not Gecko) and Servo being a separate engine — treated as background knowledge, not re-verified against a primary source this session (low risk, but flagged per the user's request to separate inference from verification).
- "No Smart Window/AI window feature exists in Firefox as of 2026" — absence of search hits, not a positive confirmation that no such feature exists.
- Framing "`document_start` + `world: MAIN` content script = polyfill for `navigator.modelContext`" is a reasonable inference from confirmed primitives, not a documented recipe found verbatim in a Mozilla source.

## Key source list (primary)
- `firefox-source-docs.mozilla.org/mobile/android/geckoview/...`, `bugzilla.mozilla.org/show_bug.cgi?id=1945252`
- `github.com/mozilla/positron`, `connect.mozilla.org/.../ability-to-embed-gecko-as-an-alternative-to-chromium-embedding`
- `github.com/tauri-apps/wry`, `v2.tauri.app/reference/webview-versions`
- `firefox-source-docs.mozilla.org/browser/CommandLineParameters.html`, `support.mozilla.org/kb/firefox-enterprise-kiosk-mode`
- `developer.mozilla.org/en-US/docs/Web/WebDriver/Reference/BiDi/Modules` (+ `script` module subpage)
- `firefox-source-docs.mozilla.org/remote/Prefs.html`, `firefox-source-docs.mozilla.org/remote/Security.html`
- `fxdx.dev/?p=482` (CDP retirement), MDN Firefox 141 release notes
- `github.com/mozilla/firefox-devtools-mcp` (README), `firefox-source-docs.mozilla.org/ai-agent-tools/firefox-devtools-mcp.html`
- `developer.mozilla.org/.../WebExtensions/Native_manifests`, `wiki.mozilla.org/WebExtensions/Native_Messaging`
- `bugzilla.mozilla.org/show_bug.cgi?id=1736575`, `=1900410` (MAIN world)
- `developer.mozilla.org/.../API/Event/isTrusted`, Bugzilla comments on simulated events
- `firefox-source-docs.mozilla.org/toolkit/components/ml/extensions.html` (`browser.trial.ml`)
- `github.com/webmachinelearning/webmcp`, `github.com/mozilla/standards-positions/issues/1412`, Chromium blink-dev "Intent to Experiment: WebMCP" thread
- `firefox-source-docs.mozilla.org/contributing/build/artifact_builds.html`, `firefox-source-docs.mozilla.org/setup/macos_build.html`
