# Inference economics: where a chat's input tokens go

`replay.py` measures what a chat sends the model, and what changes to that would save, without spending any inference.

```sh
# A fixture keeps only structure: roles, block kinds, lengths, standard tool
# names, usage per request and relative times. Texts become salted hashes.
python3 replay.py sanitize "$GOOSE_PATH_ROOT/data/sessions/sessions.db" <session-id> > fixture.json
python3 replay.py analyze fixture.json
python3 -m unittest test_replay      # from this directory
```

`analyze` fits tokens per character against the requests the chat recorded, breaks the input down by what carried it, and projects input and estimated cost (gpt-6.3-astra list prices) under each change.

## The evening film chat

`fixtures/evening-film-chat.json` is a real two-hour chat: choosing a film, reading criticism in the web pane, and talking it through, on a ChatGPT subscription. It has 38 typed messages and 71 requests, and recorded 3,320,737 input tokens, 11.6% of them cached. goose estimated $23.96 at API prices.

Where its input went:

| Carried by | Share |
| --- | ---: |
| Saved site tool catalog, identical on every message | 22.9% |
| Page reads (`webpane_read`) | 22.2% |
| System prompt and tools | 20.2% |
| Memory recalled with each message | 12.9% |
| Assistant replies | 7.2% |
| Shell results | 5.3% |
| Open-page note | 3.9% |
| Everything the user typed | 0.7% |

Projected, each change on top of the one before:

| | Input tokens | Cached | Cost at API prices |
| --- | ---: | ---: | ---: |
| As recorded | 3,320,738 | 11.6% | $23.96 |
| Codex requests carry the session (cache key and headers) | 3,320,738 | 93.5% | $3.30 |
| Site tools and open page sent once, then only on change | 2,490,901 | 93.6% | $2.54 |
| Turn recall leaves out what the chat already holds | 2,215,978 | 93.6% | $2.29 |

Limits of the projection:

- It assumes the provider keeps a prefix warm for five idle minutes, and that each request reuses all of the one before. A live probe (`crates/goose/tests/chatgpt_codex_cache_live.rs`) measured 93–94% of input cached on follow-ups with the session headers, and 0% without them.
- Each change to the tool list costs one uncached request, measured live. The stored chat doesn't record when its tool list changed, so those misses aren't counted.
- Recall slots left empty are not refilled here; turn recall fills them from further down the ranking, so its saving is an upper bound.

## What Skink does about it

- **ChatGPT Codex requests carry the session** (`crates/goose/src/providers/chatgpt_codex.rs`): the session ID goes as `prompt_cache_key` and as the `session_id` and `conversation_id` headers Codex CLI sends. Without the headers, the key alone got no cache hits.
- **Standing context is sent once** (`ui/desktop/src/acp/standingContext.ts`): the site tools list and the open-page note go with a message only when their text changed since the chat last got them, and again after a failed prompt or a compaction.
- **Turn recall leaves out what the chat holds** (`ui/desktop/src/skink/memory/memoryHost.ts`): see [memory.md](../memory.md).
- **Cost on a subscription is labelled as such** (`ui/desktop/src/utils/billing.ts`): for providers used through a plan (ChatGPT, Claude, GitHub Copilot, Amp, SuperGrok), the chat shows tokens, not a dollar charge, and the tooltip gives the figure at API prices and names the plan. goose's estimate is always at API list prices; a metered provider still shows it as a cost, marked `~` when estimated.
- **Exports carry no extension credentials** (`crates/goose/src/session/session_manager.rs`): header and env values, URL query values and credential-named command-line flags are replaced in a session export and the diagnostics bundle. The stored session is unchanged.
