# Model eval

Which models can actually do what Skink asks of them? This runs a model through
a few everyday web tasks with Skink's real page tools and instructions, against
a small fake web, and scores what it did. Use it to pick the local model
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
