# Skink

Skink is a distribution of goose for an agent-first web: you use the web through your agent, which opens sites as panes and fragments beside the chat. It's built in the public fork `samuelcole/goose`.

This directory holds what belongs to the distribution and not to upstream goose: its configuration, its docs and its development workflow. Upstream never touches it, so syncing stays cheap.

## Branches

- `main` mirrors upstream goose (`aaif-goose/goose`) and only fast-forwards.
- `skink` is the distribution. Feature branches (`sam/skk-<n>-<slug>`) merge into it through PRs on the fork.
- Generic features can be kept upstreamable by branching from `main`. Skink-only changes live here, in `.agents/` and in `.claude/`.

To bring in upstream goose, use the [sync-upstream](../.agents/skills/sync-upstream/SKILL.md) skill.

## Working on Skink

- [agent-workflow.md](agent-workflow.md): how work is claimed, built, reviewed and merged, the gates, and known pitfalls.
- [harness-agents.md](harness-agents.md): the worker agents and their models.
- [stock-binary-ledger.md](stock-binary-ledger.md): every change under `crates/` that still keeps Skink off the stock goose binary.
- [inference-economics/](inference-economics/README.md): where a chat's input tokens go, what a chat on a subscription costs, and a replay tool that measures changes without inference.
- [nightly-builds.md](nightly-builds.md): the nightly Mac build, its release link, how it updates, and how to set up signing.
- [gecko/](gecko/findings.md): the Gecko spike. It covers the ways Skink can run on Gecko, the one chosen (its own Gecko window), what browser features cost there ([browser-features.md](gecko/browser-features.md)), and the evidence.
- Work is tracked in Linear, team **Skink (SKK)**, in Mozilla's workspace.

## Pieces

- **Name**: the agent introduces itself as Skink. goose's prompt opens by calling it goose, so the desktop app appends a short identity section to each chat's system prompt (`ui/desktop/src/skink/identity.ts`, goose's `_goose/unstable/session/system-prompt/set` in `append` mode). The name comes from `productName` in `ui/desktop/package.json`. Appending, not replacing, keeps the rest of goose's prompt and its updates. goose stores the section with the session, and a chat's first message waits briefly for it. Live voice doesn't use the chat's system prompt, and goose's voice instructions call it Goose, so every live voice start sends `VOICE_IDENTITY` from the same file as the start request's `instructions`, which goose adds after its own.
- **Consumer mode**: goose's developer tooling hidden and the agent kept away from your shell and files until you turn on Developer mode. See [consumer-mode.md](consumer-mode.md).
- **Web panes**: real pages and MCP App fragments beside the chat, with page tools offered to the agent once you let a site in. See [web-panes.md](web-panes.md).
- **Agent maps**: what the agent knows about how a site works, learned, shared or published by the site, in WebMCP's proposed site-guide shape. Maps guide the agent but never grant anything. See [agent-maps.md](agent-maps.md).
- **Onboarding**: the welcome offers three plain choices: **Online** (Otari), **On this computer** (a local model) and **Your account**, which leads with "Sign in with ChatGPT" (the one subscription goose can use without a terminal) and keeps every other provider and API key under **More options**. The last screen names the model in plain words and sets how much Skink may do on websites with a four-stop slider; a packaged app then asks about memory on a screen of its own (`ui/desktop/src/components/onboarding/`, `ui/desktop/src/skink/onboarding/`).
- **First run**: the welcome says in one line that Skink is an exploratory prototype. The new-chat screen offers **Try these** under the message box: Tale (tale.fyi) and two everyday tasks on public sites, each starting a chat with one click (`ui/desktop/src/skink/firstRun/`). A suggestion the user picks counts as theirs, so memory recalls for it and keeps it, as for a typed message.
- **Feedback**: Settings → Help & feedback and the Report a Problem dialog open an email to Skink's maintainer with the app version (and, from the dialog, the OS, provider, model and extensions) filled in, instead of an issue on goose's GitHub (`ui/desktop/src/skink/feedback.ts`). Nothing is sent until the user sends the email.
- **Otari**: Mozilla.ai's model gateway, the first choice in onboarding. See [otari.md](otari.md).
- **Local models**: onboarding's "On this computer" suggests one tested model by plain name, with its download size, instead of a Hugging Face search (`ui/desktop/src/skink/localModels/`): Nemotron 3.5 on computers with 16 GB or more (`distro/model-eval/README.md` has the results and the rule). An Ollama that already has `qwen3.6:35b` or `gemma4:e4b` is offered as-is, Qwen first. Once set up, the chat's model label keeps that name ("Nemotron 3.5 on this computer", the ID in its tooltip), and so does the chat's "Model changed" note. Models onboarding suggested before (Gemma 4) keep their names too; models Skink never suggested show their IDs. Skink gives goose's own engine a thinking budget (`GOOSE_LOCAL_THINKING_BUDGET`, set in `ui/desktop/src/skink/gooseData.ts` unless already set), so a thinking model stops thinking and answers instead of looking stuck, and the chat title is made without thinking. When Gemma 4 calls a tool it wasn't offered (often the `web-search` skill), goose's engine passes the call on instead of dropping it, so the model gets goose's "not available" answer and another turn instead of ending with no answer (`crates/oi-kit-local-inference/src/dropped_tool_call.rs`).
  - It checks this computer's memory and free disk first, once, on the welcome screen. Until that check is done no card is selected, so nothing connects or downloads.
  - It offers a suitable model already downloaded, or already in Ollama, before suggesting a download.
  - The welcome screen starts on **On this computer** when a suggested model fits or is already here, with a one-line reason. Otherwise nothing is picked: Online starts signing in, so only the user picks it. A card the user picks first stays picked, with no reason shown.
  - On computers under about 16 GB the card is turned off: "Private. Needs a bigger computer." Without room for the download it stays on, and says how much space is needed when opened.
  - The card shows the download size, or "Already on this computer."
  - End-to-end tests stand in a small or large computer with `SKINK_E2E_MACHINE`, which a packaged app ignores.
  - The model and the cutoff come from [model-eval](model-eval/README.md), which also says how to check a new model.
- **Its own goose data**: Skink's goose keeps its config, sessions, memory and caches in `goose/` inside Skink's user data directory (`~/Library/Application Support/Skink/goose` on macOS), and its secrets in the keychain item "Skink". An installed goose keeps `~/.config/goose` and its "goose" keychain item to itself; nothing moves between them. The desktop app sets `GOOSE_PATH_ROOT` and `GOOSE_KEYRING_SERVICE` for goose, and keeps an explicit `GOOSE_PATH_ROOT`, so checks can still use a throwaway one.
- **Memory**: a memory system outside goose, behind a small MCP contract with the four HEAMS operations (retain, recall, delete, consolidate) and provenance. Skink's own, skink-memory, has an engine derived from HEAMS's MilaMem; goose's built-in memory can be switched in to compare. See [memory.md](memory.md). Retention and recall policies come later.

Heartbeats are deferred, and computer use isn't planned.
