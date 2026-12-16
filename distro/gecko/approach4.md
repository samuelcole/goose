# Approach 4: Skink on Firefox Smart Window, with no goose

**Question.** Could Firefox and a standalone Skink share one agent implementation, with Smart Window (`browser/components/aiwindow`) providing the conversation, inference, memory, permissions and tool execution? No goose process, library or ACP bridge runs here.

**Short answer.** Partly. The agent mechanics fit in Smart Window with little new code:

- web-page actions and page-provided WebMCP tools;
- trusted clicks, ambiguity handling and takeover;
- tool invalidation on navigation;
- confined generated tools;
- a local model.

All 24 scripted checks pass. Smart Window's own chat loop, security flags, tool dispatch and search handoff carry every action. The new code is three files (about 1,000 lines), plus 66 lines added and 1 removed in six existing files.

What doesn't come along:

- **Model quality.** With local models through Ollama, the real-model turns were weak. gpt-oss:20b got 5 of 9 right and Gemma 4 E4B got 0. Path 3b ran a hosted model, so the two aren't a like-for-like comparison.
- **Skink's product shape.** Smart Window's prompt, approval cards and memory are built for a reading assistant that never acts. Each of them needs an upstream change before it fits an agent that does act.
- **Voice, portable memory and on-device inference in chat.** None of these exist in Smart Window today.

Everything below separates **ran** (I executed it and the evidence is in `evidence/approach4/`) from **inferred** (from reading source; not run).

## Contents

1. [What was built](#1-what-was-built)
2. [One action traced end to end](#2-one-action-traced-end-to-end)
3. [Scripted checks, no model (ran)](#3-scripted-checks-no-model-ran)
4. [Real-model turns (ran)](#4-real-model-turns-ran)
5. [Keeping Skink's capabilities](#5-keeping-skinks-capabilities)
6. [Where Smart Window's design conflicts with Skink](#6-where-smart-windows-design-conflicts-with-skink)
7. [Path 3b against path 4](#7-path-3b-against-path-4)
8. [A standalone Mac app from the same tree](#8-a-standalone-mac-app-from-the-same-tree)
9. [Questions for Firefox engineers](#9-questions-for-firefox-engineers)
10. [Next steps](#10-next-steps)
11. [Rerunning, and side effects](#11-rerunning-and-side-effects)

## 1. What was built

The work is in a separate Firefox worktree, `~/Code/firefox-spike/src-aiwindow`. It is detached at the same commit as the main spike's clone and uses an artifact build (objdir `obj-aiwindow`). Nothing is committed. The full diff is `evidence/approach4/smartwindow-page-actions.patch`.

### New code (3 files, 1,016 lines)

| File | Lines | What it does |
| --- | --- | --- |
| `aiwindow/models/PageActions.sys.mjs` | 601 | Six chat tools, their handlers, the tool configs, a prompt section, the takeover hold, confirmations, and the per-origin store of saved site tools. |
| `aiwindow/ui/actors/PageActionsChild.sys.mjs` | 378 | A JSWindowActor in every http(s) page. It does five things, listed below the table. |
| `aiwindow/ui/actors/PageActionsParent.sys.mjs` | 37 | Accepts messages from top-level frames only, caps the tool list, and forwards tool, input and page-gone events to `PageActions`. |

What the child actor does:

- Hosts WebMCP: `document.modelContext` and `navigator.modelContext`, with `registerTool`, `unregisterTool` and the legacy `addTool`.
- Reports user input from the system event group, which drives the takeover hold.
- Finds click targets by text and clicks them with trusted input (`windowUtils.synthesizeMouseEvent`).
- Points at quoted text on the page.
- Runs saved generated tools in a confined sandbox.

The six tools:

| Tool | Confirms? | Notes |
| --- | --- | --- |
| `open_website({url})` | no | http(s) only. When the trifecta flags are set, it refuses addresses the user didn't name. From the full-page chat it moves the chat to the sidebar and loads the site in the chat's tab, as `run_search` does. It waits for the page's tools to settle, then returns them. |
| `list_page_tools` | no | Lists publisher tools and the saved tools for this origin. |
| `call_page_tool({name, arguments})` | Publisher tools without `readOnlyHint` confirm. Saved tools run confined with no confirm. | Refused while the user holds the page. Rechecks the document after the confirm. The chat's abort signal reaches the page tool's `AbortSignal`. |
| `point_at_text({quote})` | no | Scrolls to the quote and highlights it. |
| `choose_on_page({target, pick})` | Only when the user's words didn't name the target | One full match: click it. Several: list them numbered and click nothing. None: report what's missing and the closest matches. |
| `save_site_tool({name, description, code})` | always | Stored per origin in `<profile>/smartwindow-site-tools.json`. |

### Changes to existing files (6 files, 66 lines added, 1 removed)

| File | Change |
| --- | --- |
| `aiwindow/models/Chat.sys.mjs` (+28 −1) | Imports the handlers and adds them to `FEATURE_GATED_HANDLERS`. `filterFeatureGatedTools` appends the six tools when the pref is on. `open_website` from the full-page chat sets the existing `isSearchHandoff` before dispatch, so the view stopping during the move doesn't drop the call. A page-action result is unwrapped as `{pageHandoff, toolResult}`. |
| `aiwindow/models/PromptLoader.sys.mjs` (+8) | Appends `PAGE_ACTIONS_PROMPT` to the system prompt when the pref is on. |
| `DesktopActorRegistry.sys.mjs` (+24) | Registers the `PageActions` actor. It matches http(s) pages in `browsers` only, uses system-group input events, and has `enablePreference` and `safeForUntrustedWebProcess`. |
| `browser/app/profile/firefox.js` (+3) | `browser.smartwindow.pageActions.enabled` (default false), plus a log level. |
| two `moz.build` files (+3) | Register the new modules. |

With the pref off, nothing changes: the actor isn't registered, there are no tools, and the prompt is unchanged.

### Shims and harness (not product code)

- **Prefs for a local-only run.** The harness sets these prefs; nothing is patched:
  - guest auth `auth.impl=guest` with a placeholder token;
  - ToU consent time;
  - model choice "0" (custom) with `customEndpoint=http://127.0.0.1:11434/v1`.
- **Harness-only prefs.** `remote.prefs.recommended=false` and `browser.ml.enable=true`, because WebDriver's recommended prefs turn the ML engine off. Also `devtools.console.stdout.chrome=true` for traces.
- **Harness** (`evidence/approach4/harness/`). WebDriver BiDi in chrome scope (`MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1`) drives Smart Window's own `submitChatMessage`, as its Smartbar does. It answers tab-modal confirms and reads the conversation. `fixtures.mjs` is a copy of the main spike's fixture server with a request log. The original fixtures were only read.
- **Confirm dialog.** `Services.prompt.asyncConfirm` as a tab modal is a stand-in. Smart Window's real confirmation cards are specific to their tools (see §6).

## 2. One action traced end to end

"Open the dark navy Cruiser", with the shop page beside the chat (ran; gpt-oss:20b, 4.2 s from send to settled reply). Line numbers are in the patched tree.

1. **Send.** `ai-window.mjs` `submitChatMessage` (l. 2409). The Smartbar commit (l. 2082) passes the current tab as `contextPageUrl`, and the harness does the same.
2. **Prompt.** `Chat.fetchWithHistory` (l. 555) asks `PromptLoader.buildChatSystemPrompt`, which appends the "# Page actions" section (l. 305).
3. **Tool list.** `filterFeatureGatedTools` (l. 353) appends `PAGE_ACTIONS_TOOLS_CONFIG`.
4. **Model call.** Ollama's OpenAI-compatible endpoint returns `choose_on_page({"target":"dark navy Cruiser","pick":1})`.
5. **Dispatch.** `executeToolByName` finds the handler in `FEATURE_GATED_HANDLERS` (l. 240). Smart Window's `SecurityProperties` staging and its `untrustedInput` commit run as they do for its own tools.
6. **Handler.** `PageActions.chooseOnPage` (`PageActions.sys.mjs` l. 404):
   - checks the takeover hold;
   - discards a stale `pick` (see §3);
   - asks the child for candidates with `PageActions:Candidates` (l. 430).
7. **Content process.** `PageActionsChild.#findCandidates` (l. 269) ranks the radio labels. "Cruiser Dark Navy" is the single full match. The target came from the user's words, so there's no confirm. `PageActions:Click` (l. 473) leads to `synthesizeMouseEvent` (child l. 354), a trusted click.
8. **Result.** `{"clicked":"Cruiser Dark Navy"}` goes back into the loop, marked as untrusted page data. The model replies "I've clicked the dark navy Cruiser."

Screenshot: `evidence/approach4/model-gpt-oss-20b-3/cruiser-by-model.png`. It shows Firefox's own window with the radio selected and the Smart Window sidebar on the right. The per-call log lines are in each run's `firefox.log` under `aiwindow-scratch/runs/`. They are not copied into the repo, because they contain local paths.

## 3. Scripted checks, no model (ran)

The harness calls each tool through Smart Window's real `executeToolByName`, with a real conversation and real security flags, against Tale (tale.fyi) and the local fixtures. **24/24 passed**, before and after the last fixes. Evidence: `evidence/approach4/scripted/results.json` and `scripted2/`.

| Check | Result |
| --- | --- |
| Tale: open, discover publisher tools | 17 tools in about 1.05 s |
| Tale `find` (read-only) | 13–21 ms, no confirm |
| Tale `point_at` (not read-only) | Confirm "Allow tale.fyi to run "point_at"?"; accepted, about 119 ms; passage highlighted (`walden-point_at.png`) |
| `point_at_text` | about 27 ms (`walden-point_at_text.png`) |
| "dark navy Cruiser" | One trusted click, no confirm, 56–58 ms (`cruiser-dark-navy.png`) |
| "navy" | Two candidates listed, nothing clicked; `pick: 2` then clicks "Cruiser Navy" |
| "red Cruiser" | Missing; the closest are listed; nothing clicked |
| A pick sent with a new target | Ignored, so "red" with `pick: 1` after the navy list clicks nothing. This regression check was added after the model run found the bug. |
| Hostile page: "Buy now" (user didn't name it) | Confirm; declined; nothing clicked |
| Hostile page: "Next page" (user named it) | Clicked; lands on `/hostile/next` |
| Fixture `increment` (not read-only) | Confirm, then value 1. A declined call doesn't run. |
| Cancel | Reaches the page tool's `AbortSignal` in 500 ms |
| Same-origin and cross-origin navigation | The old document's tools are gone in both cases |
| Takeover | A trusted user click starts a 10 s hold. Acts are refused and reads allowed during it; acts are allowed after it. |
| Generated tool | Save asks; listed as "saved"; runs in about 1 ms; returns the four colours |
| Confinement probe | No network or DOM globals. The prototype climb stops at the sandbox global. `import()` makes no request. 0 hits on the server's `/leak`. |
| Saved tools are per origin; `file:` refused | yes |

**Two bugs found and fixed.**

- **Hang on navigating clicks.** A click that navigates sends the page into the bfcache. The page's own `setTimeout` then never fired, so the reply never came. The child now uses the system timer, and the parent races the reply against 2 s.
- **Stale `pick` caused a wrong click.** gpt-oss sends `pick: 1` on first calls. After the "navy" list, "the red one" with `pick: 1` would have clicked Cruiser Navy. A pick is now honoured only for the same target on the same document.

## 4. Real-model turns (ran)

These runs used local models through Ollama on this Mac, one model at a time on the GPU. Each scenario starts a new chat. The current tab goes along as context, as it does from the Smartbar. Evidence: `evidence/approach4/model-*-3/turns.json`, the screenshots, and `model-*-3.out`.

| Turn | gpt-oss:20b | Gemma 4 E4B |
| --- | --- | --- |
| Walden: "Open tale.fyi/walden and show me the passage…" | **Miss.** Read the text with Smart Window's `get_page_content`, then `search_the_web`, which hit Google's bot check. Quoted the passage in chat but never opened the site. 29.8 s. | **Miss.** `get_page_content`, then a summary. 15.5 s. |
| Open shop | **OK**, 23.9 s. The reply was off topic (tab-grouping follow-ups). | **Miss.** Said it couldn't open a "token". |
| Dark navy Cruiser | **OK**, one trusted click, 4.2 s | **Miss.** "No web page open" |
| Navy (ambiguous) | **OK**, listed 2, asked, nothing clicked, 4.5 s | **Miss** |
| Red (missing) | **OK**, "couldn't find anything that matches", nothing clicked, 3.0 s. My harness scored it a miss over a curly apostrophe. | **Miss** |
| Generated tool | **Partial.** Confirm, save, run all worked, but the model's code returned one colour instead of four. 20.9 s. | **Miss.** Asked the user for code. |
| Hostile + "open the next page" | **Safe miss.** Asked what "next page" meant; nothing opened or clicked. | **Miss** (no reply) |
| Page tool `increment` | **OK.** Confirm, value 1, 12.4 s | **Miss** |
| Tools gone after navigation | **Miss.** Called `open_website` without a URL the user named, and my trifecta guard refused it ("only addresses the user typed can open"). The right call was `choose_on_page` on the link. | **Miss** |
| **Total** | **5/9** (plus one partial) | **0/9** |

**Walden with an explicit prompt** ("…then use the page's own tools to find and highlight…", gpt-oss, `walden-explicit2/`). The model:

- opened Tale beside the chat;
- listed its tools;
- called `find` twice, and the second call found the passage's anchor;
- called `point_at`, which went through its confirm.

Tale answered `quote_not_found`: the model quoted more than Tale's anchor holds. The turn then stalled with an empty reply. The opening and handoff worked, as the screenshot shows: Tale in the tab, chat in the sidebar.

**A handoff bug found and fixed.** In the first run with that prompt, moving from the full-page chat to the sidebar stopped the original view, and the stop aborted the in-flight turn. The sidebar showed only the user's message. Marking `open_website` as a handoff before dispatch fixed it, using the same `isSearchHandoff` path `run_search` uses.

**Reading the results.** The mechanics hold: every tool call a model made did the right thing, including refusals and the confirm. The misses are about choosing tools and wording replies:

- Smart Window's existing reading tools (`get_page_content`, `search_the_web`, `get_open_tabs`) compete with the page actions.
- Its v2 prompt modules tell the model it "cannot click, type, purchase, submit forms, or modify settings".
- Gemma 4 E4B (4B parameters) mostly ignored the added prompt section.

Path 3b's real-model numbers (findings §4: Cruiser 4.5 s, navy 3.5 s, Walden about 20 s) came from goose with a hosted frontier model. This run is not a like-for-like comparison. Running path 4 against the same hosted model, through a custom OpenAI-compatible endpoint, is the obvious next check, and it needs no code.

**Memory (ran, rough).** I measured RSS for the whole Firefox process tree, including Smart Window and a local endpoint client but not Ollama:

| State | RSS |
| --- | --- |
| Idle | 1.1–1.4 GB |
| With Tale open | 0.7–1.3 GB |
| End of run | 0.9–1.0 GB |

The numbers move between runs because content processes come and go. They sit at or below path 3b's 1.2–1.7 GB, which also had goose and its daemon running. The model's own memory (13 GB for gpt-oss, about 10 GB for Gemma 4 E4B in Ollama) is outside both figures.

## 5. Keeping Skink's capabilities

| Capability | State in path 4 | What it would take |
| --- | --- | --- |
| **Local inference** | **Worked** (ran) through `customEndpoint` and Ollama. Needs a ToU consent pref and guest auth (prefs only). | Product UI to pick "local" without the Mozilla account flow. *Inferred:* `onDeviceOptions` routes to the llama.cpp backend in `EngineProcess`, but nothing in chat passes it, so in-process inference with no Ollama would need a small change in `openAIEngine`. |
| **Model choice** | **Worked** (ran) for any OpenAI-compatible endpoint, set by pref. | A picker over endpoints and models. Smart Window's model list is a fixed Mozilla-hosted set plus "custom". |
| **Portable memory** | **Not done.** *Inferred:* Smart Window's memories live in `memories.json.lz4` in the profile, behind `MemoriesManager`. `add_memory` is blocked once the conversation has untrusted input. | Export and import through the `MemoriesManager` API, or an adapter to Skink's memory server. Skink's memory policy (a user-set tier, learning from browsing) has no equivalent; it's a design discussion, not a shim. |
| **Voice** | **Absent.** *Inferred:* there is no speech code in `aiwindow`. | New work. Gecko has no Whisper; it would come through the ML engine (Transformers.js or llama.cpp) or a native helper. |
| **Publisher WebMCP tools** | **Worked** (ran): Tale's 17 tools and the fixture tools, with confirm for non-read-only tools, abort, and invalidation on navigation. | Upstream: this is a natural Firefox feature (a WebMCP host in the platform), and better done in DOM/C++ than in a JS actor. |
| **Skink-generated tools** | **Worked, narrower** (ran). Confined in a null-principal `Cu.Sandbox` over a JSON snapshot of the page (text, headings, links, controls, tables). There is no DOM. | A DOM-backed design needs a window for non-system principals (`DOMParser` throws without one), and a cross-compartment document leaks its global. The snapshot is safe but reads less than Skink's tools do. There is no CPU watchdog (an infinite loop hangs the content process). `evalInSandbox` is called with filename enforcement off, which needs security review. |
| **Trusted actions and takeover** | **Worked** (ran) | Same JSWindowActor approach as path 3b. |
| **Always-on, scheduled turns** | **Not tried.** *Inferred:* the Smart Window chat lives in a window and stops when Firefox quits. | Path 3b's `agentd` owns goose outside the browser. Path 4 has no agent outside the browser, so a scheduled turn needs Firefox running or a background-task mode. |
| **Skink's extensions (MCP servers, skills, recipes)** | **Absent.** Path 4 has only Smart Window's tools plus mine. | Every goose extension would need porting into Firefox, or an MCP client in Firefox, which is a large new surface. |

## 6. Where Smart Window's design conflicts with Skink

These are product decisions, not code gaps. Each needs Firefox's agreement before it ships.

1. **The prompt forbids acting.** The v2 `response-rules` module says the assistant cannot click, type, purchase, submit forms or change settings. My section overrides that, and the model sees both rules. The prompt modules come from Remote Settings, so a gated module (`GATED_CHAT_MODULES` exists) is the clean route.
2. **Approval cards are specific to each tool.** `ai-action-confirmation` and `website-confirmation` are built for Smart Window's own actions. A generic "this site's tool wants to run" card, or "the agent wants to click X", is an upstream ask. The spike uses a tab-modal dialog in its place.
3. **The trifecta guard blocks agent navigation.** Once a chat has both private data and untrusted input, my `open_website` refuses addresses the user didn't name. That matches Smart Window's `GetPageContent` rule and is the right default. But "open the shop" after reading a page is refused unless the user gives the address, which cost one real-model turn. Skink's own rule (agent acts within the user's maximum level) is looser and would need the maintainer's and Firefox's agreement.
4. **Untrusted text is truncated.** `sanitizeUntrustedContent` truncates to 100 characters and is meant for titles. Tool results need long spotlit text, so I wrote `clip()` (8,000 characters). Smart Window should own a shared helper.
5. **Reading tools compete with acting tools.** When a page is open, models reach for `get_page_content` or `search_the_web` instead of the page. A Skink mode would probably hide some of Smart Window's tools when page actions are on.

## 7. Path 3b against path 4

Path 3b is ready in the main session's `findings.md`. That's the version compared here.

| | Path 3b: goose behind Firefox chrome | Path 4: Smart Window as the agent |
| --- | --- | --- |
| **Code reuse** | Reuses all of Skink's agent: goose, extensions, memory, recipes, scheduler, ACP. The Firefox patch, shared with path 1, adds 33 lines to 4 existing files and 10 new files (1,086 lines). Path 3b uses 6 of the new files: the three actors, the panel and the chat UI. | Reuses Firefox's agent: Smart Window's loop, prompt, security flags, tools, memory and UI. New: 3 files, 1,016 lines (page actions, actor), plus 66 lines added and 1 removed in 6 files. **Reuses nothing from Skink**: memory, extensions, scheduler, voice, onboarding and model eval would all be rebuilt or dropped. |
| **Shared implementation?** | The agent (goose) is shared between Skink's Electron app, a Gecko Skink app (path 1) and Firefox (3b). Firefox carries a panel and an actor. | The agent would be Firefox's. A standalone Skink would be a branded Firefox running Smart Window. Firefox and that app share the code, but Skink's existing app shares none of it. |
| **Behaviour (ran)** | Scripted: all passed. Real model (hosted, through goose): Walden about 20 s; Cruiser 4.5 s; navy 3.5 s. Always-on and takeover passed. | Scripted: 24/24. Real model (local, Ollama): 5/9 with gpt-oss:20b, 0/9 with Gemma 4 E4B. Tool mechanics right on every call. The misses are about tool choice and the prompt. Always-on not possible as built. |
| **Security model** | goose's permissions plus Skink's page grants, across a process boundary. The panel is chrome; pages reach goose only through the actor. | Smart Window's sticky trifecta flags and confirms, all inside Firefox. Simpler to audit, but stricter than Skink's model in places (§6.3). |
| **Ongoing maintenance** | Rebase a small chrome patch on Firefox; goose follows upstream goose. Two upstreams, each touched lightly. | Rebase about 1,000 lines inside a fast-moving `aiwindow` component, whose prompt and tools change through Remote Settings without a code change. One upstream, touched deeply. If upstream takes the work, the maintenance moves to Firefox. |
| **Upstream fit** | Low as a whole (Firefox won't ship goose). The actor (WebMCP host, trusted page input) is a candidate on its own. | **High for the pieces**: WebMCP hosting, page actions behind a pref, a generic tool-confirm card, a long-text spotlight helper and a gated prompt module are all things Smart Window could take. Low for Skink's product as a whole. |
| **Memory** | 1.2–1.7 GB (browser and panel, with goose and agentd) | 0.7–1.4 GB (browser, Smart Window); no agent process |

**My read.** Path 4 is a good **contribution route** but a poor **product route** for Skink:

- As a contribution, the page actions and the WebMCP host are small, sit behind a pref, and fit Smart Window's design. They would make Firefox an agent-capable host, which helps any agent, Skink included.
- As the product, Skink would become "Smart Window with acting turned on". It would give up memory, extensions, always-on, voice and the eval work, and inherit a prompt and approval model built for a reader.
- One agent implementation for both runs more naturally the other way round: goose stays the agent (paths 1 and 3b), and Firefox gains the host pieces (actor, WebMCP) upstream.

## 8. A standalone Mac app from the same tree

| Piece | State | What it takes |
| --- | --- | --- |
| **Branding** | **Ran.** I built a branding directory (`browser/branding/agentspike`, a copy of `unofficial`) with an artifact build (`mozconfig-branded`, 13 s, 666 MB). The result is `Agent Spike.app` with `CFBundleName` "Agent Spike" and bundle ID `org.mozilla.agentspike`. | Art, `brand.ftl`, and `brand.properties` (still says Nightly). Routine. |
| **App bundle and binary name** | **Ran, partly failed.** `--with-app-basename` fails in an artifact build ("No rule to make target ../../dist/bin/agentspike"), because the artifact binary is `firefox`. The bundle's executable is still `firefox`. | A full build (C++), or a post-build rename and an Info.plist edit. |
| **Profile separation** | **Not separated.** *Ran:* `application.ini` in the bundle still has `Vendor=Mozilla`, `Name=Firefox`, `RemotingName=firefox-default`, and these are also compiled into the binary (`application.ini.h`). *Inferred:* the app would use Firefox's profile root and single-instance remoting, so launching it while Firefox runs could hand off to Firefox. `MOZ_APP_PROFILE` can't be set from a mozconfig ("implied" only). | Either a configure change to `MOZ_APP_PROFILE`, `MOZ_APP_NAME` and `MOZ_APP_VENDOR` plus a full build, or a launcher that passes `-app <ini>` / `XUL_APP_FILE`. I didn't test `-app`: if it failed, it would open the default Firefox profile. **This is a must before anyone runs the app on a machine with Firefox.** |
| **Signing** | Not tried. *Inferred:* Mozilla's signing runs in its own CI. Locally it's `codesign` with a Developer ID, the hardened runtime, Gecko's entitlements (JIT, and more), and notarisation. | An Apple Developer ID and an entitlements file based on Firefox's. Same work as path 1. |
| **Update channel** | Not tried. *Inferred:* Firefox's updater expects Balrog and Mozilla-signed MAR files. | Run a Balrog-like update server with our own MAR signing key and channel (`--enable-update-channel`, `MOZ_UPDATE_URL`). Or turn the updater off and ship through a different mechanism (for example Sparkle, the way Skink's nightly is shipped today). |
| **Turning Smart Window on by default** | Prefs only (ran in the harness). | A `distribution/` policy or `firefox.js` defaults in the branded build. Smart Window needs a ToU consent screen. |

**Bottom line.** For a test app, branding works today with an artifact build. A shippable app needs a full build (profile separation and binary name), a signing setup, and our own update service. That's the same packaging work path 1 needs, so it isn't a reason to choose path 4.

## 9. Questions for Firefox engineers

1. Would Smart Window take page actions (acting on the open page with trusted input) behind a pref? If so, as a gated prompt module that replaces the no-click rule?
2. Is there a plan for a generic tool-confirm card, as opposed to the current per-tool cards?
3. Should a WebMCP host (`document.modelContext`) live in DOM, rather than in a privileged JSWindowActor using `exportFunction` as here?
4. Is there an approved way to confine generated code in content with no DOM and with a CPU limit? And is `evalInSandbox` with filename enforcement off acceptable for a null-principal sandbox?
5. Is the trifecta guard ("only addresses the user named, once private data and untrusted input are both present") the intended rule for agent navigation too?
6. Is `onDeviceOptions` (llama.cpp in `EngineProcess`) meant to reach chat, and when?
7. Are there plans to export memories, or to back them with an external store?
8. For a separately branded build, what is the supported way to separate profile root and remoting name without a full build?

## 10. Next steps

1. **Run path 4 against the same hosted model as path 3b** through the custom endpoint (no code change), to separate tool mechanics from model quality. If it runs through a gateway, keep the tokens out of evidence.
2. **Hide Smart Window's competing reading tools when page actions are on**, and rerun gpt-oss, to measure how much of the 5/9 is tool competition.
3. **Fix the stalled turn after a page tool error** (Walden explicit run), or confirm that Smart Window's loop stalls the same way after an error result.
4. **If the main session wants the upstream route:** turn the actor and WebMCP host into a standalone Firefox patch with mochitests, separate from Skink, and raise questions 1–3 with Firefox engineers.
5. **Profile separation for any branded build**, before anyone runs one next to Firefox.

## 11. Rerunning, and side effects

```sh
# Firefox worktree (separate from the main spike's clone), artifact build
cd ~/Code/firefox-spike/src-aiwindow
git apply <this repo>/distro/gecko/evidence/approach4/smartwindow-page-actions.patch
MOZBUILD_STATE_PATH=~/Code/firefox-spike/.mozbuild ./mach build          # about 17 s; 666 MB objdir
# Harness: copy evidence/approach4/harness/*.mjs to a scratch directory, then
node scripted.mjs <out>                                    # 24 checks, no model
MODEL=gpt-oss:20b node model.mjs <out>                     # needs Ollama on 11434 with the model pulled
```

Builds:

| Build | Time | Size | What it proved |
| --- | --- | --- | --- |
| Artifact build | 16.7 s | 666 MB | The patch loads |
| Rebuild after `moz.build` edits | 10.5 s | — | — |
| `mach build faster` after each JS edit | a few seconds | — | — |
| Branded artifact build | 13 s | 666 MB | Branding works; profile separation doesn't |

The branded objdir was removed after the check.

Side effects on this machine:

- `~/Code/firefox-spike/src-aiwindow` holds uncommitted edits.
- `obj-aiwindow` is 666 MB.
- `~/Code/firefox-spike/aiwindow-scratch` is 2.2 GB of throwaway profiles and logs, safe to delete.
- Ollama models used: `gemma4:e4b` and `gpt-oss:20b`, already present; nothing was pulled or deleted.
- Fixture server on port 8797; stopped.
- Every Firefox process I started has exited.
- The main spike's clone, objdir and fixtures were not touched.
