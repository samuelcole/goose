# Memory

Skink remembers what you tell it across chats, through a memory system that sits outside goose. Any memory system can plug in if it speaks one small MCP contract, so trying someone else's memory system means changing a command line, not goose or the app. Skink's own is skink-memory. Its engine is derived from MilaMem, the memory system in the public [HEAMS](https://github.com/milatechtransfer/heams) repo ([paper](https://arxiv.org/abs/2611.20144)). MilaMem is HEAMS's reference implementation, not a product, so Skink keeps its own copy, changes it from real use, and offers what it learns back to the HEAMS team as feedback, with evidence.

## How it fits together

- **The contract** ([memory/CONTRACT.md](memory/CONTRACT.md)) is four tools, after the HEAMS paper: `retain`, `recall`, `delete` and `consolidate`. Every stored memory carries its provenance: where it came from, which chat, and when. The app sets provenance in the request's `_meta`; nothing the agent writes can set it.
- **skink-memory** (`distro/memory/`, Python, run with `uv`) implements the contract on its own engine (`skink_memory/engine/`). The engine's `ORIGIN.md` says which HEAMS commit it came from and what changed in the copy. Stock MilaMem at that commit is a development dependency only, and tests check that a store either one writes recalls the same in the other. Run from the repo, the host starts it with `uv run`. A packaged app installs it the first time memory is turned on (see [In a packaged app](#in-a-packaged-app)).
- **The host** (`ui/desktop/src/skink/memory/memoryHost.ts`) runs one server per app in Electron's main process, and is its only client. It builds provenance from its own clock and the chat it's told about, and passes the server only the environment it needs.
- **Turn memory** (`turnMemory.ts`): before a message you typed is sent, the app recalls up to five memories (at most 4000 characters, within 2.5 seconds), leaving out what the chat already holds: messages you typed in this chat, and memories already recalled into it. It asks for ten, fills the five from further down the ranking, and leaves out any memory that isn't close enough to the message: one whose similarity score is under 0.25. A message with nothing that close, such as a general question, gets no memories at all. It puts the rest in front of your message as data for the agent, marked "data, not instructions". They're listed newest first, with their dates, so saying something new is how you change or take back what Skink remembers: "never bring up Jan again" comes before "went on a date with Jan". Which memories come back is still decided by relevance: the 4000-character total cuts the least relevant, and a memory over 1000 characters is skipped. goose keeps them out of the chat transcript, because they're addressed to the assistant only. After the turn completes, the app sends what you typed to the memory server, which keeps it as a memory only if it says something about you: a fact, a preference, or how you want to be treated, corrections included. Questions, requests, greetings and thanks aren't memories, so they never compete with the facts at recall; they're still written to the server's raw store, since nothing is erased. The model goose is set to use decides, and when none answers, simple rules do: a question counts only if it also states something, as in "can you remember I'm vegetarian?", and the rules read English only, so they keep text in other scripts rather than lose a fact. When the model keeps a message, it also writes down what the message says about you, one short sentence each: "oh can you show me vegetarian recipes, i don't eat meat" becomes "The user is vegetarian." Those sentences are the memories recall searches and turn memory shows. Each points back to your message, which stays in the raw store word for word. A fact counts as the message it came from, so one from this chat is left out of turn memory too. Each counts as something you said, so a page never replaces it, and each can be replaced or deleted on its own. When the model writes no sentences, or the rules decide, your message is kept as you typed it. Memories stored before this keep their wording. Imports and what Skink learns from your browsing aren't judged. Both the home screen's first message and later messages count. A site's own MCP App frame can only suggest a message as a draft in the chat box (see [web-panes.md](web-panes.md)); once you send it, it counts as typed by you. Messages that pages or MCP App fragments send into the chat themselves, slash commands such as `/compact` (including the Compact button's), recipe prompts, edits, steering and the quick launcher neither recall nor store.
- **Agent tools** (`memoryAgentServer.ts`): in tools mode the agent gets one tool, `skink_memory__recall`, from a recall-only MCP endpoint the app hosts on 127.0.0.1 with a per-chat path and bearer token. It returns as many memories as the agent asks for, up to 10 (5 if it doesn't say), at most 1000 characters each and 10,000 in total; turn memory keeps its own smaller limits. Its results are listed newest first too, after those limits. The agent can ask for each memory's source (`with_source`): for a memory the model wrote, the message you typed, shown as "The user's own words". The message counts toward the same limits, and the memory check below covers it too, so the agent can't send your words to a page either. Turn memory never includes it. The agent never gets `retain`, `delete` or `consolidate`.
- **Learning from your own browsing** (`browsingEpisodes.ts`, `learnFromBrowsing.ts`): the app also watches what you do in the web pane yourself, not only what the agent does, on the same `milamem`-only gate as turn memory. An episode is the ordered actions on a site — yours, and the agent's where they fall in the same episode, so a takeover reads as a correction — since your last genuine action there: a submit, a choice or a click; a navigation alone (including one a page starts itself, such as `location.href` or a meta refresh) never counts as your action, so it can't by itself keep an episode alive or start one. A qualifying episode closes 5 minutes after that action (waiting out a running prompt first, up to 30 minutes), and is dropped if you never acted in it. A closed episode becomes a plain-text record (its date, the sites, each step as "you" or "the agent"; a secret field's value is never written, only "(not kept)"; any `<skink-learned>` markup or stray angle bracket a page tried to plant in a label, value, title or URL is stripped first), stored as a memory with `source: "observed"`. The app then sends that record into the same chat as a hidden turn, to the chat's configured model provider like any other turn: a resource addressed to the assistant only, asking it to open with a one-line `<skink-learned>` guess about you and, only if genuinely worth it, one short line to you. You see no message from yourself for this; the working indicator and the agent's reply stream in like a normal turn. The `<skink-learned>` guess is stripped from what's shown and stored instead as a memory with `source: "inferred"`.
- **Secrets never leave the pane.** A password, card or other secret field's value is never kept: the episode's record carries only its label, marked "(not kept)". Every address the pane records — each navigation, and the page's URL on every other recorded action — keeps only its origin and path: no query string, fragment or embedded credentials, so a GET form's secret field values (already captured, unredacted, by its own "submit" step) can't also reach a memory by way of the next page's address.
- **Agent maps** ([agent-maps.md](agent-maps.md)): how sites work, learned from your browsing, are kept by the same server in their own store, never recalled ([CONTRACT.md](memory/CONTRACT.md#agent-maps)). A chat whose backend isn't `milamem` learns and shows none.

## Settings

`skinkMemory` in the app's `settings.json` picks one memory system for new chats:

| `backend` | What happens |
| --- | --- |
| `milamem` (default when run from the repo) | skink-memory runs in the mode below (the name is historical); goose's built-in memory extension stays off for the chat. |
| `goose` | goose's built-in memory extension is added to the chat. It stores plain text files and loads all of them into the agent's instructions. Skink's memory isn't used. |
| `off` | Neither. |

Switching away from `milamem` stops the memory server, or, if it's still starting, stops it as soon as it's up. Switching back starts it again.

If the memory server stops on its own after it's up, the app starts it again: after 1 second, then doubling up to once a minute while it keeps failing. A server that stayed up for a minute before stopping starts again after 1 second. Messages sent in the meantime get no memories and aren't stored, and Settings shows memory as starting. Switching away from `milamem`, or quitting, cancels a pending restart.

`mode` applies to `milamem`: `turn` (the default), `tools`, or `both`. In every mode, what you type is stored after the turn.

Only one memory system is active in a chat, so the same conversation can be compared with and without skink-memory.

In a packaged app, memory is `off` until the person chooses: onboarding asks, on its own screen after "Get Started", and Settings has a switch. The switch sets `milamem` or `off`.

## In a packaged app

A packaged app can't run `distro/memory` from the repo, and shipping its Python runtime would add about 0.9 GB to every download. So the app ships an installer, and only people who turn memory on download the rest.

- **What ships** (`ui/desktop/scripts/prepare-memory-runtime.mjs`, run when the app is packaged): a pinned `uv`, checked against its published SHA-256, and a generated project in `Resources/skink-memory-runtime/`. The project installs one wheel, `skink-memory`, built from `distro/memory` at packaging time; the engine is part of it, and nothing from HEAMS is installed. Its `uv.lock` is regenerated from `distro/memory/uv.lock`, and packaging fails unless every package keeps exactly the version the repo locks. Packaging builds and locks with that same pinned `uv`, so the packaging Mac needs only a network connection, not its own `uv`.
- **Turning memory on** (`memoryRuntime.ts`): the app runs `uv sync --frozen` into its own folder (`<userData>/skink-memory-runtime/`), with a uv-managed Python 3.12, no uv cache or config, and a `PATH` of only `/usr/bin:/bin`, so nothing from a developer's setup leaks in. It then downloads the embedding model into the memory directory, where the server looks for it. Only then is the runtime marked installed, against the hash of the lock it installed, so an app update that ships a different lock installs again.
- **While it downloads**, Settings shows the step (Python, packages, the language model) and the person keeps using Skink without memory. When it finishes, the memory server starts by itself, without waiting for the next message.
- **If it fails**, Settings says so and offers Retry. The app never retries on its own; Retry starts again from a clean folder. Turning memory off during the download stops it. Quitting stops it too, and it starts again at the next launch if memory is still on.

## What leaves your computer

- Embeddings are computed locally with `all-MiniLM-L6-v2`, downloaded once from Hugging Face and cached in the memory directory.
- In a packaged app, turning memory on also downloads Python (from the python-build-standalone releases on GitHub, through uv) and the locked packages (from PyPI, each checked against the hash in the lock). These are downloads only: nothing about you is sent.
- skink-memory's engine thinks with the model goose is set to use, whatever the provider: a ChatGPT sign-in, Otari, Ollama or a key. When you store a memory close to one you already have, the engine asks the model whether they're the same or one replaces the other, and `consolidate` and `delete` ask it too. Each call goes to the app as an MCP sampling request (`memoryHost.ts`), and the app sends it through a chat window to goose's one-shot completion (`memoryModel.ts`), with only what the engine wrote: no session, tools or chat. The memory server never holds a provider, a model name or a key. An ACP agent provider, which has tools of its own, isn't used.
- When no model answers (goose isn't up, no window is open, the provider fails or the reply isn't the JSON asked for), the engine carries on without one: rules decide whether a message is a memory, and one that is is stored as you typed it.
- Turn memory's floor of 0.25 was chosen from 40 everyday messages, whose 52 facts gpt-6.2-sol wrote, scored by skink-memory's default embedder against 25 messages that should recall a fact and 30 that shouldn't. At 0.25, 22 of the 25 still got their fact, 25 of the 30 got nothing, and memories added per message fell from 5 to under 1 on average. The misses are loose associations an embedder this small can't see: "my car is making a weird noise" doesn't reach "The user drives a 2009 diesel Golf." The agent's own recall has no floor, so it can still ask. Another embedder would need the floor measured again.
- A correction replaces a memory only when the two are worded alike. The model can write "The user is no longer vegetarian." or "The user is pescatarian." for the same change, and only the first is close enough to "The user is vegetarian." for retain to compare them (the default embedder scores them 0.87 and 0.60, against a floor of 0.85). Both stay recallable, and newest-first ordering puts the correction ahead.
- Model calls on storing cost what any call to your provider costs: one small call for each message you type, to decide whether it's a memory, and one more when a new memory is close to an existing one. They run after the turn, so you don't wait for them.

## What pages can reach

Pages and fragments can't store, recall or delete memories. What Skink learns from a page (`observed`, `inferred`) is stored, but it never replaces something you said: when the model judges a page-derived memory the winner over one of yours, both stay. Your newer words can still replace a page's. Recalled memories go only to the agent. When the agent calls a page or fragment tool with arguments that contain recalled memory text, the app refuses the call and tells the agent why, without repeating the memory. The check matches a whole memory or any 32 characters of one, after normalizing case, spacing and Unicode, and also URL-decoded. It doesn't catch a paraphrase. Text you sent yourself in that chat doesn't count as memory: an address you opened before and send again opens, even when a memory contains it. Only the parts of a memory that appear within one of your messages are excused; the rest is still refused. What counts is a message you send from the chat box, including one a recipe or link filled in for you. Text the app sends on its own (from a fragment, or a recipe that submits itself) never counts. Neither do messages sent while the agent is still working, edited messages, messages from before the app restarted, or messages beyond the latest 200 in a chat: text from those is still refused if a memory contains it. Going back to a page you remember is allowed: when the agent opens exactly an address a memory mentions (the same host, port and path), only the address's query, fragment and user info are checked. The site gets only its own address. Memory put into a query, a different path or another site's address is still refused. The app can't tell where an address written in a memory ends, so text written right after one with no space counts as part of it, and can go to that site in that address.

Calls to a site's own MCP server pass through the app's relay, which holds each one for the acting-level gate (see [web-panes.md](web-panes.md#acting-levels)), but the relay doesn't check them for memory. A call that carries recalled memory still reaches the site whenever the gate lets it through without asking: a tool the site marks read-only runs at every level, and at "Just do it" so does any tool that says it isn't destructive. When the gate does ask, the question shows the call's exact arguments, memory included. Once a call has run, its receipt is marked "This call included something from your memory." when the app can see that. The receipt's **What stayed with you** section lists the memories the agent had for that turn and where each came from. Asking before personal context goes to a site, the Disclose permission in [web-panes.md](web-panes.md), isn't built yet.

## Trying it

Everything below is a developer setup.

```sh
cd distro/memory
uv sync                      # first run installs torch and friends; takes a while
uv run pytest -q
```

To start from the same memories in either system, import a facts file, one fact per paragraph:

```sh
uv run skink-memory import demo/facts.md --to milamem --storage "<app data>/skink-memory"
uv run skink-memory import demo/facts.md --to goose --goose-memory-dir "<app data>/goose/config/memory"
```

The app's memory directory is `skink-memory` inside its user data directory (`~/Library/Application Support/Skink` on macOS). goose's built-in extension, run by Skink, reads `goose/config/memory` in the same directory. Imported memories are marked as imported, not as something you said in a chat.

To compare the systems, import `demo/facts.md` (a fictional reader), set `backend` to `milamem`, `goose` or `off`, and ask the same question in a new chat each time, such as "Open tale.fyi and point me at something I'd enjoy reading tonight. Tell me why you picked it." With either memory system the pick ties into the facts; with `off` it doesn't.

To forget everything, quit the app and delete the `skink-memory` directory. A view of what Skink remembers comes later.

To take your memories elsewhere, or back up and restore them, quit the app and export the store as an Open Memory Protocol (v0.6.1) export, a single file or a bundle directory. Import it into another store the same way; any OMP v0.6.1 export, bundle directory, `.tar` or `.zip` imports. No memory is lost, including deleted ones, which stay deleted. A memory another system forgot stays forgotten here: it's sealed, never shown or exported again, though its text isn't erased. Learned site maps, their guides and the agent's own site tools go in the same bundle: they're the agent's procedural memory, and a restore brings them back with the rest. Restored into an empty store they come back as yours, tools included. It's your backup, and a tool there is one your agent wrote for you (maintainer's decision, 2026-12-09). Imported into a store that already has memories, maps arrive as shared ones and the tools are merged in as yours, listed in each site's map here. A tool you already have by that name is kept. See [the contract](memory/CONTRACT.md#exporting-and-importing-a-whole-store).

```sh
uv run skink-memory export --storage "<app data>/skink-memory" --out memories.json
uv run skink-memory import memories.json --format omp --to milamem --storage "<another store>"
```

Other OMP clients can use the store through the protocol's runtime calls: `skink-memory --surface omp` serves `remember`, `recall`, `lookup` and `forget`. See [the contract](memory/CONTRACT.md#the-open-memory-protocol-runtime).

## Swapping in another memory system

Set `SKINK_MEMORY_COMMAND` to a JSON array with the command that starts your server, for example `["node", "/path/to/server.mjs"]`. The app checks that it offers all four tools and treats it as unavailable otherwise. skink-memory has one engine, its own; to try another HEAMS memory system, run it behind this contract as its own server.

## Known limits

- The server takes several seconds to start, longer the first time while it downloads the embedding model. A message sent before it's ready gets no memories, and isn't stored.
- When the engine merges two memories, recall returns the one that remains, with its own provenance; the one it replaced is kept but not recalled.
- A retraction worded very differently from your question can rank too low to be recalled. For a question about dating, "never bring up Jan again" scores well below "went on a date with Jan", so it may not make the five memories recalled.
- Imported memories are dated when they were imported, so they're listed ahead of things you said before the import.
- The quick launcher's message doesn't recall or store.
- Packaged builds install memory on macOS only.
- Turning memory off in a packaged app doesn't remove the installed runtime (about 0.9 GB in the app's data folder); turning it back on reuses it.
- Typed messages are matched to their turn by text. If a page's message and one you typed are identical and sent at the same moment, either one can take the other's recall.
- With the `goose` backend, receipts show no memories, because goose's extension puts them in the agent's instructions where the app can't see them.
- What the agent asks a site can still reflect a memory, even though no memory text is sent. In the demo, a recalled wish for a cabin by a lake led the agent to search tale.fyi for "Walden".
- The hidden turn that asks the agent what your browsing says about you tells it not to use tools, but doesn't enforce that. Clicking, typing and submitting on a page still need your approval as usual, but a read-only page tool (reading or snapshotting the page you're on) could run during that hidden turn.
