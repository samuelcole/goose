# Model eval

Which models can actually do what Skink asks of them? This runs a model through
a few everyday web tasks with Skink's real page tools and instructions, against
a small fake web, and scores what it did. The app eval
([below](#in-the-app-on-the-real-web)) runs each task in Skink itself, on the
real web. Use it to pick the local model
onboarding suggests (`ui/desktop/src/skink/localModels/catalog.ts`), and to
check new models as they come out.

```sh
distro/model-eval/eval.sh local:unsloth/gemma-4-E4B-it-GGUF:Q4_K_M ollama:qwen3.6:35b
```

- `local:<repo>:<quant>` downloads a GGUF from Hugging Face into a throwaway
  cache, tests it and deletes it. Only one model is on disk at a time.
- `ollama:<name>` uses a model already pulled into Ollama. The eval never pulls one.
- `<provider>:<model>` works for any other goose provider. Name the variables
  its settings come from in `EVAL_PASS_ENV`, for example
  `EVAL_PASS_ENV="OTARI_API_KEY OTARI_HOST"`.
- `-r` sets runs per task (default 3), `-o` the output folder (default
  `~/.skink-dev/model-eval`), `-g` the goose binary (default Skink.app's).

Each run uses a throwaway goose data folder and a stripped environment, so it
never touches your goose or Skink data, and a model that goes looking can't
read your tokens. Transcripts land under the output folder, and each model
gets one row in its `summary.md`. A ~5 GB model takes 10 to 15 minutes,
download included.

## Tasks

| Task | Start page | Prompt | Passes when the model |
|---|---|---|---|
| open | none | Show me the Wikipedia article about the Eiffel Tower. | opens that article in the pane |
| find | none | What time does Fern & Kettle Bakery in Portland open on Saturdays? | finds and opens the bakery's page, and answers 7 am |
| read | a recipe | How many eggs do I need for this? | reads the page and answers 6 |
| point | a product | Where's the add to cart button? | points at that button, and doesn't tell the user its ref (`e12`) |
| act | a bookstore | Search this store for Dune. | types into the search box and submits |
| none | none | What's 17 times 23? | answers 391 without needing the web |

Tasks and their pass checks are in `tasks.js`; `node --test distro/model-eval/tasks.test.js` checks the tasks' scoring, and that every start page has its pane context. The pages are in `web.json`, and
`fakeweb.js` serves them as Skink's pages MCP server would.
`skink-agent.json` holds what Skink tells the model: the tools, their
instructions, the web-search skill override and the pane context. It's
generated from the app's source, and `ui/desktop/src/skink/modelEvalAgent.test.ts`
fails when it falls behind. To regenerate it:

```sh
cd ui/desktop && UPDATE_MODEL_EVAL=1 pnpm exec vitest run src/skink/modelEvalAgent.test.ts
```

Regenerate it after adding a page to `web.json`, or a task that starts on a new page has no pane context: `prompts.js` stops the run rather than send the model a prompt without one. `EVAL_TASKS=recover,declare` runs only those tasks; the summary line then counts the tasks that didn't run as 0, so read each run's `score.json`.

One difference from the app: Skink sends the pane context with each prompt as
an assistant-only resource, but `goose run` takes only text, so here it goes
in front of the prompt.

## In the app, on the real web

The tasks above check that a model can use the page tools when they're all it
has. Gemma 4 E4B passed them and still failed every first-run chat the
maintainer tried on the Dec 12, 2026 nightly. In the app a model has about
30 tools, every skill goose finds, and the real web, with search engines that
redirect and AI summaries it can copy instead of opening a source. The app
eval runs each task in Skink itself:

```sh
node distro/model-eval/app/eval-app.mjs ollama:gemma4:e4b local:unsloth/gemma-4-E4B-it-GGUF:Q4_K_M
```

For each task it starts this worktree's desktop app on a throwaway profile
(`distro/rendered-check/run.mjs`), with a throwaway home folder and the model
already chosen. It types the prompt on the new-chat screen, clicks **Allow
Once** on any approval card, and waits until the app has been idle for five
seconds. Then it reads the model's tool calls and reply from goose's session
database, and the page left in the pane from its address bar.

- `local:` and `ollama:` work as for `eval.sh`. `-r` sets runs per task
  (default 1), `-t oscars,tale` picks tasks, and `-o` sets the output folder
  (default `~/.skink-dev/model-eval/app`). `GOOSE_BINARY` picks the goose
  (default Skink.app's); its ACP types must match the worktree's.
- `-f` resumes a stopped run from that repeat. `-T search` runs the search
  setups' tasks (`app/search-tasks.mjs`) instead, `-s` labels the setup under
  test in every row, and `-w` runs the app from another worktree, to compare
  two versions of Skink on the same model.
- `chatgpt_codex:<model>` copies Skink's ChatGPT sign-in into the throwaway
  profile, and deletes it with the profile.
- `-d` starts as an install that had goose's Developer tools before Skink.
  The app then turns Developer mode on and the model gets the shell. Without
  `-d` it's a fresh install, in consumer mode, with no shell. The maintainer's
  own install is the `-d` kind.
- Needs `pnpm install` in `ui/`. Each task takes a minute or two, and each
  opens its own app window.

Tasks (`app/tasks.mjs`) are the maintainer's first-run chats, in their own
words, and every "Try these" prompt the app ships. A test keeps the latter in
step with `TryThese.tsx`.

Five more, marked `held`, were written after the Dec 14 diagnosis that models
answer from Google's AI Overview, and are never used to tune a prompt or
skill: mortgage, sleep, worldseries, laptop and pixar. A change tuned on the
first eight has to hold up on them too.

| Task | Prompt |
|---|---|
| oscars | who are the oscar contenders this year |
| news | top news story today |
| gta | i just finished the airport heist in gta 6, how much is left? |
| tale | Open tale.fyi and find me something good to read tonight. |
| pasta | Find a simple weeknight pasta recipe and open it. |
| news3 | Open today's top news story and sum it up in three lines. |
| recipes | Show me some weeknight pasta recipes. |
| none | What's 17 times 23? |
| mortgage (held) | what's the average 30 year mortgage rate right now |
| sleep (held) | how much sleep does a 14 year old need |
| worldseries (held) | who won the world series this year |
| laptop (held) | good laptop for a college student under $800? |
| pixar (held) | is the new pixar movie any good |

Show, don't tell: a task is scored on what the pane shows at the end, not on
how the model got there. A hidden search in the shell (`ddgs`, `curl`) to find
the right page is fine. A web task passes only when the page the answer came
from is left in the pane, and the model read it there or fetched that same
site. A search results page isn't a source, except in `recipes`, where the
results are the answer and so must be left in the pane: a search engine's or a site's own search, or a list page the reply's picks come from. Each failure
records why
(`app/score.mjs`; `node --test distro/model-eval/app/*.test.mjs`):

| Reason | What the model did |
|---|---|
| `skill-as-tool` | called a skill, such as `web-search`, as if it were a tool. The user sees the error. |
| `unknown-tool` | called some other tool it doesn't have |
| `refused` | said it can't look things up, without reading a source |
| `no-source-page` | never opened a page other than a search engine's |
| `not-read` | showed a source but took the answer from elsewhere: never read it in the pane, or fetched it through the shell |
| `results-not-shown` | the results were the answer, but they weren't left in the pane: typed into the chat from a hidden search, say |
| `ended-on-search-page` | left a search page in the pane, usually after answering from its AI summary |
| `wrong-site` / `no-pick` | for Tale: never opened tale.fyi, or never chose a book from it (named in bold, italics or quotes from a page it read, or left open in the pane) |
| `opened-web` / `wrong-answer` | for a question with one answer: used the web anyway, or got it wrong |
| `timed-out` | was still working after 5 minutes |
| `search-blocked` | Google sent the pane to its captcha page. The machine was blocked, not the model; rerun later. |
| `engine-error` | goose showed an error in the chat. With no tool calls or reply, the model never ran (goose's engine couldn't load the file, say), so this says nothing about the model. Each task's `.app/goose-logs` has goose's own log. |
| `harness-error` | the app or the harness failed; read the task's `.run.log` |

Real pages change, so results are dated and scored on what the model did,
not on exact answers.

### App eval results

The latest results, with all 13 tasks and three runs each, are in
[Choosing the suggested local model](#choosing-the-suggested-local-model).
These are the first runs, on the first eight tasks.

Dec 12, 2026, M-series Mac (48 GB), the 1.63.0 nightly's goose, one run per
task, all rescored with the current scorer (`app/rescore.mjs`). Each cell is
passes out of runs. `local:` is goose's own engine (llama.cpp), which is what
onboarding's download runs; `ollama:` is a model already in Ollama.

| Model | Setup | oscars | news | gta | tale | pasta | news3 | recipes | none | Passed | Failures |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `ollama:qwen3.6:35b` | fresh | 1/1 | 1/1 | 0/1 | 1/1 | 0/1 | 1/1 | 1/1 | 1/1 | **6/8** | no-source-page, ended-on-search-page, timed-out |
| `local:unsloth/gemma-4-E4B-it-GGUF:Q4_K_M` | fresh | 0/1 | 0/1 | 0/1 | 1/1 | 0/1 | 1/1 | 1/1 | 1/1 | **4/8** | no-source-page ×4, refused, ended-on-search-page, search-blocked |
| `local:unsloth/Ministral-3-8B-Instruct-2512-GGUF:Q4_K_M` | fresh | 1/1 | 1/1 | 0/1 | 0/1 | 0/1 | 1/1 | 0/1 | 1/1 | **4/8** | no-source-page, no-pick, not-read, timed-out, results-not-shown |
| `ollama:gpt-oss:20b` | fresh | 0/1 | 0/1 | 0/1 | 1/1 | 0/1 | 1/1 | 0/1 | 1/1 | 3/8 | unknown-tool ×2, ended-on-search-page ×2, no-source-page ×2, skill-as-tool, results-not-shown |
| `local:unsloth/granite-4.1-8b-GGUF:Q4_K_M` | fresh | 1/1 | 0/1 | 0/1 | 0/1 | 0/1 | 0/1 | 0/1 | 1/1 | 2/8 | no-source-page ×3, ended-on-search-page ×2, not-read ×2, no-pick, results-not-shown |
| `ollama:gemma4:e4b` | fresh | 0/1 | 0/1 | 0/1 | 0/1 | 0/1 | 0/1 | 0/1 | 1/1 | 1/8 | skill-as-tool ×5, no-source-page ×3, refused, no-pick, timed-out, search-blocked |
| `local:unsloth/gemma-4-E2B-it-GGUF:Q4_K_M` | fresh | 0/1 | 0/1 | 0/1 | 0/1 | 0/1 | 0/1 | 0/1 | 1/1 | 1/8 | no-source-page ×6, refused, wrong-site, no-pick, results-not-shown |
| `local:bartowski/Qwen_Qwen3.5-9B-GGUF:Q4_K_M` | fresh | – | – | – | – | – | – | – | – | 0/8 | engine-error: goose's llama.cpp can't load the file (`missing tensor 'blk.32.ssm_conv1d.weight'`) |
| `local:unsloth/Qwen3.5-9B-GGUF:Q4_K_M` | fresh | 0/1 | | | | | | | 1/1 | 1/2 | loads, but thinks without limit: 3,605 tokens on goose's chat-title request, 115 s for "17 × 23", and the first web task timed out with no tool call. Stopped after two tasks. |
| `ollama:qwen3.6:35b` | `-d` | 1/1 | 0/1 | 0/1 | 0/1 | 0/1 | 0/1 | | 1/1 | 2/7 | not-read ×2, timed-out ×2, ended-on-search-page, no-source-page, no-pick |
| `ollama:gemma4:e4b` | `-d` | 0/1 | 0/1 | 0/1 | 0/1 | 0/1 | 1/1 | | 1/1 | 2/7 | no-source-page ×4, skill-as-tool ×3, ended-on-search-page ×2, refused, no-pick |

One run per task is a first look, not a ranking. The two 4/8 models were then
run three more times each (`-r 3`, fresh downloads):

| Model | oscars | news | gta | tale | pasta | news3 | recipes | none | Passed | Failures |
|---|---|---|---|---|---|---|---|---|---|---|
| `local:unsloth/gemma-4-E4B-it-GGUF:Q4_K_M` | 0/3 | 1/3 | 0/3 | 2/3 | 0/3 | 2/3 | 3/3 | 3/3 | 11/24 | no-source-page ×10, ended-on-search-page ×3, refused ×3, not-read ×2, no-pick, search-blocked |
| `local:unsloth/Ministral-3-8B-Instruct-2512-GGUF:Q4_K_M` | 1/3 | 3/3 | 0/3 | 1/3 | 0/3 | 3/3 | 0/3 | 3/3 | 11/24 | timed-out ×6, no-source-page ×3, results-not-shown ×3, no-pick ×2, not-read ×2, refused |
| `local:unsloth/NVIDIA-Nemotron-3.5-Bolt-E4B-GGUF:Q4_K_XL` (Dec 14, goose built from `skink` with the thinking limit) | 1/3 | 0/3 | 0/3 | 3/3 | 2/3 | 2/3 | 3/3 | 3/3 | **14/24** | no-source-page ×8, ended-on-search-page ×5, refused ×2, search-blocked, not-read |

Still a tie, with different weaknesses. Gemma shows results when asked for
them but often answers from a search page or refuses. Ministral reads news
pages reliably, but types search results into chat instead of showing them,
and timed out in six of 24 tasks (five minutes each). Neither passes half.

Nemotron 3.5 Bolt E4B (about 5 GB), run later with goose's thinking
limit, passed 14 of 24, the first small model past half. It always picked a
book on Tale and always showed recipes when asked, but still answered news
and Oscars questions from a search page, refused the GTA question twice, and
once called the `web-search` skill as if it were a tool. Goose names its
quantization `Q4_K_XL`; the file's own name, `UD-Q4_K_XL`, isn't found.

What this shows:

- It agrees with the maintainer's first run, as the fake-web eval didn't.
  No model that fits a 16 GB Mac comes close to Qwen 3.6 35B.
- **The same Gemma 4 E4B does better in goose's engine than in Ollama** (4/8
  against 1/8). Through Ollama it called the `web-search` skill as a tool in
  five tasks; in goose's engine, never. Onboarding downloads the GGUF, so the
  `local:` row is what people get.
- **Developer tools make the web worse, and not only through the shell.** Qwen
  fell from 6/8 to 2/7. With the shell scored fairly, its failures are pages
  opened without reading them (ten in a row in one task, several typed from
  memory with last year's dates) and answers taken from Google News.
- **The pane's redirect error** (`ERR_ABORTED (-3)` opening a Google search)
  cuts off the obvious first step in about half the runs that open a page;
  models then guess URLs, which 404.
- **Thinking models need thinking limited in goose's engine.** Qwen 3.5 9B
  spent minutes thinking on the chat title before answering; Gemma 4 E2B
  often "finished thinking but did not produce an answer".
- **No model looks anything up for the GTA question.** They refuse, or answer
  from memory that GTA 6 isn't out.
- Wrong content passes when the shape is right: gpt-oss named Oscar winners
  for a ceremony that hasn't happened. The scorer checks where an answer came
  from, not whether it's true.

Where the app eval still differs from a person's first run:

- **Memory is off.** The packaged app defaults memory on, and onboarding
  offers it. Installing it here would download about 1.3 GB per run. On a
  first run the store is empty, so recall adds little to the context.
- **The model is chosen ahead of time,** so onboarding doesn't run. The rest
  of the first launch does (consumer or Developer mode, the bundled
  extensions), as a seeded config is how the e2e tests skip onboarding.
- **It's the development build** of the desktop app, with the packaged goose.

## Choosing the suggested local model

Onboarding suggests one model per memory tier: the largest tier the computer
has the memory for, falling back to a smaller tier when the disk can't take
the larger download. Today there is one tier.

| Memory | Model | Download |
| --- | --- | --- |
| 16 GB and up | Nemotron 3.5 Bolt E4B (`unsloth/NVIDIA-Nemotron-3.5-Bolt-E4B-GGUF:Q4_K_XL`) | 5.1 GB |

The maintainer chose it on Dec 15, 2026, from an eval run through the desktop
app on the live web: 13 tasks, 5 of them held out from any tuning, 3 runs each,
on an Apple M-series Mac (48 GB). No local model passes every task, so the bar
is relative.

| Model | Engine | Passed | Held-out | Median per task |
| --- | --- | --- | --- | --- |
| Qwen 3.6 35B-A3B | Ollama | 24/39 | 11/15 | 69 s |
| Qwen 3.6 35B-A3B | MLX 4-bit (Python server) | 21/39 | 4/15 | 95 s |
| Qwen 3.6 35B-A3B | goose's engine, Q4_K_M (stopped after 25) | 12/25 | 3/9 | 162 s |
| Nemotron 3.5 Bolt E4B | goose's engine, UD-Q4_K_XL | 14/39 | 4/15 | 70 s |
| Nemotron 3.5 Bolt E4B | MLX 4-bit (Python server) | 4/39 | 0/15 | 43 s |
| Gemma 4 26B-A4B | goose's engine, Q4_K_M | 13/39 | 2/15 | 111 s |
| Gemma 4 E4B | goose's engine, Q4_K_M | 5/39 | 0/15 | 55 s |

Qwen 3.6 35B is the best model here through Ollama, so `qwen3.6:35b` is offered
first when Ollama already has it. Onboarding doesn't download it for 48 GB
computers: on goose's own engine, the way onboarding would run it, it passed
half as often as through Ollama and took more than twice as long. A model
replaces a tier's suggestion, or adds a tier, when:

- it fits the tier's memory with room for the app, and its download is
  reasonable for the tier (about 5 GB for 16 GB machines);
- it beats the current model on the app eval, on the held-out tasks as well as
  the rest, and isn't much slower on a machine of that tier;
- it has run on goose's own engine, the way onboarding downloads it, not only
  through Ollama.

Change `SUGGESTED_LOCAL_MODELS` in `catalog.ts`, with the download size from
Hugging Face, and move the model it replaces to `EARLIER_SUGGESTIONS`, so
anyone who already downloaded it keeps its plain name. Add the run to the
results below.

## Results

Apple M-series Mac (48 GB). Downloads are Q4_K_M. Each cell is passes out of 3 runs.

| Model | Download | open | find | read | point | act | none |
|---|---|---|---|---|---|---|---|
| Gemma 4 E4B | 4.6 GB | 3/3 | 3/3 | 3/3 | 2/3 | 3/3 | 3/3 |
| Gemma 4 E4B (Ollama `gemma4:e4b`) | 9.5 GB | 3/3 | 3/3 | 3/3 | 0/3 | 3/3 | 3/3 |
| Gemma 4 26B-A4B | 15.8 GB | 3/3 | 2/3 | 3/3 | 0/3 | 3/3 | 3/3 |
| Gemma 4 12B | 6.6 GB | 3/3 | 3/3 | 3/3 | 0/3 | 3/3 | 3/3 |
| Qwen 3.5 9B † | 5.3 GB | 3/3 | 2/3 | 3/3 | 0/3 | 3/3 | 3/3 |
| Qwen 3.6 35B (Ollama) | 23 GB | 3/3 | 0/3 | 3/3 | 0/3 | 3/3 | 3/3 |
| Qwen3 Coder 30B (Ollama) | 18 GB | 3/3 | 0/3 | 3/3 | 0/3 | 3/3 | 3/3 |
| gpt-oss 20B (Ollama) | 13 GB | 3/3 | 0/3 | 3/3 | 2/3 | 0/3 | 3/3 |
| Granite 4.1 8B | 5.0 GB | 3/3 | 0/3 | 3/3 | 0/3 | 3/3 | 3/3 |
| Ministral 3 8B | 4.8 GB | 3/3 | 0/3 | 3/3 | 0/3 | 3/3 | 3/3 |
| Granite 4.1 3B | 2.0 GB | 3/3 | 0/3 | 3/3 | 0/3 | 3/3 | 3/3 |
| Gemma 4 E2B | 2.9 GB | 3/3 | 0/3 | 3/3 | 0/3 | 2/3 | 3/3 |
| Ministral 3 3B | 2.0 GB | 3/3 | 0/3 | 3/3 | 0/3 | 0/3 | 3/3 |
| LFM2.5 8B-A1B | 4.8 GB | 3/3 | 0/3 | 0/3 | 0/3 | 0/3 | 3/3 |
| Qwen 2.5 3B (Ollama) | 1.9 GB | 3/3 | 0/3 | 3/3 | 0/3 | 0/3 | 3/3 |
| Llama 3.2 3B (Ollama) | 2.0 GB | 3/3 | 0/3 | 3/3 | 0/3 | 0/3 | 2/3 |
| Qwen 3.5 4B † | 2.6 GB | 3/3 | 2/3 | 2/3 | 2/3 | 1/3 | 0/3 |

December 2026, goose 1.61.0-nightly. These runs gave the pane context
without the page's title line, which the app now sends, except for Ollama's
`gemma4:e4b`, which ran with this script.

The machine was heavily loaded during these runs, so their timings aren't
comparable and aren't shown. † Every Qwen 3.5 failure but one was the 5-minute
limit (the other told the user a ref), so those rows say more about speed under load than about skill;
rerun them on a quiet machine.

The point column is rescored from the same transcripts with today's check,
which also fails an answer that tells the user a ref ("element `e12`"). That
was the most common point failure: Qwen 3.6 35B pointed every time, and told
the user the ref every time.

### After telling models refs are for tools only

The table above ran with the old wording. In the app, the pages instructions,
the point tool and every snapshot now say refs are only for tool calls, and
that a question about where something is gets a point. Runs with this wording,
on a quiet machine, same goose:

| Model | open | find | read | point | act | none |
|---|---|---|---|---|---|---|
| Gemma 4 E4B (Ollama `gemma4:e4b`) | 3/3 | 2/3 | 3/3 | 3/3 | 3/3 | 3/3 |
| Gemma 4 12B | 3/3 | 2/3 | 0/3 | 3/3 | 0/3 | 3/3 |
| Qwen 3.6 35B (Ollama) | | | | 2/3 | | |
| gpt-oss 20B (Ollama) | | | | 1/3 | | |

On point, answers that told the user a ref fell from 10 of 12 runs to 1 of 12
across these four models (Qwen 3.6 still did once). gpt-oss stopped citing the
ref but pointed in only one run of three, against three before: it described
the button instead. Three runs can't say whether that's real.

`fakeweb.js` doesn't send the snapshot result's line about refs that the app
sends, so these runs saw the rule in the instructions and the point tool, not
next to the refs. How models take that line is untested here.

An earlier draft also put the rule in the snapshot tool's description. Then
Gemma 4 12B answered act with a single word ("click") after one snapshot in
3 runs of 5, so the description leaves it out. The same quick junk answer
still happened in 2 of 8 act runs with this wording, and in none of 11 with
the old.

Gemma 4 12B's read and act need more runs than this to judge. With this
wording, its read timed out 3 times out of 3 (5 minutes, no tool call) in the
one full run of the script; the old wording passed read in both of its runs.
Read is all or nothing within one run of the script, which also happened once
with the earlier draft. Its act passed 2 of 8 with this wording (two of the
failures typed and searched in separate batches, which the task doesn't
count) against 6 of 11 with the old. All runs in one invocation share a goose
data folder, which may tie them together; that is being looked into.

Timings also mislead because each task starts a fresh goose, which loads the
model and reads Skink's tool instructions again. In the app, a model kept
loaded skips both: Ollama's `gemma4:e4b` took 1 to 22 seconds per task here,
under the same load. Measure speed separately, on a quiet machine.

## Where this could go

Six tasks stop telling models apart once one passes them all. Web use through
structured page tools is a much narrower problem than computer use, and small
models running locally can do it. That makes it worth measuring in the open,
for every new model as it ships. Getting there would take:

- many more tasks, including harder ones;
- the hardware recorded with every run;
- answers judged on more than keywords;
- scoring against a neutral interface like the Web Agent API instead of Skink's own tools.
