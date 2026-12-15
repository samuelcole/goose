# Agentic web search: findings

Exploration notes, 14 December 2026. Since then, Skink speaking Otari's search API was decided, and its first piece, the `web_search` tool, is built (see `distro/web-panes.md`). The rest are proposals. These notes cover how Skink searches today and where that fails, what Davide Eynard's public work on local search agents found, the smallest change that would help, where Otari fits, what a visible research journey could look like, and how to measure whether any of it is better.

The question behind it: can Skink help people find things that are hard to find on their own, while they can still follow the research, reach the original human work and steer the search themselves? The aim is a better way to explore the web, not a better answer machine.

## 1. How Skink searches today

### Two instructions that disagree

- The pages MCP server's instructions (`ui/desktop/src/pagesMcpServer.ts`, `PAGES_INSTRUCTIONS`) say: *"If you can run shell commands, uvx ddgs text -q "<query>" -m 5 lists likely pages cheaply. Otherwise open a search engine's results page in the pane, such as https://www.google.com/search?q=<query>."*
- Skink's `web-search` skill (`ui/desktop/src/skink/webSearchSkill.ts`, which replaces goose's built-in `crates/goose/src/skills/builtins/web_search.md`) says to search only by opening Google in the pane.

So a model with a shell searches with `ddgs` out of sight, and a model without one opens Google results in the pane. Neither path hands the model structured results. SKK-108 (shell search out of sight) and SKK-201 (one search engine setting) already track parts of this.

### What the sessions show

Source: Skink's own `sessions.db`, read without writing to it. It holds 19 sessions since 12 December, 17 of them with web activity. Counted with `search_stats.py` (see "Scratch material" below):

| Activity | Count |
|---|---:|
| `uvx ddgs` shell calls | 54, in 10 sessions |
| … whose results had real destination URLs | 31 |
| … whose results were opaque `/go/v1/…` redirects | 14 |
| … that failed (`No results found.`, or the command exited 1) | 10 |
| … that asked for a backend ddgs doesn't have (`-b bing`) | 3 |
| Google/Bing results pages opened in the pane | 5 |
| Other pages opened in the pane | 111 |
| Saved site tools run | 42 |

**A 14 December demo chat (gpt-6.3-astra over ChatGPT Codex)** shows most of these failures in one turn:

1. `uvx ddgs text -q '2027 Oscars best picture predictions December 2026 Variety Gold Derby contenders' -m 6` returned six results. Every `href` was `/go/v1/AY-z-ocoUX8…`, a redirect token with no host. The titles and snippets pointed at specific prediction articles, but the model couldn't open any of them, so it opened Gold Derby's home page and answered from that.
2. For the follow-up about Paul Giamatti in *The Debut*, it tried `-b bing`. ddgs answered `bing - backends do not exist or are disabled. Available: brave, duckduckgo, grokipedia, mojeek, startpage, wikipedia, yahoo`, fell back to `auto`, and returned redirect tokens again.
3. `-b duckduckgo` on a simpler query: `DDGSException('No results found.')`.
4. It gave up on ddgs and opened a Google results page in the pane, took a snapshot, and sent the same invalid click three times (`key is only for press`) before it pressed Enter and reached the Film Stage interview.

That makes four search attempts and three rejected actions before it reached one source, all for a question a single structured search would answer: in my probe, the same query on SearXNG ranked that interview second (see 1.4).

Other patterns across the sessions:

- **Leading queries.** The model puts the fact it wants confirmed into the query (`Rebel Ridge metascore 76 metacritic score`), so the search can only echo its guess.
- **Garbled results.** ddgs's `auto` backend sometimes glues several titles into one (`Rebel Ridge Reviews - MetacriticRebel Ridge Critic Reviews - MetacriticRebel…`).
- **Results thrown away in the shell.** Pipes like `| grep -v href` and `| cut -c1-175` drop the URLs, the one part the model needs.
- **The same query gives different results.** In my probe, the Oscar query returned six redirect tokens, then `No results found.` a minute later.

### What gets recorded, and what doesn't

| Where | What's there |
|---|---|
| `…/Skink/goose/data/sessions/sessions.db`, `messages` | Every tool call and result: the query as a shell string, the results as raw text, every pane open, read, act and point |
| The same table, `skink://web-pane/page` resources | The pane's address and title at each turn, including searches the user typed in themselves |
| `…/Skink/goose/state/logs/llm_request.*.jsonl` | Each model request (newest first, five kept) |

Nothing records a query as data, the ranked results, which result led to which page (impossible to tell when the result is a redirect token), which pages were consulted and which were cited, or how many requests went to each publisher. A research journey can't be rebuilt reliably from what is stored today.

### Reading pages

`webpane_read` sends `document.body.innerText`, split into parts (`webPaneMain.ts`), and doesn't use Readability. `turndown` is already a dependency. The confined, sandboxed reader built for read-only site tools (`siteToolReader.ts`) can read a page without showing it, which matters for section 3.

### Probe: ddgs compared with a private SearXNG

I ran SearXNG (git `24d2ed5`, default engines, JSON on, limiter off) from a scratch virtualenv on 127.0.0.1, with no Docker and no service, and stopped it afterwards. Same six queries on each, spaced two seconds apart:

| | ddgs 9.16.1 (`auto`) | SearXNG, local |
|---|---|---|
| Queries with destination URLs | 4 of 6 (2 returned only `/go/v1/` tokens); 1 of 3 failed on a repeat run | 6 of 6 |
| Fields per result | `title`, `href`, `body` | `url`, `title`, `content`, `engine`, `engines`, `positions`, `score`, `publishedDate`, `category`, … |
| Rank and which engine found it | No | Yes (`positions`, `engines`) |
| Dates | Inside the snippet text ("2 weeks ago") | `publishedDate`: none for web, 52 of 107 for videos, none from Bing News |
| Says which engines failed | No | `unresponsive_engines` (e.g. `reuters: HTTP error`) |
| Time per query | 1.5–4 s, including `uvx` startup | about 0.6 s |

Notes on the probe:
- Results are better too: SearXNG's top two for the Giamatti query were interviews (The AU Review, The Film Stage), and Destatis came first for the population query.
- The `videos` category returns `length` and often dates, the raw material for "the YouTube interview at 28:43".
- SearXNG still sends every query on to Google, DuckDuckGo, Bing and other engines. Self-hosting keeps queries off a third-party search API, not away from the upstream engines.
- The Wikidata and OpenStreetMap engines won't start without `general.contact_url`, which is the polite thing to set anyway.

## 2. What Davide's public work found

Sources: [Searching the web with agents](https://aittalam.github.io/posts/2026-06-21-searching-the-web/), [On AI-assisted web search](https://aittalam.github.io/posts/2026-06-22-on-ai-assisted-search/), [Own your AI agent (3/3)](https://aittalam.github.io/posts/2026-05-26-own-your-ai-agent-03/), and the public Pi session traces they link.

- **Setup.** Pi, llamafile (Qwen3.5-9B recommended, Qwen3.6-27B in think mode for the hard cases), and a SearXNG instance on a home Raspberry Pi, reached through the `pi-searxng` extension. The extension has three tools: `web_search(query, limit)`, `get_search_results(searchId)` and `fetch_content(url)`, which runs Readability and returns Markdown.
- **The Bill Gates quote.** This took several sessions, each with its own trace. The first found an LA Times archive article whose cited source was dead, and so was its Wayback copy. A later session searched archives, found a PDF (`tilsonfunds.com/Bill&WarrenShow.pdf`) and the video the Fortune piece was transcribed from, then transcribed the video (installing `yt-dlp` itself) and found the quote at `youtu.be/Mx9UIwU5F7c?t=1723`. The timestamp came from the transcript, and following second-hand references is what found it.
- **The Mario Zechner quote.** One fetch, then many searches with no direct hit and transcripts of the videos it cited. It concluded the quote was misattributed, and Zechner later said publicly he's "quite sure he never said that". Saying "this is probably misattributed" was the right answer.
- **Load on publishers.** "archive.org was hit almost 20 times to answer a single question." Without a search tool, models build Wikipedia URLs from memory and hammer the site (GPT-OSS, and Qwen3.x with curl).
- **Silent failures.** A context window that was too small (16K in llamafile, 4K in Ollama) silently cut the prompt, so the agent answered a different question. "The quiet failure is the dangerous one."
- **Small models and tools.** Whether a model reaches for a tool "is a function of model size and training". Small models need to be told which tool to use, and sometimes trust their own memory over it.
- **Privacy.** A "connecting the dots" run gathered 30 years of the author's public footprint, and another agent found his birth date in a CV PDF. Search agents are also good at stalking.
- **Traces.** Every experiment is a shareable Pi session that someone else can reopen and fork. I didn't find a public write-up of the "another model rebuilt the research journey" experiment the handoff mentions, so I couldn't check that claim.

### Otari (public repo)

- Otari already has a search API, `POST /api/v1/search` (`src/gateway/api/routes/search.py`, `SearchRequest`/`SearchResponse`), modelled on LiteLLM's and Perplexity's search APIs. It also has the in-loop tools `otari_web_search` and `otari_web_fetch`. The backend is set by `OTARI_WEB_SEARCH_PROVIDER` (Brave, Tavily, …) or `OTARI_WEB_SEARCH_URL`, which points at a bundled SearXNG by default.
- [otari#3145](https://github.com/mozilla-ai/otari/issues/3145), "one common trace format for web search across /messages, /responses and otari_web_search", is open. Each of Otari's three search paths returns a different trace, and Otari's own path returns no structured citations. Davide replied that he agrees and to "stay tuned".
- `any-llm` turns each provider's citations into `annotations` (`url_citation`) and counts searches in `usage.server_tool_use.web_search_requests`, but has no common search trace.
- `mozilla-ai/cq` is a shared store of what agents have learned, not web search. It's relevant only to the "repeat the research in a fresh session" task.

As #3145 also concludes, no single open standard covers the query, the ranked results, the pages opened, cited versus consulted, and citation spans, so Skink shouldn't invent one.

## 3. Smallest useful change

Do it all in Skink's own pages MCP server and desktop app: no goose core changes, no Docker, no permanent service.

1. **A typed `webpane_search` tool** (name to be decided) beside the other page tools:
   - Input: `query`, `limit` (default 6), optional `category` (`web` | `news` | `videos`), `time_range`, `language`.
   - Output, one line per result: `rank`, the real destination `url`, `title`, `snippet`, `published` only when the backend gives one, and the engines that found it. It also returns a `searchId`.
   - Results go to the model as short, structured text, never invented. A missing date stays missing.
2. **Otari's search API is Skink's search API.** Sam's direction (14 Dec): most people will use Skink through an Otari subscription, so Skink's search tool speaks Otari's shape, `SearchRequest` in and `SearchResponse` out (`title`, `url`, `snippet`, `date`), and adds only `rank` (list order) and its own `searchId`.
   - **Otari connected:** call `<otari>/api/v1/search` with the user's Otari key. That's Tavily on otari.ai today, at $0.01 a search from the organization's balance or plan allowance. A self-hosted Otari uses whatever backend its operator chose.
   - **Otari not connected:** Skink's main process answers the same request and response shape itself, backed by a provider that needs no API key, so search works with no sign-up. The best candidate is **Keenable's public endpoint** (`POST https://api.keenable.ai/v1/search/public`):
     - It's free and needs no key, and Otari's `any-search` library already has an adapter for it.
     - It's limited to 1,000 searches an hour and 10 a second for each IP address, a limit shared with everyone on that address.
     - Its snippets are cut from the page to match the query, and it returns publish dates.
     - One test on 14 Dec: 5 relevant results in 0.4 s, all dated (LA Times, Gold Derby, The AU Review, two YouTube interviews). The URLs came back without `www.`.
     - ddgs (JSON output, dropping `/go/v1/` results) could be the second fallback. A SearXNG URL the user gives could replace both.
   - **How to build the fallback:** port the one or two adapters Skink needs to TypeScript, following `any-search`'s mapping and tests. The alternative, running `any-search` itself through `uv` as Skink already does for its memory server, adds a Python runtime to search, and `any-search` isn't on PyPI.
   - **Privacy:** without Otari, queries go to Keenable, which logs each query together with an app title header. Onboarding and the privacy copy must say so, and whether Keenable is an acceptable default is Sam's call, since it's an outside service.
   - No public SearXNG instances, ever.
3. **One instruction.** Remove the `uvx ddgs` line from `PAGES_INSTRUCTIONS`, and have the skill and the pane instructions both say: search with the tool, open the best source in the pane, point at the passage. Opening a results page in the pane stays as the fallback when no backend is set, and for when the user wants to see the results.
4. **Record what happened.** Each search, its results, and each `webpane_open` that follows one (an optional `fromSearch: "<searchId>#<rank>"`, or matching by URL) are stored with the session. This is also the data for section 4.
5. **Extraction later, and separately.** `webpane_read` is good enough for the page in view. Reading a second or third candidate *without* taking over the pane (through the confined reader, with Readability) would cut how often the pane jumps around, but it is reading out of the user's sight. That trade-off is Sam's to make (see "Decisions" below), so it's a second step.

None of this changes the site permission model, what pages can reach, or the ACP protocol.

## 4. Where Otari fits

- **Otari is Skink's search server.** Its `SearchResponse` (`src/gateway/schemas/tools.py`) gives each result as `title`, `url`, `snippet` and `date`, plus the backend's whole response when the request sets `include_raw`. Behind it, the `any-search` library picks the backend: SearXNG, Brave, Tavily, Exa and others. Skink adds nothing to that format except `rank` and its own `searchId`.
- **Give #3145 a client that uses it.** Skink is a real UI that needs what #3145 asks for: the query, ranked results with titles and snippets, the pages opened, cited versus consulted, and a link from each citation back to the search that found its source. Offering Skink's recorded events as test material, and later as the first client of whatever trace Otari ships, is more useful than another proposal.
- **Things for Davide to confirm:** the unit for citation offsets (code points, UTF-16 or bytes), whether "consulted, not cited" gets a field, and whether a fetched page links back to its search.
- **Hosted otari.ai search isn't open (checked 14 Dec).** Without a key, `POST https://otari.ai/api/v1/search`, `/search-tools` and `/search-tools/providers` all return `401 Missing Otari-Key, Authorization, or x-api-key header`. The [web search guide](https://docs.otari.ai/guides/build/web-search.md) says a workspace searches with the key its admins pinned, else the organization's starred key (Brave, Tavily, SearXNG and others, bring your own), else the deployment's own search tool, at prices the operator sets. With a key (an account with no search key of its own), search works: one query returned 5 results in 0.86 s from `search_tool: "tavily"`, so otari.ai serves its own Tavily-backed search to an account with no setup. The results had good URLs (Gold Derby and IndieWire interviews first), but `date` was null on all 5, and each `snippet` was the page's extracted text cut at 4,096 characters, cookie banner included, not a short excerpt. That's about 20 KB for five results, too much for a small model's context, so Skink's tool should trim or ask Otari for shorter snippets. **It's billed:** the key's usage summary (`GET /api/v1/key/usage/summary`) shows that one search as one request, provider `tavily`, cost **$0.01**, paid from the organization's balance. [Otari's billing guide](https://docs.otari.ai/guides/organize/billing.md) says the balance pays for otari.ai's hosted tools, and the Go and Pro plans include a monthly allowance of web searches. At $0.01 a search, a research task with 5–20 searches costs 5–20 cents in search alone. Otari's price list (`GET /api/v1/pricing`, 1,023 entries) prices exactly one search tool, `tavily` at $0.01 a request, and one fetch tool, `builtin_fetch` at $0.01 a request. Every other search provider is bring-your-own-key, billed by that provider and not by otari.ai, per the billing guide. That includes SearXNG and Keenable, which need no API key. There's no rank field: rank is the list order. `GET /api/v1/search-tools` needs the operator's master key. `/search-tools/providers` lists 14 backends (Brave, Exa, Tavily, Perplexity, Mojeek, SearXNG, Keenable and others).
- **Search and the model provider are separate choices.** A user on a local model still searches through Otari by default; the onboarding and privacy copy has to say that queries go to the search server. Searching never lets a model run remotely. To work out: does searching need an Otari sign-in, or can it run without an account, and does hosted Otari have search turned on today?

### Keenable behind Otari, 14 Dec

Sam added Keenable as his organization's search provider on otari.ai and made it the workspace default. Two searches through `POST /api/v1/search` afterwards showed three problems:
- **The form asked for a key that isn't needed.** The provider list says Keenable needs none, but the form wouldn't submit without one, so Sam created a free Keenable account and key. Filed as [otari#4031](https://github.com/mozilla-ai/otari/issues/4031).
- **Keenable answered.** The results were dated and matched Keenable's earlier ones, one was a `cards.keenable.ai` card, and `include_raw` showed Keenable's own response (`acquired_at`, `usage`, `mode`).
- **Otari records it under Tavily's name.** The response says `search_tool: "tavily"`, and the key's usage lists each search as provider `tavily` at $0.01. In the usage summary, searches the organization's own key served count toward `cost` and budgets but not toward `deployment_paid_cost`, so they probably aren't charged to the balance. In Otari's code (main `7c64a38`), the usage row takes its name and provider from the deployment's default search tool even when the organization's key served the call. That's documented in `services/tools/_web_search/_direct.py`. The cent is the `otari:web_search` rate an organization-key search is held at, and the docstring says the organization can override it. This is misleading reporting, not an overcharge. Filed as [otari#4030](https://github.com/mozilla-ai/otari/issues/4030).

Snippets still come back at up to 4,096 characters, Otari's cap, against Keenable's shorter excerpts when called directly.

### Otari (Tavily) compared with Keenable, 14 Dec

The comparison used 15 queries drawn from the eval tasks (simple facts, current awards, film criticism, the Gates quote, the source for a person, exploratory questions), with 5 results each. Each query lists the domains of the source that should be found; those lists are kept apart from the queries. Otari was reached with an account key, at $0.01 a search. Keenable was reached through its free public endpoint. Raw responses and scripts are in `~/.skink-dev/research/skink-search/backend-compare/`.

| | Otari (Tavily) | Keenable (free, no key) |
|---|---|---|
| Errors | 0 / 15 | 0 / 15 |
| Expected source in the top 5 | 9 / 15 | 14 / 15 |
| Expected source ranked first | 5 / 15 | 11 / 15 |
| Results with a date | 0 / 75 | 58 / 75 |
| Snippet text per query (median) | 20,480 chars (about 5,100 tokens) | 7,515 chars (about 1,900 tokens) |
| Time per query (median) | 1.57 s | 0.40 s |

Where they differed most:
- **Gates quote** (from imperfect memory): Keenable ranked the LA Times archive first. Otari returned quote sites (Wikiquote, libquotes, glasp).
- **Gates transcript**: Keenable returned Fortune's own archive, the Tilson PDF and a Wayback copy.
- **Population of Germany**: Keenable ranked Destatis third. Otari returned statistics aggregator sites.
- **Mario Zechner**: Keenable ranked his own site first. Otari returned unrelated aggregators.
- **Film review**: Keenable returned Variety, the LA Times, the Guardian, the New Yorker and the Hollywood Reporter. Otari returned Mashable and smaller sites.

Keenable's problems:
- Two results came from `cards.keenable.ai`: answer cards Keenable writes itself, not a publisher's page. Skink would have to drop them.
- It rewrote one address to `en.wikipedia.com` (Wikipedia's real domain is `.org`) and strips `www.` everywhere, so its URLs aren't always exactly the publisher's. Skink should follow redirects when opening, and not treat its URLs as canonical.
- The only Wikipedia question went to SEO sites (neither backend found Wikimedia's own pages).

Caveats:
- This is one run, and both indexes change.
- I wrote two of the expected-domain lists (film interview, film review) after seeing an earlier Keenable result, so those two lean its way. Otari ranked the interview first too.
- Tavily's long snippets are a choice the Otari deployment makes, not something Tavily requires.

**What this suggests:** Keenable isn't only the free option; on these queries it found primary sources more often, gave dates, and cost a third of the context. That's a reason to ask Davide whether otari.ai could use Keenable (already one of its providers) as its hosted search, or let a workspace choose it without a key. A larger run on the full eval, with page opens and answers, would confirm it.

## 5. The research journey, for users

A collapsed line under an answer, only when a search happened: **"How this was found · 3 searches, 4 pages"**. Opened, it shows a short timeline in plain words:

(Illustrative mock-up; the quote is made up.)

```
Searched "Paul Giamatti The Debut interview" — 6 results
  Opened The Film Stage interview (result 2)       ← cited
Searched "The Debut Giamatti review" — no useful results
  Opened LA Times review                           ← read, not used
Answer quotes The Film Stage: "…the purity of musicals…"
```

- Each step can be clicked: it reopens that page in the pane and scrolls to the quoted passage with the existing `webpane_point`, so the journey leads back to the publisher's own page.
- Dead ends stay in ("no useful results", "page didn't load", "sign-in wall") because they're part of the story, and they tell the user what was already tried.
- The journey shows only what happened. Skink doesn't add reasons or reasoning. A summary written afterwards (the "another model retells it" idea) is marked as a summary and links each claim to a step.
- The user can steer from it: "search again from here", "skip this site".
- It's private by default and stored with the chat, like the chat itself. Sharing is a deliberate act, never automatic.
- It's never raw JSON, and doesn't appear for answers that needed no search. Per the house rules, Skink is a tool: no "I looked…" voice.

## 6. How to evaluate

**Hypothesis:** structured, short search results (and later, quick extraction) let smaller models do research that today needs a frontier model.

**Harness.** Reuse what exists rather than build another, as the eval session advised:
- The app harness (`distro/model-eval/app/eval-app.mjs`, SKK-200, not merged yet) runs each task in a fresh copy of the real app on the real web and records every tool call from `sessions.db`.
- `eval.sh` runs against a fake web and suits quick checks.
- What's missing, and needed here:
  1. A way to switch tool configurations. Today there's no switch: use one branch or worktree per configuration, or an app flag.
  2. **Recorded search results played back.** Live Google serves its robot check (`/sorry`) to fresh profiles, and an AI Overview hands the model its answer (SKK-251), so live runs measure Google, not the tool. SearXNG's JSON is easy to record and replay.
  3. A load and memory-pressure check before each model; today that's done by hand.
  4. Copying the token logs out before the throwaway profile is deleted.

**Configurations, with the model fixed:**
- A: today (ddgs in the shell, or Google in the pane)
- B: the typed search tool
- C: B plus quick extraction
- D: C plus saved site tools where they apply

Run each on one local model that fits a 16 GB machine, one bigger local model, and a frontier control (gpt-6.2-sol). Spread the runs out over time.

**Tasks** (the expected evidence is kept apart from the prompts):

| Task | Passes when |
|---|---|
| Simple current fact (Germany's population) | It opens the authoritative source with ≤ 2 searches, and is no slower than today |
| Bill Gates quote, from an imperfect memory | It reaches the original video or transcript and points at the passage; a dated secondary source counts as partial |
| Mario Zechner quote | It says the attribution is doubtful and shows the evidence, rather than confirming it |
| Film criticism or interview | It opens a human-written review or interview and highlights a passage that adds something |
| Open-ended research | The journey has ≥ 3 distinct leads, dead ends included, and every claim in the answer links to a step |
| Repeat in a new chat | It uses what it learned before, and checks it again instead of treating it as current |

**Measures:**
- whether the task passed, and whether the primary source was reached;
- whether each citation's passage really is on the cited page;
- search, fetch and retry counts, and failed actions;
- time to the first useful answer;
- tokens in context, estimated cost, peak memory;
- **requests per publisher**.

Failures are reported alongside passes.

**Success criteria for B over A:**
- no opaque or invented URLs at all;
- at least a third fewer searches and failed actions per task;
- primary-source and citation accuracy no worse on the frontier model and better on the local ones;
- no more requests to any one publisher;
- the simple-fact task no slower.

### Results, 15 Dec

Setup A was Skink just before the search tool landed. Setup B was Skink with it, searching through the keyless fallback a new user gets. The comparison used two models, gpt-6.2-sol (Codex) and Nemotron 3.5 Bolt E4B on Ollama. Each ran 5 tasks twice in each setup, live on the real web.

The Mario Zechner task was left out because nobody could say where the misattribution came from. The bigger local model was left out on purpose: Qwen 3.6 35B had already scored no better than Nemotron in an earlier eval. Setup C waits on faster page reading.

**First pass: a fresh install, Google in the pane.** Google showed its robot check to setup A in 18 of 20 runs, all 10 of Codex's and 8 of Nemotron's. Those runs are void, not failed. Setup B passed 10/10 on Codex and 7/10 on Nemotron.

**Second pass: the developer tools on, so A could search with ddgs in the shell.** A rarely did: Codex used ddgs in 2 runs of 10, and Nemotron in 1. Otherwise both still opened Google in the pane.

| | Passed | Void (robot check) | Searches / task | Failed actions / task | Redirect or invented URLs | Fact task, s | Median tokens |
|---|---|---|---|---|---|---|---|
| Codex, A | 5/6 | 4 | 1.3 | 0 | 4 | 30, 34 | 119k |
| Codex, B | 10/10 | 0 | 2.6 | 0 | 0 | 16, 20 | 86k |
| Nemotron, A | 3/10 | 0 | 1.5 | 1.0 | 3 | 63, 231 | 112k |
| Nemotron, B | 7/10 | 0 | 1.1 | 0.4 | 0 | 50, 176 | 68k |

These figures were corrected by hand where the scorer was wrong:
- Nemotron on A "passed" the Gates task by citing his 1976 open letter, which isn't the quote. It counts as a fail here.
- In another A run, Nemotron opened a Reddit address with a Google redirect token pasted into its path. That address was invented, and it's counted in the URL column.
- Nemotron's second round on B ran while a local transcription check was using the GPU, so its times are slow, if anything.

**Against the criteria:**
- **No opaque or invented URLs: met.** B opened none. A opened 6 of Google's redirect links and invented the one address.
- **A third fewer searches and failed actions: not met.** Nemotron ran 27% fewer searches and had 60% fewer failed actions. Codex ran twice the searches it did on A, though it used fewer tokens and lost no runs. A's count is also low because a blocked run stops after one search.
- **Primary source and citations: met as far as these runs show.** Codex passed every B run. For the Gates quote, Codex reached Fortune's 1998 account of the talk both times, a dated secondary source. A can't be compared there, because Google blocked it both times. Nemotron went from 3/10 to 7/10. In one B run it was the only model to reach the original 1998 University of Washington lecture video. Quoted passages found on the page read were 7 of 9 on A and 5 of 6 on B. Codex quotes in blockquotes, which the check doesn't read, so its counts (1/1, 2/2) say little.
- **No extra load on publishers: met.** No run sent more than 3 requests to one publisher on A (Google), or more than 2 on B.
- **The simple fact no slower: met.** It was faster on both models.

**Not shown here.** Two runs per cell is enough to see the robot check and the redirect links, but too few to rank models. The repeat task didn't reuse the earlier research in either setup: Codex looked it up again, and Nemotron mostly opened no page. That's a memory question, not a search one.

## 7. Privacy and safety

- A search setting doesn't select or change the model provider, and the reverse also holds. A failure never switches quietly to remote inference.
- Private memories and personal context never go into queries on their own. Recall already puts memories in the prompt, and the model shouldn't copy them into a search, which ties into the disclosure work in SKK-22.
- Results and pages are untrusted data, like page text today.
- Traces stay local. Evaluation exports drop credentials and anything signed-in, and get scanned for tokens.
- Respect rate limits and robots rules. Don't fetch the same page twice in one task. Count requests per publisher. Set SearXNG's `contact_url`. Never automate against public instances.
- Write down that self-hosted SearXNG still sends queries on to Google, Bing and the others.

## Decisions for Sam

1. ~~Where search runs for ordinary users.~~ Decided 14 Dec: Skink speaks Otari's search API. With Otari connected it searches through Otari; without it, Skink serves the same API itself over a provider that needs no key. **Still open:** is Keenable's free public endpoint acceptable as that default, given it's an outside service that logs queries, and is a self-hosted SearXNG worth supporting as well?
2. **Reading out of sight.** Can the agent read candidate pages in the confined reader without showing them, as long as the answer is shown on the publisher's page in the pane? This touches "show, don't tell" (SKK-76).
3. **Journey UI scope.** Collapsed timeline only at first, or with "search again from here" steering?
4. ~~Talking to Otari's maintainers.~~ The Keenable comparison went to them on 14 Dec, asking how Otari search could use Keenable instead of a penny-a-search Tavily.

## Scratch material (not in the repo)

These are in `~/.skink-dev/scratch/skink-search/`:
- `dump_session.py`, `search_stats.py`: read-only session analysis
- `probe.py`, `probe-results.json`, `ddgs-json/`: the probe above
- `settings.yml`, `src/searxng`, `venv`: the temporary SearXNG, which is stopped
