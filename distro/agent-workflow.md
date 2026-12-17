# Skink agentic coding workflow

Skink is a distribution of goose, built in the public fork `samuelcole/goose`. This workflow is for building Skink. It replaces the **Contribution Workflow** section of the root `AGENTS.md`: Skink work doesn't go through the upstream issue board. Everything else in `AGENTS.md` still applies.

**start → orchestrate → finalize → maintainer-approved merge.** These are procedures, not agents. They work in one terminal or with parallel workers. Finalize stops at a PR, and only the maintainer authorizes a merge. **sync-upstream** brings in upstream goose. **pre-close** is cleanup at the end of a session, and runs only when the user asks to end it.

| Skill | Outcome |
| --- | --- |
| [start](../.agents/skills/start/SKILL.md) | One ready SKK issue, a recorded claim, an isolated worktree, a scope ledger |
| [orchestrate](../.agents/skills/orchestrate/SKILL.md) | Thin units built red then green, and integrated on the feature branch |
| [finalize](../.agents/skills/finalize/SKILL.md) | A reviewed, verified change with evidence at its exact head, and a PR waiting for the maintainer |
| [merge](../.agents/skills/merge/SKILL.md) | The approved PR landed on `skink`, reconciled, and the root checkout brought up to date |
| [sync-upstream](../.agents/skills/sync-upstream/SKILL.md) | Upstream goose merged into `skink`, checked, and pushed |
| [pre-close](../.agents/skills/pre-close/SKILL.md) | Work preserved, everything left recorded where `/start` finds it, unmerged work merged or explicitly parked by the maintainer, claims released, owned resources stopped |

The rules are stated here once, and the skills point back to them. Worker roles are in [roles](../.agents/roles/README.md), and their harness bindings are in [harness-agents](harness-agents.md).

"The maintainer" means Skink's lead, Sam.

## Portable execution

Use a skill by name if your harness discovers it. Otherwise read its `SKILL.md`. No particular vendor, model, MCP server or hook is required. Without workers, run the same passes one after another and call the review a self-review. Tooling changes how the work is done, never the bar for evidence.

Linear is team **Skink / SKK** in Mozilla's internal workspace (`linear.app/mozillaorg`), reached through the MCP server `linear-server-mozilla`. Check that you're in that workspace before reading or writing anything; an empty result from another workspace says nothing about Skink's queue. Read summaries first, and read full issues only for the few you might take. Page through results before claiming you saw a whole queue. If Linear is down, prepare locally and say that no remote claim exists.

## Repositories and branches

| Remote | Repo | Use |
| --- | --- | --- |
| `fork` | `samuelcole/goose` (public) | Where Skink's branches and PRs live |
| `origin` | `aaif-goose/goose` (upstream) | Read-only: fetch from it, never push to it, never file issues or PRs on it |

- `main` mirrors upstream goose. It only ever fast-forwards, and only **sync-upstream** moves it.
- `skink` is the distribution: the integration branch every PR targets.
- Feature branches are `sam/skk-<n>-<slug>`, the name Linear suggests. Base them on `fork/skink`. Base on `origin/main` only when the issue says the change should stay upstreamable and it doesn't depend on Skink-only code. Whether anything is ever offered upstream is the maintainer's decision.
- Distribution-only files live in `distro/`, `.agents/` and `.claude/`, which upstream never touches. Changes to upstream files stay as small as they can, so syncs stay cheap.
- `gh` may pick the upstream repo by default, because `origin` points there. Pass `--repo samuelcole/goose` to every `gh pr` and `gh issue` command.

**Skink's Gecko app** lives in its own public repo, `samuelcole/skink-gecko` (a separate clone, such as `~/Code/skink-gecko`), not in this fork. A Gecko issue's change goes there by the same rules: a `sam/skk-<n>-<slug>` branch off its `main`, and a PR to `main` (`gh pr create --repo samuelcole/skink-gecko --base main`). Nobody pushes to its `main` directly. The issue's claim and ledger stay in Linear as usual, and it needs no goose worktree unless it changes this fork too. That repo's `AGENTS.md` has its build, its gates and its pitfalls.

## Ownership

The states mean exactly this:

| State | Meaning |
| --- | --- |
| **Todo** | Nobody holds it, and it's next in its project: ready to start, and offered first. Merge puts a project's next issue here. |
| **Backlog** | Nobody holds it, and it isn't next. Backlog also records blocked or deferred work, with what's still in the way. |
| **In Progress** | A live session is working on it right now. |
| **In Review** | A PR is up and waiting for the maintainer. The coordinator still owns it. |
| **Done** | The required outcome is merged to `skink`, with evidence. |

A **claim** is a Linear comment in this exact shape. Post it just before work begins, after reading the issue's status again:

```text
claim <harness>/<session-id> <ISO-8601 time> <absolute worktree> <branch>
```

`<session-id>` is the most specific live ID the harness gives one agent. In Rex that's the session plus the pane, `rex:<REX_SESSION uuid>/<REX_BLOCK uuid>`, because every pane in a Rex session shares the session ID.

The newest claim comment is the owner. If someone else owns it, stop and ask. A claim with no commit or comment for 24 hours is abandoned: post a new claim noting the takeover, and continue from the preserved branch. Under 24 hours, ask the maintainer.

An In Review issue with a live coordinator can't be resumed by another session. A Backlog issue with a ready PR can: resume that branch and PR, never rebuild them. At every pause, handoff or end, set your issue to the state that's true.

Reconcile only this session's claims, unless the maintainer asks for a cleanup of the whole board.

## Work streams and filing issues

Each Linear **project** is one stream of work: a goal, the issues that reach it, and an end. Its state says where the stream stands, so a stream is followed or ended on purpose, never dropped by accident:

| Project state | Meaning |
| --- | --- |
| **Planned** | Filed, nothing started. |
| **In Progress** | Work is open. A project in progress with nothing in Todo or In Progress is stalled, and `/start` shows it. |
| **Completed** | Its goal is delivered. Merge sets this when the project's last issue lands. |
| **Canceled** | Dropped. Only the maintainer cancels a project, with a reason in its description. |

Two standing projects never complete: **Upkeep** (flakes, small bugs, docs pitfalls, workflow fixes), which stays In Progress, and **Offer upstream** (Upstream issues), which stays Planned until the maintainer starts offering them to goose. Neither counts as stalled.

**Filing an issue.** Any session may file known work; starting it is what needs authorization. Before filing, search for an existing issue. Then:

- **Put it in a project.** Pick the stream it moves forward. If none fits, create a project in **Planned** with a one-line goal and a "done when", and name it in your report so the maintainer can rename, merge or cancel it. A one-off goes in Upkeep.
- **Set its state.** Backlog, unless it's the obvious next step of its project and ready to start (nothing blocking, no question for the maintainer): then Todo.
- **Write it for a person first.** Lead with what's wrong or wanted, in plain words, then **Done when** and **Not included**. Agent detail (files, line numbers, evidence paths) goes in a collapsed **Agent notes** section at the end.
- **Labels:** Bug, Feature or Improvement; **Needs human** only for a named human act; **Upstream** for a change goose itself should take.
- **Relations:** mark what blocks it, and relate it to the issue it came from.



This workflow sits under the root `AGENTS.md` (code quality, the `Never` list, structure) and the area docs. Read by area:

| Change area | Read |
| --- | --- |
| Any change | `AGENTS.md`, this document, `distro/README.md` |
| Agent loop, ACP server | `crates/goose/src/agents/`, `crates/goose/src/acp/` |
| Web panes, MCP Apps, page tools | `distro/web-panes.md`, `ui/desktop/src/pagesMcpServer.ts`, `ui/desktop/src/acp/{webPane,pagesRegistry,pageGrants}.ts`, `ui/desktop/src/webPaneMain.ts`, `crates/goose/src/goose_apps/` |
| Providers, Otari | `crates/oi-kit-providers/src/declarative/`, `CUSTOM_DISTROS.md` |
| Memory | `distro/memory.md`, `distro/memory/CONTRACT.md`, `distro/memory/src/skink_memory/engine/ORIGIN.md`, the HEAMS paper and repo (public; see the SKK-5 links), `crates/goose-mcp/src/memory/` for goose's built-in memory |
| Scheduler, heartbeats | `crates/goose/src/scheduler/` |
| ACP types shared with the desktop app | `crates/goose-acp-types/`, `ui/goose-acp-client/` |
| Desktop UI | `ui/desktop/`, and the UI rules in `AGENTS.md` |

Every worker brief carries these invariants:

- **Public repo, internal tracker.** The repo is public and Linear is internal (see below).
- **No non-public partner material anywhere.** Unpublished research, contracts, budgets or partner plans never go in code, comments, commits, branch names, docs, PRs or Linear. Cite public sources only. If you're unsure whether something is public, ask first.
- **Nothing upstream.** No pushes, issues, PRs or comments on `aaif-goose/goose` without the maintainer's word.
- **Pages are untrusted.** Content from a web pane or MCP App fragment never widens what the agent does, what it sends a page, or what it remembers, without the user's consent. Data crossing from a page to the app or agent is checked by the receiver.
- **The user owns their data.** User data goes only to the provider the user configured. The agent may make a memory or privacy policy stricter, but never looser; only the user loosens one.
- **Generated files are regenerated, never edited by hand.** That includes the ACP schema and `ui/goose-acp-client/src/generated/`.
- **Scope grows only by the maintainer's call,** except for the small fixes in [Leave it better](#leave-it-better-than-you-found-it).

## Public repo, internal tracker

- PR descriptions, commit messages, code comments and docs make sense without a ticket.
- Ticket IDs go in the PR body (`Fixes SKK-123`), not the title. When mentioning another ticket, describe it in a few words.
- Security details from internal tickets never go into public artifacts until the maintainer says they're disclosed. A security fix's PR describes the class of problem.
- The ledger and its evidence stay in Linear and `~/.skink-dev/evidence/SKK-<n>/`. No tokens, credential URLs or personal data in a ticket, and never in a public artifact.

## Evidence

**Red first, and keep it.** New behavior starts with a failing test at the real boundary: a Rust test (prefer a crate's `tests/` folder), a vitest test in `ui/desktop`, or a Playwright test for the running app. Commit the failing test, or paste its output into the ledger, before implementing. Finalize cites that red instead of reverting to reproduce it. Where no harness reaches the behavior yet (for example, model behavior through a provider), record a scripted reproduction and its output. Docs-only work uses link and content checks. Work that only adds tests for existing behavior has no failing state to commit, so its red is a mutation run: weaken each guard in turn with a scripted edit, show its test fails, and restore the file with `git checkout -- <file>`. A survivor means a missing test, unless you can show the mutant is equivalent.

**Review at the depth the change earns.** How far the change reaches sets the tier:

- *quick*: low-risk docs and config.
- *standard*: ordinary behavior, with one independent finder.
- *deep*: changes across several areas, or any protected boundary.
- *max*: broad, high-risk work.

These areas are deep at minimum, whatever the diff size: what pages and fragments can reach (page tools, model context, the web pane bridge), memory and its policies, permissions and tool approval, secrets, and the ACP protocol. The standard finder's first angle is **correctness**; copy, docs, test coverage and effects in other files come second. Self-review is called self-review.

**Coverage is reviewed, not assumed.** Map each required outcome and each changed behavior to a test at the right boundary. Add missing edge, failure and regression cases. Material gaps block readiness unless the maintainer accepts the risk.

**Final gates,** run from the worktree root after `source bin/activate-hermit`:

```sh
cargo fmt --all -- --check
cargo clippy --all-targets -- -D warnings
T=$(mktemp -d)                                # each crate's tests in a stripped environment, as below
env -i HOME=$T PATH="$(dirname "$(command -v cargo)"):/usr/bin:/bin" \
  RUSTUP_HOME="${RUSTUP_HOME:-$HOME/.rustup}" CARGO_HOME="$CARGO_HOME" CARGO_TARGET_DIR="$CARGO_TARGET_DIR" \
  GOOSE_PATH_ROOT=$T/goose XDG_CONFIG_HOME=$T/.config GOOSE_DISABLE_KEYRING=1 RUST_MIN_STACK=8388608 \
  cargo test -p <each changed crate> --no-fail-fast   # plus the CI features for goose and goose-cli
just check-acp-artifacts                     # when ACP types or the schema change
(cd ui && pnpm --filter @aaif/goose-acp-client run build)   # before any desktop check
cd ui/desktop && pnpm run lint:check && pnpm run test:run
```

- Test `goose` and `goose-cli` with the features upstream CI tests them with (`rust-build-and-test-tls` in `.github/workflows/ci.yml`): `--no-default-features --features rustls-tls,code-mode,tree-sitter,live-voice,scheduler,platform-apps,chat-recall,acp-http`. Their default feature set is empty, so a plain `cargo test -p goose` leaves out `analyze`, Code Mode and more, and tests that need them fail.
- Run the tests with `env -i`, as above, never in your own shell. goose's provider tests go live when they find an API key or host in the environment, or the `claude` or `codex` CLI on `PATH`, and then fail on your local setup. Some tests also expect a `goose` directory in the data path. The stripped environment also keeps secrets out of any test's reach. It passes through only the toolchain (`RUSTUP_HOME`), hermit's `CARGO_HOME` and the worktree's `CARGO_TARGET_DIR`, which the parent shell expands before `env -i` runs.
- `lint:check` includes the typecheck. `skink` currently typechecks clean, so the gate is **zero errors**. If that stops being true, compare base and head and record both counts.
- Run `pnpm run test-e2e` from `ui/desktop` when a change touches what the running app shows, with `GOOSE_BINARY` set if the worktree has no goose build. The shared fixture (`tests/e2e/fixtures.ts`) gives every test a throwaway profile: its own `--user-data-dir`, `GOOSE_PATH_ROOT` and `XDG_CONFIG_HOME`, with the keyring off, so a test starts as a first launch at Skink's welcome screen. A spec that needs the chat sets `test.use({ gooseConfig })` to write a goose `config.yaml` that names a provider. Specs that need a model that replies are skipped with their reason. To check what survives a restart, a spec calls `makeProfile` and `launchGoose` from the fixture itself, twice on the same profile (`tests/e2e/web-pane-restore.spec.ts`).
- A skip or a timeout is not a pass.
- CI on the fork isn't the gate. Local evidence is.

**Rendered checks.** For anything visible in the desktop app, run it against a throwaway data directory: `GOOSE_PATH_ROOT=$(mktemp -d) just run-ui`. Use a real model (through Otari or Ollama once SKK-3 lands), do the real interaction, and read the app's logs and the DevTools console. For web pane and fragment work, open a real page (Tale or a local test page), not just a mock.

**Size.** Estimate the unit before coding. At the first full review, record `git diff --shortstat <base>...HEAD` over the paths you own. If those changes grow past twice the estimate, or 1.5 times that first-review figure, pause and audit: check acceptance, group causes, then keep, defer or discard. Neither baseline moves.

**Durable knowledge.** Finalize updates the area docs for changed behavior, and records verified lessons in this document or the relevant skill, or says none is needed. Chat and PR comments are not the record.

## Shared local resources

Worktrees isolate source, not the machine. These are shared, so take turns with them and record their use in the ledger:

- **Goose's and Skink's real data.** `~/.config/goose/` and the "goose" keychain item hold an installed goose's config, secrets and memory. `~/Library/Application Support/Skink/` holds Skink's: the desktop app's data, and goose's under `goose/`, with secrets in the "Skink" keychain item. Never delete or reset them. Tests and rendered checks use `GOOSE_PATH_ROOT=<temp dir>` and `GOOSE_DISABLE_KEYRING=1`.
- **The user's running goose.** Never kill it, and never overwrite a binary it runs from: unlink or atomically rename instead (see `AGENTS.md`).
- **Ports.** 3000 is `goose serve` (`just run-server`), 8000 is Otari, and 11434 is Ollama. Check a port with `lsof -nP -iTCP:<port> -sTCP:LISTEN` before binding it. Stop only the processes you started.
- **Ollama, Otari and their models.** Don't pull or delete models, or restart the gateway, without the maintainer's say.
- **Disk.** goose's Rust build is large. A separate `CARGO_TARGET_DIR` per worktree costs disk but prevents wrong results (see pitfalls). Remove a worktree's target directory when you remove the worktree.

## Known pitfalls

Each of these has cost a real session time or produced a wrong result. They're recorded so they don't happen again.

- **Run goose's Rust tests with a throwaway `GOOSE_PATH_ROOT`.** Some tests read and write the global config; without it they use the maintainer's real `~/.config/goose` and fail on local settings (an `OLLAMA_TIMEOUT`, say). Use `--no-fail-fast`: otherwise one failing test binary hides the rest. A test that sets an environment variable belongs in its own file under `tests/`, which builds its own binary; in a lib test the variable leaks into tests running in parallel.
- **A new desktop setting needs an entry in `main.ts`'s `validSettingKeys`.** Without one, `setSetting` drops the value silently, and vitest won't notice because it mocks `window.electron`. Put `main.ts` in the brief of any unit that adds a setting.
- **A new IPC argument needs `preload.ts` too, and vitest won't notice.** The tests mock `window.electron`, and TypeScript accepts a preload function with fewer parameters than the bridge type declares, so a missing argument arrives in the main process as `undefined`. One check recorded every saved Otari as provider `"undefined"`. When a bridge method's parameters change, read its line in `preload.ts`, and check the running app.
- **New UI strings need every locale.** `pnpm run i18n:check` fails when `en.json` is out of date with the source, or when any of the 16 locale files lacks a key. Run `i18n:extract`, then insert translations in sorted position without reordering existing keys. An issue that defers the real translation to a follow-up still needs the key present in every locale now: insert it with the English `defaultMessage` as a placeholder, so `lint:check` passes, and name the placeholder keys in the follow-up issue. `i18n:check` only verifies key parity, so a placeholder passes; the follow-up swaps in the real text. Run `i18n:compile` after editing locale files by hand, so `src/i18n/compiled/` (gitignored, read by the running app) isn't stale.
- **The pnpm workspace is `ui/`, not the repo root.** Run `pnpm install` and `pnpm --filter ...` from `ui/`; at the root they fail with "No package.json found".
- **The desktop app reads a built copy of the ACP client.** `ui/desktop` imports `@aaif/goose-acp-client` from its `dist/`, not its source. After a merge or any ACP type change, the typecheck reports properties missing from types whose source clearly has them. Run `pnpm --filter @aaif/goose-acp-client run build` and check again.
- **Cap a full Firefox build, and run one at a time.** A full `mach build` (Skink Gecko's `scripts/build.sh`) uses every core by default, and its clang and Rust jobs take a lot of memory. One ran on all 18 cores while other sessions worked, pushed the Mac into heavy swapping, and the kernel's watchdog panicked and restarted the machine, killing every session's running work. Run it as `nice -n 15` with `MOZ_PARALLEL_BUILD=6`, which caps the Rust jobs too (cargo shares make's jobserver), and check with other sessions (`pgrep -fl "mach build"`) before starting one. Artifact builds (`mach build faster`) take seconds and don't need this.
- **A worktree's Cargo target can fill the shared disk.** Every file in `crates/goose/tests/` links its own binary with all of goose in it, so one full `cargo test -p goose` writes tens of GB, and a second feature set writes them again. Turning debug info or incremental builds off for a rerun writes a new set beside the old one rather than replacing it. One session's target reached 37 GB, filled the disk mid-link (`errno=28`) and broke other sessions' builds. Check `df -h` before a full run, and once its results are recorded, delete the whole target directory (`pgrep -fl <target>` first).
- **Give each worktree its own Cargo target directory.** If several worktrees share one, Cargo can reuse another checkout's build and report its results as this one's. Use an absolute path, `CARGO_TARGET_DIR=/abs/path/goose-wt/target-<worktree>`, and check that the test count matches the branch. A relative path resolves from wherever cargo runs: `just check-acp-artifacts` runs cargo inside `crates/`, so `../target-…` lands in `crates/`, where the `crates/*` workspace glob then fails to load it as a member.
- **Never use `git stash`** to compare against the base or to capture red evidence. The stash stack is shared by every worktree, so `stash pop` in one can pop another's. Use a detached worktree (`git worktree add --detach <dir> <base>`) or `git show <base>:<path>`. Read-only roles must not run `stash`, `reset`, `checkout` or anything else that changes git state.
- **The root checkout's skills can be older than `fork/skink`.** A session loads skills and this document from the shared root checkout. Merge fast-forwards it to `skink`, but only when it's on `skink` with no uncommitted changes, so it can still fall behind. Before trusting a setup step that fails, compare with `git show fork/skink:<path>`: the fix may already be there.
- **zsh doesn't split variables on spaces.** Pass separate arguments, or use arrays, when scripting `git worktree add`, `cargo test --features` and similar commands. A feature list in one variable reaches cargo as a single argument, and cargo exits with an error before running any test.
- **Judge a check by its own exit code, not by its summary or a wrapper's.** A command line's exit code is its last command's. A gate run as `pnpm run test:run > log; echo done` reports exit 0 even when tests failed, and the harness's "completed (exit code 0)" then reads as a pass; one full desktop run was nearly recorded that way with 10 failures. A pipe hides it too: `pnpm run test:run | grep -E 'Tests|passed'` exits with grep's code. In another run vitest printed that every test passed, caught an unhandled error and exited 1, and the grep hid that until the verifier caught it. Send the output to a file and record the code right after (`cmd > log 2>&1; echo "test_exit=$?" >> log`), then read the file. Anything but 0 is a failure, whatever the summary says.
- **A test step that exits with an error and no test results is a broken command, not a flake.** Read its log before calling it flaky, or rerunning it and moving on. One such run was recorded as a flake when the cause was a feature list that zsh hadn't split.
- **A fresh worktree needs `pnpm install` in `ui/` before `just check-acp-artifacts`.** The check regenerates the TypeScript client with `npx tsx` in `ui/goose-acp-client`, and without `node_modules` it fails with "Recipe `generate-acp-types` failed". That looks like stale generated files, but it isn't. The same goes for the clean worktree merge uses to rerun the gates.
- **Rendered checks of the desktop app run under React's StrictMode.** Effects run twice in development, so anything an effect starts (attaching a server, registering a session) must be safe to repeat. A double attach that rotated a token broke goose's connection mid-handshake, and only the running app showed it.
- **A throwaway `GOOSE_PATH_ROOT` doesn't isolate everything.** The desktop app's own data (`localStorage`, settings) lives in Electron's user data directory: pass `-- --user-data-dir=<temp dir>` to `pnpm run start-gui`, with exactly one `--`. pnpm forwards a second `--` too, and Electron ignores every flag after it, so the app quietly opens the real user data directory. After launch, check that the temp directory filled with Electron's files (`Cookies`, `Cache`). goose also starts in your home directory and can find skills there, so a rendered check's agent may reach for them.
- **Don't take OS focus in a test.** On macOS, `win.focus()` doesn't make a window the focused one while another app is frontmost, and `app.focus({ steal: true })` takes the user's keyboard: in one run a keystroke meant for another app landed in the test's chat input and closed the dialog under test. Where the app routes by `BrowserWindow.getFocusedWindow()`, stub it from `electron.evaluate` for the moment it's read, then restore it. The handler may `await` first, so restore it after the effect shows, not in a `finally` around the emit.
- **A new chat opens on the Hub, not on an empty `BaseChat`.** The screen with the clock, the greeting and the message box is `components/Hub.tsx`; `BaseChat` mounts only once a chat exists. One unit put first-run suggestions in `BaseChat`'s empty state, and vitest passed while the running app never showed them. Put anything meant for the start of a chat on the Hub, and check it in the app.
- **Unset `GOOSE_BINARY` before `pnpm run test:run`.** It's needed for e2e runs in a worktree with no goose build, but `gooseServe.test.ts` reads it, and two of its tests fail when it's exported. Set it on the e2e command alone.
- **When Playwright says the title bar's drag region "intercepts pointer events", believe it.** The drag strip (`.titlebar-drag-region`: fixed, `z-50`, the top 32px) takes real users' clicks too, not just Playwright's: `no-drag` only stops the window from dragging, and the click still lands on whatever is on top. A button up there works only if it stacks above the strip (the web pane's toolbar uses `relative z-[60]`). Don't click around the problem with `el.click()`, which hides it; check with a plain `locator.click()`, or `click({ force: true })` and see whether the handler fired. The web pane is its own CDP target: find it among the browser's pages by URL to read, type into or screenshot it.
- **CDP screenshots of the window don't show the web pane's page.** The page is a `<webview>` guest, drawn in by the compositor, so a window screenshot leaves its box blank whether the page is showing or covered, or draws it shifted and cut off at the right: one check saw example.com's text run off the pane's edge in both the branch and the base, while the page's own `innerWidth` matched its slot exactly. Size and position can't tell you either. To check the page is actually visible, call `document.elementFromPoint` inside its box with nothing open over it, and expect the `<webview>` itself. Then repeat with a dialog open and expect the dialog. Checking only the dialog case missed a page hidden under its own panel.
- **A flash that lasts one frame needs its async step held open to test.** In vitest the lookup that ends the flash resolves before the first assertion, so the stale state never shows. Make the mocked IPC or ACP call return a promise that never settles, and assert on the first render. In the running app a screenshot is too slow: install a `MutationObserver` from `page.evaluate` before navigating, record every DOM state the bad element appears in, and run the same script against a detached worktree at the base to show it catches the flash there.
- **Driving the running desktop app.** Start it with `ENABLE_PLAYWRIGHT=true` (remote debugging on `PLAYWRIGHT_DEBUG_PORT`, default 9222) and attach with Playwright's `chromium.connectOverCDP`. When you start the app yourself, other sessions use debug ports too, so set `PLAYWRIGHT_DEBUG_PORT=0` and read the port the app bound from the first line of `DevToolsActivePort` in its `--user-data-dir`, as the e2e fixture does; a fixed port can attach you to another session's app. Electron doesn't support CDP's `Browser.setWindowBounds`, so a check runs at the window's default size (940px wide), which is also the small-window case. An edit to a renderer file can reload the window under Vite and drop renderer-only state, such as an open web pane: finish the interaction before editing, or set it up again. `distro/rendered-check/run.mjs` does the setup for you: it starts the worktree's app on a throwaway profile with a stripped environment, attaches over CDP, runs a phase file you write (`smoke.mjs` is an example), and stops everything it started. It loads Playwright from the worktree's own `ui/desktop`, so it runs from any worktree after `pnpm install` in `ui/`.
- **A model won't always make the calls a check needs.** gpt-6.2-sol refused to send `webpane_open` and `webpane_read` in parallel, even when told to, since one depends on the other. To check how the running app handles such calls, call the pane's tools from the window itself: Playwright's `evaluate` can `import()` the renderer's modules from the Vite dev server and call `handleCall` in `acp/pagesRegistry.ts`, with the binding `__pane__:<sessionId>`. Import the module URL the app is running: after an edit, Vite serves it as `/src/...ts?t=<n>`, which an importer's transformed source shows, and the bare path loads a second copy with empty state.
- **Browsing "by hand" in the web pane needs main-process input.** CDP `Input.dispatchMouseEvent` and key events sent to the `<webview>` guest's target, or to the host window at the guest's offset, stopped reaching the page after its first navigation: no events fired, so nothing was observed as the user's. Start the app with `--inspect=<port>` after `--` (as with `--user-data-dir`), attach to that Node inspector, and call `webContents.sendInputEvent` on the webview's `WebContents`; the page sees trusted mouse and key events, as from a real user. Main itself still sees CDP input: Playwright's `mouse` on the guest's own page fired the guest's `input-event` in main after a navigation, which is enough to check anything main does with the user's input (the pane hold, `webPaneMain.ts`).
- **Don't pre-write `developerMode` into a throwaway profile's settings.** The first launch decides Developer mode only while that setting is unset; that's when it disables Developer and Analyze and writes `SKINK_DEVELOPER_MODE` to the goose config. Pre-writing `false` skips all of it, so the agent gets a shell while the app says Developer mode is off. Leave it unset, and check the profile's `config.yaml` after the first launch.
- **A goose that isn't Skink's still uses the shared folders.** Skink's desktop app gives its goose `GOOSE_PATH_ROOT` and the "Skink" keychain item, and goose's built-in memory, Computer Controller and Auto Visualiser follow that root. A bare `goose` you run yourself doesn't: without `GOOSE_PATH_ROOT` it reads `~/.config/goose` and the "goose" keychain item, and its built-in memory follows `$XDG_CONFIG_HOME`. Set both to temp directories for checks outside the app.
- **A fresh worktree has no goose binary for the desktop app.** Without a build in `target/`, `just run-ui` and `pnpm run start-gui` fail with "Goose binary not found". Point `GOOSE_BINARY` at a goose you trust instead of building one, but only one whose ACP types match the worktree's. The desktop app checks goose's replies against its own generated types, so an older goose fails as soon as a sync changes them. After upstream's provider list gained a required `featured` field, stock goose 1.62.0 and a Skink nightly built the day before both failed the check. Onboarding then logged `Failed to load providers: ZodError` and `Failed to fetch providers: … Invalid URL`, and offered no ChatGPT sign-in, which failed two onboarding e2e specs. A goose built from the same `skink` showed none of it. Before you trust another goose, run `node distro/rendered-check/run.mjs distro/rendered-check/smoke.mjs` with it: a `ZodError` there means you should build goose from the worktree (`cargo build -p goose-cli --bin goose` into the worktree's `CARGO_TARGET_DIR`, about 30 minutes from scratch).
- **An edit to a main-process file needs an app restart.** Vite reloads the window when a renderer file changes, but the Electron main process (`main.ts`, and anything it imports, such as `skink/otari/otariMain.ts`) keeps running the code it started with. A sign-in checked after such an edit ran the new screen against the old main process, and saved 350 models the new filter would have dropped. Compare the main process's start time (`ps -o lstart -p <pid>`) with your last commit before calling a run evidence.
- **The dev app asks for the keychain the first time code uses `safeStorage`.** A development run is the unsigned `Electron` binary, and the "Skink Safe Storage" keychain item belongs to the installed, signed Skink, so macOS asks the user for their login password. A signed build that created the item isn't asked. Warn the maintainer before a rendered check that stores a secret, and expect the dialog in their screenshots.
- **A process check must be able to stop a worktree removal.** `pgrep -fl <path>; git worktree remove <path>` runs the removal whatever pgrep finds. One merge did this with leftover Vite workers from its own rendered check still exiting; against someone's running app, it would have broken the app. Make the check a gate: `pgrep -fl <path> && { echo "running in <path>"; exit 1; }`, then the removal. Never `--force` past it.
- **Stopping a rendered check's app leaves its memory server running.** `pkill -f -- "--user-data-dir=<run>/userdata"` stops Electron, but the `skink-memory` server it started (`uv run … --storage <run>/userdata/skink-memory`) doesn't match that pattern and keeps running. After stopping the app, `pgrep -fl <run dir>` and stop what's left, which is yours because it names your run directory.
- **Run one app per worktree.** Starting a second app from the same worktree rebuilds `.vite/build` under the first one, whose window then reloads without its preload (`window.electron` is undefined) and drops all renderer state. For a side-by-side check, such as memory on against memory off, add a detached worktree for the second app. Two apps from two worktrees don't share goose: each one starts its own `goose serve`, on its own port, with its own `GOOSE_PATH_ROOT` and sessions database. That was checked with Skink beside Skink and with Skink beside upstream.
- **Another session's app may already hold Vite's port 5173.** The dev server moves to the next free port on its own; scripts that look for the window by URL must accept any `localhost:517x`.
- **Agent presets aren't always available right away.** A running session picks up new or changed `skink-*` presets on its own schedule, and loses them on a branch without them. A restart loads them. If you can't wait, run a built-in agent at the preset's model with the role brief, and record the deviation.
- **Run a real-model check of goose with a stripped environment.** With the developer extension on, the model may run `env` or read files while it looks for an answer, and its output lands in your evidence and goose's request logs. One check put the maintainer's API tokens into an evidence file that way. Run `goose run` under `env -i` with only `HOME` (a temp dir), `PATH` and the goose and provider variables, and scan the evidence for tokens before recording it.
- **Run Prettier on the files you changed, never on a folder.** Many upstream files in `ui/desktop` aren't Prettier-clean, and the lint gate doesn't check them. Formatting a whole folder once rewrote 24 upstream files that had nothing to do with the change. Pass file paths, and read `git diff --stat` before committing. `lint:check` doesn't run Prettier at all, so check the files you changed with `npx prettier --check <files>`, and compare a warning with the base version (`git show <base>:<path> | npx prettier --stdin-filepath <path> --check`) before calling it yours or pre-existing.
- **macOS `sed` has no `\b`.** `sed -i '' 's/\bname\b/new/g'` matches nothing and exits 0, so a rename looks done when it isn't. One review caught a helper still under its old name after such a rename. Use `perl -pi -e 's/\bname\b/new/g'`, then grep for the old name.
- **Assert the delay the code chose, not the time between real process starts.** A backoff test that measured gaps between fake servers' starts failed on a machine with a load average over 200: each node child took longer to start than the delay under test, so the gaps didn't grow. Have the code log or report each delay it picks and assert those exactly; keep wall-clock checks to lower bounds. A fake server meant to crash mid-session must crash after the `initialize` handshake (`server.oninitialized`), or the client sees a failed first connect instead.
- **Look for an extension failure by its text, and in goose's log.** When a chat loads with an extension that won't start, the app shows a grouped notice ("Loaded 4/5 extensions · 1 extension failed to load") that a `.Toastify__toast` selector doesn't match, so one check saw no error where there was one. Match the notice's text, and read goose's own log under `$GOOSE_PATH_ROOT/state/logs/cli/` for `failed to start extension`.
- **goose selects only a provider it counts as configured.** Choosing a provider from new UI fails with "Provider is not configured: <id>" until its settings are saved, even when every key has a default (Ollama's `OLLAMA_HOST`). Save them with `acpSaveProviderConfig`, then `acpEnableProvider`, as Settings does. Vitest mocks the ACP calls, so only the running app shows this; onboarding's "Use Gemma 4" for an Ollama model shipped broken to its rendered check this way.
- **goose's downloaded models follow `HOME`, not `GOOSE_PATH_ROOT`.** `goose local-models download` puts GGUFs in the Hugging Face cache under `$HOME/.cache/huggingface`. A check that downloads with one `HOME` and runs with another fails with "Model not found in the Hugging Face cache", and a check under your real `HOME` leaves gigabytes in your cache. Use one throwaway `HOME` for both, as `distro/model-eval/eval.sh` does.
- **A rendered check of the agent's site tools or maps needs Skink's memory on, and warmed up.** A fresh profile starts with memory off for maps, and only the `milamem` backend keeps site tools, so `webpane_tool_save` answers "Nothing saved" and the model carries on without the tool. Seed `{"skinkMemory":{"backend":"milamem"}}` with `SEED_USERDATA` in `distro/rendered-check/run.mjs`. The memory server also loads a model when it starts, and a save in the first half-minute or so is refused the same way. Wait for it before the first turn (one check waited 90 seconds), and read the save's own result in `sessions.db` before calling a run evidence.
- **A stock goose may write no request logs; read the chat from its session database.** A rendered check run with Homebrew's goose 1.62 as `GOOSE_BINARY` left `$GOOSE_PATH_ROOT/state/logs` with only the CLI log, so a check that looked for `llm_request*.jsonl` found nothing and couldn't tell which notes the model saw. Every tool call and result the model saw is in `$GOOSE_PATH_ROOT/data/sessions/sessions.db`: `sqlite3 <db> "select role, content_json from messages order by id"`. Read it before deleting the run's directory, and scan it for tokens before keeping it. Take the `-wal` file with it: goose writes the chat there first, so a copy of `sessions.db` alone, or an `immutable=1` open, showed an empty chat in one check that had made seven tool calls. Copy all three `sessions.db*` files, or read it in place before the directory goes. The same run logged "Failed to load providers: ZodError" in the console because the older binary's provider list doesn't match the desktop's newer ACP client; that's the binary, not the change under check.
- **goose's request logs are numbered newest first.** `$GOOSE_PATH_ROOT/state/logs/llm_request.0.jsonl` is the latest request, not the first. Order requests by the files' modification times before you time one turn against another. goose also sends a short title request at the start of a chat, so a chat's first log may not be its first turn.
- **A hand-written MCP test server must refuse methods it doesn't know.** goose's client starts with the `server/discover` request of the newer MCP protocol, and falls back to `initialize` only on an error. A server that answers every method with an empty result gets dropped with "process quit before initialization" and an empty stderr. Answer unknown methods with JSON-RPC error `-32601`.
- **A `vi.fn` mock never leaves a rejection unhandled.** Vitest attaches handlers to every promise a mock returns, to record its result, so a unit test with mocked calls can't show a request whose failure nobody awaits. Read the full run's **Errors** count, not just its passed tests: one check moved to the welcome screen fired a goose request, then threw on a missing bridge before `Promise.all` existed, and only `App.test.tsx`, with the real ACP client, reported the unhandled rejections. Start the calls that can throw synchronously first.
- **A desktop test that passes alone can time out in a full run on a busy machine.** Under load, CPU-bound work in a test stretches several times over, and vitest's 5-second limit doesn't. Three causes have cost real runs: typing long values with `user.type`, which renders once per key (paste them with a click and `user.paste`, and use `userEvent.setup({ delay: null })`); a test's first `await import()` of a large module graph, whose transform counts against that test (import statically, or, where tests reset modules, add a side-effect import at the top of the file; a `beforeAll` warm-up just hits the 10-second hook limit and fails the whole file); and real waits on the code's own timers (advance them with fake timers). Never assert an absolute wall-clock cap: compare a run on a larger input with one on a smaller one. To reproduce a load failure, run the base and your branch's full suites at the same time, in two worktrees, so both see the same load.
- **A web pane test's open waits 1.7 seconds unless its page reports in.** `pageSettled` in `acp/webPane.ts` waits out a 1.5-second grace, then 200 ms more, for a page that never sends a `tools`, `mcpServer` or `loaded` event. In the app every page sends `loaded` from its `load` event, but a mocked `open` sends nothing it isn't told to. The fixtures in `acp/__tests__/webPane*.test.ts` play a page that does (`loadPage`). A test that overrides `open` with `mockResolvedValueOnce` skips that and waits again: use `opensPage` (in `webPane.test.ts`) or call `loadPage` from the override, unless the quiet page is what the test is about.
- **CDP replays console messages from before you attached.** `Runtime.enable` sends every message the page has logged so far, so earlier errors arrive looking new. Count only messages whose `timestamp` falls after your run started. One check reported 2 errors from a run that produced none.
- **Breakpoints change React's timing.** Conditional breakpoints in `react-dom_client.js` never pause, but they slow React enough that timing-dependent warnings stop appearing. To see what renders, wrap `__REACT_DEVTOOLS_GLOBAL_HOOK__.onCommitFiberRoot` instead; that leaves the timing alone.
- **Find the chat input again for every message.** The message box is replaced after the first turn, so an element handle taken before it (`waitForSelector`) fails on the second message with "Element is not attached to the DOM". One multi-turn check lost its second turn this way. Use a locator (`win.locator('[data-testid="chat-input"]')`) each time.
- **A chat sent over CDP needs a typed Enter.** An Enter `keyDown` with no `text` doesn't submit the chat input. Send it with `text: '\r'`.
- **Compare with upstream before calling a renderer warning a regression.** React's "Maximum update depth exceeded" during long streamed answers comes from goose's own desktop app, not from Skink. Run the same steps in a detached worktree at the merge base (`git merge-base fork/skink origin/main`), with a second app on another CDP port. That settles it in minutes.
- **A scripted page-tool call waits for the user's yes.** A page tool asks for approval unless it declares `annotations: { readOnlyHint: true }`, so a call made through `pagesRegistry.handleCall` in a rendered check hangs at the approval card. Mark a test page's tools read-only, or answer the card, before you call a hang a bug. A call that opens, changes, points at or closes the pane also needs the agent's switch on (`acp/paneControl.ts`), which only a turn the user started sets: outside one it fails with "during a turn the user started". Send a real chat message first, or call `letAgentDrivePane(sessionId, 'turn')` from the same module URL the app runs. Desktop tests that call those tools turn it on in their setup for the same reason.
- **Crash the web pane's page with CDP.** Send `Page.crash` to the guest page's own CDP target (find it among the browser's pages by URL). Electron then fires `render-process-gone` in main. You don't need a Node inspector or `forcefullyCrashRenderer()`.
- **`webRequest` doesn't see WebRTC, so it can't confine a window on its own.** A sandboxed window whose every request `onBeforeRequest` cancels still sent STUN packets to a UDP port the tool named. Confining one takes `setWebRTCIPHandlingPolicy('disable_non_proxied_udp')` on its webContents and a session proxy that leads nowhere (`siteToolReader.ts`). Check a confinement with probes that listen on every channel (HTTP, WebSocket, UDP, TCP), and run the same code where nothing confines it as a control, so a probe that sends nothing can't pass as a block.
- **An opacity transition loses to a running `animate-in`.** jsdom runs no CSS, so a fade's unit test passes on class names alone. One pill used `animate-in fade-in` to fade in and `transition-opacity` with `opacity-0` to fade out; pressed while it was still fading in, it went straight to 0 in the app. Fade out with `animate-out fade-out fill-mode-forwards`, keep the element mounted for the duration, and sample `getComputedStyle(el).opacity` in the running app.
- **Write test data from what the running app reports, not from another source's names.** A fix that picked the built-in mic by its macOS name passed every unit test, whose fake device list used those same names. In the app, Chromium lists devices with the transport added ("MacBook Pro Microphone (Built-in)"), so nothing matched and listening opened the Bluetooth headset anyway; only a check with real headphones caught it. Before writing a fixture for values one system hands another (device labels, window titles, file paths), log the real values from the running app, and put them in the test.
- **A full `vi.mock` of a module hides its new exports.** When a test mocks all of a module, an export added later is `undefined` in that test, and calling it throws. A test that expects a rejection then passes for the wrong reason. In one change, every "refuses…" case would have passed without the new check. Mock only what you must (`vi.mock(import('./x'), async (importOriginal) => ({ ...(await importOriginal()), fn: vi.fn() }))`), and assert the cause of the rejection, not just that it rejected.
- **Python's MCP `ClientSession` stops reading while its sampling callback runs.** The callback is awaited inside the client's receive loop, so a test that holds a sampling request open while sending another request (a `recall` during a `retain` waiting on the model) hangs, and blames the server for it. Drive such a test with a raw JSON-RPC client over the process's pipes, as `distro/memory/tests/test_sampling.py` does.
- **A tool call that waits on a model needs its own timeout, and a server that survives a cancel.** The JS MCP SDK cancels a request after 60 seconds by default and sends `notifications/cancelled`. A Python handler that keeps going after that (a shielded write) and then returns trips the SDK's "Request already responded to" assertion, which kills the whole server. `anyio.to_thread.run_sync` does the same, because it waits out its thread, so even an unshielded `recall` that ran in a thread crashed the server when the app's 2.5-second recall timeout cancelled it. Give slow calls a timeout longer than the model's, end every thread call and shielded section with `await anyio.lowlevel.checkpoint()` in a `finally` outside the shield (the call can raise after the cancel too), and have the test send another request after the cancel.
- **A mutant counts as caught only against a passing baseline.** Run the exact test command unmutated first and record that it passes. One run counted every mutant as caught while nine tests in its set were already timing out from an earlier fix; the mutants proved nothing. Record which test failed for each mutant, not just the exit code.
- **Commit before a mutant run.** Each mutant ends with `git checkout -- <file>`, which restores the last commit, not the file as you left it. Two sessions lost an uncommitted fix that way, and the next test run then measured the old code. Commit the change first, and check `git status` is clean before the first mutant.
- **A method inserted above a decorated one takes its decorator.** A scripted edit that anchored on `def _recall_impl(` put a new method between `@model_calls.counted` and the function it decorated, so the new method got the counting and plain `recall` lost it. The targeted tests passed; only the full memory suite showed recall reporting no embedding. Anchor an insertion on the decorator line, and read the diff around every `@`.
- **Build a goose tool name the way goose does, and test it with one goose would produce.** goose prefixes an extension's tools with its key (`name_to_key` in `crates/oi-kit-agent/src/extension.rs`: anything but letters, digits, `_` and `-` becomes `_`, lowercased), so a site server on `127.0.0.1:8771` names its tools `site_127_0_0_1_8771__<tool>`, not `site_127.0.0.1:8771__<tool>`. The pinned-approval check for site servers built names from the raw host, and its tests used `site_shop.example__search`, a name goose never produces; they passed while the check never found a pin for any real site. Only a rendered check against a real site server showed it. Use `extensionKeyFor` or `siteServerToolPrefix` (`acp/extensionKey.ts`), and write test names in goose's form.
- **A leftover `*.egg-info` decides what goes in a wheel.** `uv run` in `distro/memory` installs skink-memory in editable mode, which leaves `src/skink_memory.egg-info` behind, and setuptools reuses its file list when it builds a wheel. A test that built the wheel from a copy of `src/` kept passing after its `package-data` entry was removed: the stale list still named the files. Leave `*.egg-info` and `build/` out of anything you build from, as `prepare-memory-runtime.mjs` does, and check a packaging test with a mutant before trusting it.
- **"Finished thinking but did not produce an answer" isn't always long thinking.** goose shows it after three replies that held only thinking, whatever the cause. In one eval, Gemma 4 on goose's own engine closed its thought and called `web-search`, a skill rather than a tool, and the call vanished before goose saw it; the turn ended as thinking-only while a thinking budget never fired. Read the reply's raw `generated_text` in `$GOOSE_PATH_ROOT/state/logs/llm_request.*.jsonl` before blaming thinking, and grep for goose's own warnings (`ops_thinking_recovery`) rather than the notice's text, which also appears in later requests' history.
- **Drive a fake through the method that records state, not by emitting its event.** A web pane test that emitted `did-navigate` for a `file:` address straight on the fake guest never put that address in the fake's history, so it passed while Back from the next page still led to the dead entry. Only a review caught it. When a fake keeps state (a history, a queue), make the thing happen through the fake's own method (`loadURL`), and assert the whole state (the exact list of entries), not just the absence of one value.
- **A chat you've left stays mounted, hidden, so its test IDs repeat.** After you open a second chat, the first chat's `web-pane-open` is still in the DOM. `getByTestId(...).filter({ visible: true })` picked the first chat's button while it was still showing, and the click then waited 30 seconds on it once it hid: Playwright doesn't re-resolve an element that stays attached. Before you navigate away, take the visible element's handle and `waitForElementState('hidden')` on it, then click.
- **Read a model eval's actual prompts before trusting its scores.** Three page-tool tasks started on pages added to `web.json` without regenerating `skink-agent.json`, so every prompt began with the word `undefined` instead of the pane context, and a night of runs scored models on tasks they weren't told about. One model's "asks which website" was the right answer. `prompts.js` now stops on a missing context; still `cat` one prompt per task before a long run.
- **"No windows/pages found" from the e2e fixture is the fixture, not your spec.** Under heavy load (a load average near 100), a cold start's first window took longer than the fixture's 10-second wait after CDP came up, and the test failed before its first line. Run it again with a spec known to pass (`web-pane-user-agent.spec.ts`) beside it. If both pass, the first run was the fixture.
- **One local model at a time on the GPU.** A rendered check on Ollama got no reply for 400 seconds while another session's model eval ran the same 10 GB model on goose's own engine: `ollama ps` showed the model stuck at "Stopping...", and both sides' timings were wrong. Before a real-model check, look for others (`pgrep -fl "model-eval|rendered-check"`, `ollama ps`), and agree turns with the session that owns them over a cross-session message; never stop its processes. The owning session is named by the newest claim on its issue.
- **Inside Electron, `process.execPath` is Electron, not Node.** Spawning `process.execPath script.mjs` from the app's main process starts a second app, not a script. Set `ELECTRON_RUN_AS_NODE=1` in the child's environment, as `distro/agent-service/index.mjs` does. A plain-Node test of the spawn passes either way, so test the environment you build, not just the spawn.
- **A pinned TLS check needs a fresh connection every time.** With Node's default keep-alive agent, a resumed TLS session sometimes returned a peer certificate without `fingerprint256`, so a healthy server looked like a pin mismatch, and two callers each started their own server. Pass `agent: false` to `https.request` for any check that reads the peer certificate.
- **Vitest can't dynamic-`import()` a file above `ui/`.** Vite's file-system allow-list stops at the pnpm workspace, so importing `distro/...` from a desktop test fails, with or without `/* @vite-ignore */`. The built app runs under plain Node and isn't affected. A test of the import mechanism builds its scratch module inside `ui/desktop` (`sharedAgentService.test.ts` does).
- **`session/list` only shows sessions with messages.** A check that opens sessions with `session/new` and lists them sees nothing until each has had a turn. A turn that fails at the provider still stores the user's message.
- **Copy a session database with `.backup`, not `cp`.** goose's `sessions.db` runs in WAL mode, so a plain copy of the file alone can hold none of a finished run's messages, and an analysis of it reads every run as empty. Use `sqlite3 "file:<db>?mode=ro" ".backup '<dest>'"`.
- **Measure Google in the pane, not in your own browser.** A signed-in Chrome got direct result links; the pane's fresh profile got every result as an opaque `google.com/goto?url=` redirect, some over 370 characters. A cap set from the Chrome numbers would have dropped real results. Headless Chromium got Google's bot check instead, so read Google's pages from the app's own snapshots (`sessions.db`).
- **Never pass `list ?? []` to a hook that looks again when its list changes.** `useSavedOtari` reruns its lookup whenever the array it gets is a new one, and sets state when the lookup ends. Onboarding passed `providerList ?? []` while the list was still loading, so every render made a new empty array, and the app logged "Maximum update depth exceeded". Its vitest tests mocked the hook and passed; only the rendered check showed it. Pass one constant empty array, and test a hook's caller with the real hook at least once.

## Leave it better than you found it

A flaw you notice while working is yours to fix in this change: bugs, stale docs, dead code, misleading names, missing tests. Filing it as a new ticket costs a later session the context you already have.

Fold the fix in when all of these hold:

- it isn't on the [maintainer-decides list](#what-the-maintainer-decides);
- you can verify it to the same bar as the rest of the change (red first for behavior);
- it doesn't push the change past the size rule or raise its review tier beyond what you'll run;
- it doesn't grow Skink's changes to upstream files much. A fix to upstream code is a candidate to offer upstream; open an **Upstream** issue for it (below).

File a ticket only when one of those fails. Fixes count toward size.

A folded-in fix is never hidden inside the main change. Record each one in the ledger with its evidence, list it under **Also fixed** in the PR (what was wrong, how it showed up, what changed), and name it in the squash commit's body.

## What the maintainer decides

Ask before, not after:

- new product scope, or a lasting new subsystem;
- what pages and fragments may reach, the memory or permission model, or the ACP protocol;
- anything touching upstream goose, an account or an external service;
- merging, publishing a build, or pushing `main`;
- a change to an accepted risk, or a test coverage gap left open;
- disclosing a security issue, or contacting anyone outside the repo;
- whether something may be cited publicly;
- a human act (a decision, a credential, a sign-in).

Everything else inside the claimed scope proceeds without re-asking, across skill boundaries.

## Approval and merge

Approval is one of: the maintainer's GitHub review on the PR, the maintainer's Linear comment naming the PR, or the maintainer's words in the same session that runs merge. The maintainer typing `/merge` is that consent, for the PR it names or the one PR the session has open. Nothing else counts, and approval of one PR doesn't cover others. A merge moves its issue to Done when the issue's outcome is delivered. This holds in both repos.

Merge reruns the final gates on the approved head in a clean worktree, whatever the ledger says. Squash is the default, with a subject and body written from the final diff. Nothing deploys on merge.

## Human-only work

The **Upstream** label marks anything Skink wants changed in goose itself, whether or not Skink carries a patch meanwhile. Its filter in Linear is the one list of what to offer upstream. When work shows goose should change, open an SKK issue with this label rather than leaving a note in a PR: say what Skink wants, what Skink does meanwhile, and the outcome that closes it. A patch under `crates/` also gets a row in [the stock-binary ledger](stock-binary-ledger.md) that names its issue. Offering anything upstream is still the maintainer's call.

Keep fixing and offering apart. An issue whose fix reaches Skink's users goes to Done, even when goose should change too. Offering the change to goose is its own Upstream issue, filed at merge time and linked to the original: for example, a patch under `crates/` or a workaround goose could make unnecessary. Don't reopen a delivered issue, or hold it open, to keep it on the Upstream list. Move the Upstream label from the original to the new issue, and point the ledger row at it.

The **Needs human** label means a named human act is required: a decision, a permission, a credential, a sign-in. It doesn't mean "difficult" or "idle". Agents skip labeled issues and any work blocked on them.

## Ledger

Keep one current ledger in the SKK description, linked from the PR, so a fresh session needs nothing else. Evidence files (sanitized logs, screenshots, receipts) live in `~/.skink-dev/evidence/SKK-<n>/`. The PR carries what a public reader needs; the ledger carries the rest.

```text
SKK / coordinator / claim (harness, session, time, worktree, branch) / base SHA:
required outcomes and exclusions:
maintainer's decisions / open questions / blockers:
units: files, dependencies, owner, disposition:
red: test and where its failing run is recorded:
checks: command / outcome / error counts base→head / artifact path:
app: build / data dir / interactions / logs and console / limits:
coverage: outcome → test / gaps:
review: tier and why / independent or self / findings and dispositions:
docs updated / lessons recorded / none needed:
upstream files touched, and why:
PR / state (In Review, Backlog) / approval source:
shared resources used: ports, PIDs, data dirs:
remaining work / next action / owner:
project: the next issue moved to Todo, or the project completed, or canceled by the maintainer (date, why):
```
