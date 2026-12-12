# Local model research for Skink's onboarding suggestion

2026-12-12. Research spike, following the maintainer's five bad runs tonight
with Gemma 4 E4B (a skill's name called as a tool, a title-text false
positive taken as a real answer, a hidden shell search instead of the
browser pane, repeating an AI Overview instead of opening a source, and a
refusal that needed the web). Public sources only. Sizes use
`GiB = 1024**3` bytes, labelled "GB", matching
`ui/desktop/src/skink/localModels/catalog.ts` and this folder's own
`README.md`. Every size below was checked against the Hugging Face tree API
(`https://huggingface.co/api/models/<repo>/tree/main`) on 2026-12-12.

This doesn't repeat [SKK-151's prior-art survey](~/.skink-dev/evidence/SKK-151/findings.md)
of eval harnesses (WindTunnel, webmcp-evals, BrowserGym, WebArena, BFCL,
exp-llama-benchy). See that file for harness and grading choices. This note
is about which model.

## 1. Candidates by tier

Tier A: fits a 16 GB Mac, roughly a ≤5-6 GB Q4_K_M download, leaving room for
Skink's Electron app. Tier B: 32 GB Macs and up, roughly ≤20-24 GB.

### Tier A (≤6 GB)

| Model | Params (total/active) | License | Context | Released | Native tool calling | GGUF repo | File | Size |
|---|---|---|---|---|---|---|---|---|
| Gemma 4 E2B | 2B effective (MatFormer) | [Gemma license](https://ai.google.dev/gemma/terms) | 128K | 2026-04-02 ([Google blog](https://blog.google/innovation-and-ai/technology/developers-tools/gemma-4/)) | Yes — function calling is a core capability per the [model card](https://ai.google.dev/gemma/docs/core/model_card_4) | `unsloth/gemma-4-E2B-it-GGUF` | `gemma-4-E2B-it-Q4_K_M.gguf` | 2.9 GB |
| Gemma 4 E4B (current baseline) | 4B effective | Gemma license | 128K | 2026-04-02 | Yes | `unsloth/gemma-4-E4B-it-GGUF` | `gemma-4-E4B-it-Q4_K_M.gguf` | 4.6 GB |
| Gemma 4 12B Unified | 12B dense | Gemma license | 256K | After launch; exact date not found | Yes | `unsloth/gemma-4-12b-it-GGUF` | `gemma-4-12b-it-Q4_K_M.gguf` | 6.6 GB (just over the line) |
| Qwen3.5-4B | 4B dense | [Apache 2.0](https://huggingface.co/Qwen/Qwen3.5-4B) | 262,144, extensible to ~1.01M | 2026-03-02 (secondary source; Qwen's own announcement not directly fetched) | Yes — card says "excels in tool calling," vLLM/SGLang examples use `--tool-call-parser qwen3_coder` | `bartowski/Qwen_Qwen3.5-4B-GGUF` | `Qwen_Qwen3.5-4B-Q4_K_M.gguf` | 2.8 GB |
| Qwen3.5-9B | 9B dense | Apache 2.0 | 262,144, extensible | 2026-03-02 | Yes; own [model card](https://huggingface.co/Qwen/Qwen3.5-9B): BFCL-V4 66.1, TAU2-Bench 79.1 (card notes "follow the official setup" with a modified airline domain) | `bartowski/Qwen_Qwen3.5-9B-GGUF` | `Qwen_Qwen3.5-9B-Q4_K_M.gguf` | 5.7 GB |
| Ministral 3 3B | 3B dense | [Apache 2.0](https://docs.mistral.ai/models/ministral-3-3b) | 256K on the 8B card; not separately confirmed for 3B | 2025-12-02 ([Mistral release notes](https://docs.mistral.ai/resources/release-note/2025-12-02-mistral-large-3-and-ministral-3-release)) | Yes — vLLM flags `--enable-auto-tool-choice --tool-call-parser mistral` | `unsloth/Ministral-3-3B-Instruct-2512-GGUF` | `Ministral-3-3B-Instruct-2512-Q4_K_M.gguf` | 2.0 GB |
| Ministral 3 8B | 8B dense | Apache 2.0 | 256K | 2025-12-02 | Yes, same flags | `unsloth/Ministral-3-8B-Instruct-2512-GGUF` | `Ministral-3-8B-Instruct-2512-Q4_K_M.gguf` | 4.8 GB |
| Granite 4.1 3B | 3B dense (4.1 reverted to a plain dense transformer; the hybrid Mamba2/MoE design is 4.0, a different generation — see [IBM's docs](https://www.ibm.com/granite/docs/models/granite4-1)) | [Apache 2.0](https://huggingface.co/ibm-granite/granite-4.1-3b) | Not separately confirmed for 3B | 2026-04-29 | Yes, OpenAI-style function definitions; BFCL v3 60.80 (IBM's own card) | `unsloth/granite-4.1-3b-GGUF` | `granite-4.1-3b-Q4_K_M.gguf` | 2.0 GB |
| Granite 4.1 8B | 8B dense | Apache 2.0 | 131K per one source, 512K per another — unresolved, check IBM's card directly | 2026-04-29 | Yes; BFCL v3 68.27 (IBM's own card) | `unsloth/granite-4.1-8b-GGUF` | `granite-4.1-8b-Q4_K_M.gguf` | 5.0 GB |
| SmolLM3-3B | 3B dense | [Apache 2.0](https://huggingface.co/blog/smollm3) | 64K trained, ~128K with YaRN | 2025-07-08 (older; kept as a named small tool-caller, not a recent release) | Yes, two modes: `xml_tools` and `python_tools`; BFCL 92.3 base / 88.8 reasoning per its own card | `bartowski/HuggingFaceTB_SmolLM3-3B-GGUF` | `HuggingFaceTB_SmolLM3-3B-Q4_K_M.gguf` | 1.8 GB |
| Phi-4-mini | 3.8B dense | [MIT](https://docs.api.nvidia.com/nim/reference/microsoft-phi-4-mini-instruct.md) | 128K | 2025-02 | Yes, single and parallel calls; Microsoft's own Tech Community post reports parallel calls breaking after an Ollama template change, and NVIDIA's card warns of function-name hallucination | `bartowski/microsoft_Phi-4-mini-instruct-GGUF` | `microsoft_Phi-4-mini-instruct-Q4_K_M.gguf` | 2.3 GB |
| Llama 3.2 3B | 3B dense | [Llama 3.2 Community License](https://huggingface.co/meta-llama/Llama-3.2-3B-Instruct) (custom, not OSI-approved, >700M-MAU clause) | 128K | 2024-09-25 (old; kept because Skink's own eval already has an Ollama row for it) | Meta documents a "pythonic" (Python-call-syntax) tool format for the 1B/3B instruct models; one third-party catalog (gradually.ai) lists tool calling as "No," contradicting Meta — unresolved | Ollama `llama3.2:3b` | — | ~2.0 GB (Ollama, per this folder's `README.md`) |

Gemma 4 26B-A4B (MoE) is well past Tier A — see Tier B below.

### Tier B (32 GB+, ≤20-24 GB)

| Model | Params (total/active) | License | Context | Released | Native tool calling | GGUF repo | File | Size |
|---|---|---|---|---|---|---|---|---|
| Qwen3.6-35B-A3B (current Tier B reference) | 35B total / ~3B active, MoE, 256 experts (8 routed + 1 shared) | Apache 2.0 | 262,144, extensible to ~1.01M | 2026-04-02 (secondary source) | Yes, shares Qwen3.5's tool-call format | `unsloth/Qwen3.6-35B-A3B-GGUF` | `Qwen3.6-35B-A3B-UD-Q4_K_M.gguf` (no plain Q4_K_M in this repo) | 20.6 GB |
| Gemma 4 26B-A4B | 25.2B total / 3.8B active, MoE, 8-of-128 experts + 1 shared | Gemma license | 256K ([Google](https://ai.google.dev/gemma/docs/core/model_card_4)) | 2026-04-03 ([Vertex AI listing](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/maas/google/gemma-4-26b-a4b-it)) | Yes; own card reports Tau2 (avg over 3) 68.2% — see §2 | `unsloth/gemma-4-26B-A4B-it-GGUF` | `gemma-4-26B-A4B-it-UD-Q4_K_M.gguf` | 15.8 GB |
| gpt-oss-20b | 21B total / 3.6B active, MoE, 32 experts/4 active ([OpenAI's own card](https://openai.com/index/introducing-gpt-oss/); a third-party catalog gives conflicting figures — OpenAI's are authoritative) | [Apache 2.0](https://huggingface.co/openai/gpt-oss-20b) | 131,072 | 2025-08 | Yes — ships in OpenAI's own "Harmony" response format, which has a dedicated native handler in llama.cpp (§3) | `ggml-org/gpt-oss-20b-GGUF` | `gpt-oss-20b-MXFP4.gguf` (OpenAI's native ~4-bit MoE quant; no separate Q4_K_M) | 11.3 GB |
| Qwen3 Coder 30B-A3B | 30B total / 3B active, MoE | Apache 2.0 | Not re-checked this round | Not re-checked | Code-oriented; already in this folder's eval table (0/3 on "find") | Not re-checked | — | 18 GB (Ollama, per `README.md`) |
| Mistral Small 3.2 24B | 24B dense | [Apache 2.0](https://huggingface.co/mistralai/Mistral-Small-3.2-24B-Instruct-2506) | Sources conflict: 128K (vLLM/one card), 32,768 (one hosting provider) — check Mistral's own card directly | 2025-06 (`-2506` in the name) | Yes, long-standing; vLLM `--tool-call-parser mistral`; no Skink eval row yet | `unsloth/Mistral-Small-3.2-24B-Instruct-2506-GGUF` | `Mistral-Small-3.2-24B-Instruct-2506-Q4_K_M.gguf` | 13.3 GB |

### Leads from localmodel.run, verified

The maintainer pointed at [localmodel.run's "best LLM for" pages](https://localmodel.run/best-llm-for/apple-m5-pro-48gb)
(reachable this round only via its `localmodel-run.pages.dev` mirror — the
`localmodel.run` root returned 403 on a direct fetch). The site is a
memory-fit calculator over roughly 140 models — "how big a model fits in
X GB" — not evidence of quality; every model below was checked
independently against its own Hugging Face card and the HF tree API, not
just the site's listing.

- **16 GB page's suggested fit is Gemma 4 E4B** — the same model Skink
  already suggests, which the site treats as confirmation, not new evidence.
  Other 16 GB fits it lists (not independently re-verified, mostly
  already-known models): Granite 4.1 8B, Qwen3 8B, Llama 3.1 8B, Ministral 3
  8B, Mistral 7B.
- **32 GB and 48 GB pages both suggest Qwen3.8-27B** (~17.4 GB on the site;
  16,564,259,744 bytes = 15.4 GB measured directly against
  `unsloth/Qwen3.8-27B-GGUF`'s `Qwen3.8-27B-UD-Q4_K_M.gguf` — the
  discrepancy is binary vs. decimal GB, not a wrong file). **Real**:
  `Qwen/Qwen3.8-27B`, Apache 2.0, 262,144 context (extensible to 1M). No
  firm release date found (a secondary source implies August 2026). The
  card does not name a specific tool-call format, only general
  "harness support" language — weaker documentation than Qwen3.5/3.6's
  cards. No independent agentic benchmark found; its own GPQA/HLE/LiveCodeBench
  comparisons are vendor-reported.
- **Gemma 4 31B** — **real**, `google/gemma-4-31B-it`, Apache 2.0, 256K
  context. Its card has the clearest tool-calling claim of this group:
  "Native support for structured tool use, enabling agentic workflows." No
  firm release date found. GGUF: `unsloth/gemma-4-31B-it-GGUF`,
  `gemma-4-31B-it-Q4_K_M.gguf`, 17.1 GB.
- **Qwen-AgentWorld-35B-A3B** — **real, but not a tool-calling agent
  backbone.** `Qwen/Qwen-AgentWorld-35B-A3B` ([arXiv 2606.24597](https://arxiv.org/abs/2606.24597)),
  released 2026-06-24, Apache 2.0, 35B total/3B active MoE, 256K context. It
  is a *world model* that predicts/simulates environment responses (MCP,
  search, terminal, SWE, Android, web, OS) rather than calling tools itself;
  its README documents only a reasoning-mode parser, no tool-call format.
  Its self-reported AgentWorldBench score (56.39, above a cited "Claude
  Sonnet 4.6" at 56.04) is Alibaba's own number with no independent
  confirmation found. GGUF: `unsloth/Qwen-AgentWorld-35B-A3B-GGUF`,
  `Qwen-AgentWorld-35B-A3B-UD-Q4_K_M.gguf`, 20.6 GB. **Exclude from the
  shortlist** — the wrong kind of model for Skink's job, whatever it fits in.
- **Flint 40B-A2.5B** — **real**, org `RecursiveSI`, repo `RecursiveSI/flint`,
  Apache 2.0 per its card, released October 2026 (year inferred, not
  separately dated). 39.8B total MoE, ~2.5B active. Coding-focused:
  self-reported SWE-bench Verified 74.2%, Terminal-Bench 2.1 54.9% — one
  third-party site (techjacksolutions.com) notes the scaffolding behind
  those numbers was never disclosed. **Tool calling is not documented on
  the model's own Hugging Face card**; only Ollama's listing tags it
  "tools," which is a weaker signal than an explicit chat-template claim.
  GGUF: `unsloth/flint-GGUF` has no plain Q4_K_M; its closest 4-bit file,
  `flint-UD-Q4_K_XL.gguf`, is 23.3 GB (25,054,688,704 bytes) — at the outer
  edge of the ≤24 GB Tier B ceiling.
- **Older models the site lists** (Qwen3 32B, DeepSeek-R1-Distill-Qwen 32B,
  Qwen2.5 Coder 32B) are well-established and real; not re-verified in depth
  this round, no red flags found.
- **Runtimes the site names:** LM Studio (GUI, ships MLX), mlx-lm (Apple's
  own framework; the site calls it "usually fastest on Apple Silicon for
  the same quant"), vLLM (the site itself notes this is Linux/CUDA, not a
  Mac tool), and **Noodle** — a free, Apache-2.0 Mac app the site describes
  as running MLX, GGUF and Docker behind an OpenAI/Anthropic-compatible
  localhost endpoint, needing Apple Silicon and macOS 26+. No independent
  source for Noodle was found outside localmodel.run itself this round —
  treat its existence and claims as unverified beyond the site's own word.

### Also notable at 24 GB

**Meta Muse Glimmer 30B** (not from localmodel.run; found independently) —
announced 2026-08-10, [developer.meta.com/ai/models/muse-glimmer](https://developer.meta.com/ai/models/muse-glimmer/),
Meta's first Apache-2.0 open-weight release outside the Llama line. ~29.6B
total params (including a vision encoder), 131,072+ context. Its card lists
"Reliable Tool Use" as a core capability — "handles a wide range of
function calls, invoking tools with precise schemas throughout extended
workflows" — but doesn't name a specific format or show a function-calling
example. GGUF: `meta-models/Muse-Glimmer-30B-GGUF`,
`Muse-Glimmer-30B-KQuant-17GB-Q4_K_M.gguf`, 15.6 GB (16,756,683,904 bytes).
No BFCL/tau-bench number, vendor-reported or independent, was found for it.
Four months old with almost no independent track record — worth a look
given the explicit framing, but speculative, not shortlisted.

### Newer entrants worth naming, not yet sized

- **Qwen3.6-27B** (dense, MTP variant) — community GGUF repos exist
  (`unsloth/Qwen3.6-27B-MTP-GGUF`, `cmp-nct/Qwen3.6-27B-GGUF`), but MTP
  GGUFs need a llama.cpp build with
  [PR #22673](https://github.com/ggml-org/llama.cpp/pull/22673) (merged
  2026-05-16), after goose's pinned llama.cpp (§3). Size and license not
  checked this round.
- **OpenWebRL-4B** — a 4B visual web agent trained with online RL, reported
  at 67.0% on Online-Mind2Web, found via a June 2026 paper search. Whether
  its weights are public, and its license, are unconfirmed.
- **LFM2.5-8B-A1B** (LiquidAI) — already in this folder's eval table
  (4.8 GB, failed "read" and "act" 0/3). A third-party tau2-bench listing
  gives it 88.1% on the Telecom domain, unusually high for its size and on
  a different benchmark than Skink's own tasks; the two results don't
  obviously square with each other.

## 2. Published evidence on agentic tool use and web tasks

**Caveat for this whole section:** scores below mix official model cards
(vendor-reported), independent aggregators, and single papers; none were
independently re-run here. BFCL v3 and v4 are different suites, not
cross-comparable — a warning several sources repeat. None of these
benchmarks match Skink's actual interface — generic, ref-based page tools
(`webpane_open`, `webpane_read`, `webpane_act`, `webpane_point`) that work on
any page, chained across turns — as closely as SKK-151 already found for
webmcp-evals and WindTunnel. Read every number here as "this model can call
*some* function correctly," not "this model can do Skink's tasks."

| Benchmark | What it tests | Fit for Skink | Scores found |
|---|---|---|---|
| BFCL v3/v4 (Berkeley) | Single and multi-turn function-call correctness, AST/execution-graded, includes an "irrelevance" (don't call) case | Closest to single-tool-pick correctness; no multi-step page reading | Granite 4.1 8B 68.27 / 3B 60.80 on **v3** (IBM's card). SmolLM3-3B 92.3 base / 88.8 reasoning, version unstated (its own card). Qwen3.5-9B 66.1 on **v4**, directly from its own model card. Gemma 4 E4B "mid-to-high 80s" and 26B-A4B "~89%" on v4 — both flagged by the source itself as third-party estimates, not the official leaderboard. gpt-oss BFCL v3 ~67-68% from a comparison table whose column may actually label the 120b variant, not confirmed for 20b. No figure found for Ministral 3 or Llama 3.2 3B; one third-party page (gradually.ai) claims Llama 3.2 3B has no tool calling at all, contradicting Meta's own docs. The official BFCL site (gorilla.cs.berkeley.edu/leaderboard.html) is JS-rendered; a direct fetch today showed BFCL v4 live but none of these specific models in the visible content — none of the above are confirmed against the leaderboard itself. |
| tau-bench / tau2-bench (Sierra) | Multi-turn, simulated-user, domain agent tasks (retail/airline/telecom) with real tool state | Multi-turn like Skink's tasks, but domain-scripted tools, not open web pages | Qwen3.5-9B 79.1 and Qwen3.5-4B 79.9, both directly from their own model cards (footnote: "follow the official setup," modified airline domain). Qwen3.5-397B-A17B leads the official overall board at 84.43/81.5/97.81 across domains, per a secondary roundup citing the official site. Qwen3.5-35B-A3B 81.2 and 27B 79 are third-party aggregator numbers (Codesota), unverified. **Gemma 4's own card** reports Tau2 (avg over 3) by size: E2B 24.5%, E4B 42.2%, 12B Unified 69.0%, 26B-A4B 68.2% (its 31B dense model, not a Skink candidate: 76.9%) — a real, vendor-published, size-stratified number, directly comparable across the Gemma 4 family. Mistral Small 4 (not a Skink candidate) 41.2 on Telecom (Artificial Analysis via BenchLM). LFM2.5-8B-A1B 88.1 on Telecom (BenchLM), notably high for its size. **Qwen3.6-35B-A3B's own release table reports TAU3-Bench**, a different, newer benchmark than TAU2: Qwen3.6-35B-A3B 67.2, versus Qwen3.5-35B-A3B 68.9 and Qwen3.5-27B 68.4 — by Qwen's own numbers, the newer 3.6 model is not clearly ahead of 3.5 on this metric. That's a reason not to assume "newer Tier B reference" automatically means "better at tool use." |
| WebArena / Mind2Web / BrowserGym / WorkArena | Real or simulated websites, DOM/state-graded, closest to Skink's "open a real page and act" shape | Closest in spirit, but every example found uses a fine-tuned or much larger model, and most drop tool-calling as the action interface entirely | WebChallenger (June 2026, 32B LLM + 7B VLM, no fine-tuning) scores 56.3% WebArena / 51.0% Online-Mind2Web / 70.9% WorkArena, but replaces tool calls with picking a numbered candidate action — a different interface than Skink's ref-based `act`/`point`. An April 2026 structured-distillation paper reports 41.5% WebArena for a **fine-tuned** Qwen3.5-9B student (teacher: Gemini 3 Pro) — not the stock chat checkpoint above, so it doesn't transfer to "Qwen3.5-9B is good at this out of the box." OpenWebRL-4B (§1) is evaluated on live-web tasks, not WebArena. |

No source in this round measured tool-calling accuracy specifically on
Mind2Web or WebArena for any stock Tier A/B candidate — matching SKK-151's
conclusion that small-model, generic-page-tool, consumer-hardware web use
isn't covered together anywhere found.

## 3. Running in goose's local engine

Goose's bundled local backend is `crates/oi-kit-local-inference/src/llamacpp/mod.rs`,
on top of `llama-cpp-2`/`llama-cpp-sys-2` pinned at exactly `=0.1.146` (root
`Cargo.toml` lines 104-106). There's a second, MLX-based backend
(`src/mlx.rs`) for Apple Silicon safetensors models, handled separately from
the GGUF/llama.cpp path.

### How goose decides native vs. emulated tool calling

For llama.cpp, `supports_native_tool_calling` (`llamacpp/mod.rs:64-112`) does
a **dry run**: it calls llama.cpp's own `apply_chat_template_oaicompat` with
the request's tools and checks whether the result carries a non-empty
`parser` and `parse_tool_calls: true` (`template_result_supports_native_tool_calling`,
line 56). This delegates entirely to llama.cpp's own chat-template/grammar
system — the same `common_chat_templates` machinery Ollama's own tool-call
parsing sits on top of — so whether a model gets native tool calling in
Skink depends on whether **this exact build of llama.cpp** recognizes that
model's embedded Jinja chat template (or a `tool_use`-named template) as one
of its built-in tool-call formats. In `ToolCallingMode::Auto` (the default,
`model.rs:35-40`), native is used only if that dry run succeeds; otherwise
goose falls back to **emulated** tools: a tiny-model system prompt asking
the model to write `$ shell commands`, `` ```execute_javascript `` fences, or
XML `<function=...><parameter=...>` blocks (`tool_emulation.rs`), parsed
back into tool calls by `native_tool_parsing.rs` and `tool_emulation.rs`'s
streaming fence parser. A user can force either path via
`ToolCallingMode::ForceNative` / `ForceEmulated`.

The MLX backend (`mlx.rs:196-206`) is less adaptive: **`Auto` and
`ForceEmulated` both map to emulated tool calling**; only `ForceNative` gets
the native path, and there's no chat-template dry run for MLX models at
all. This matters only for safetensors-format Apple MLX models, not the
GGUF models in the tables above — but it means an MLX model never gets
native tool calling unless a user explicitly forces it.

### What llama.cpp build is pinned — verified directly

`llama-cpp-sys-2` 0.1.146 was published 2026-04-30
([crates.io API](https://crates.io/api/v1/crates/llama-cpp-sys-2/0.1.146)),
at `utilityai/llama-cpp-rs` commit
`4afdaf0782ef7f3254a186a7ff67a1c7491c6dce` (confirmed from the published
crate's own `.cargo_vcs_info.json` on docs.rs). That commit's vendored
`llama.cpp` git submodule points to
[`e21cdc11a0461d8b0cbd28cc356d993bf6be7282`](https://github.com/ggml-org/llama.cpp/tree/e21cdc11a0461d8b0cbd28cc356d993bf6be7282)
(confirmed via the GitHub Contents API), dated **2026-04-13**, titled
**"common/gemma4: handle parsing edge cases (#21760)"** (confirmed via the
GitHub Commits API). So the pin is a Gemma-4-specific llama.cpp parsing
*fix*, not just "some build from around then" — Gemma 4 support had already
landed and was being actively hardened right at the pinned commit.

### Per-candidate architecture support — verified PR merge dates

All dates below are each PR's `merged_at` from the GitHub API, checked
directly against the **2026-04-13** pin date above (not estimated from
release notes):

| Model / architecture | llama.cpp PR | Merged | Relative to the pin |
|---|---|---|---|
| Qwen3 / Qwen3MoE (base for 3.5/3.6) | [#12828](https://github.com/ggml-org/llama.cpp/pull/12828) "Support Qwen3 and Qwen3MoE" | 2025-04-09 | Well before |
| Granite 4.x hybrid (Mamba2/MoE) | [#13550](https://github.com/ggml-org/llama.cpp/pull/13550) "Granite Four" | 2025-07-11 | Well before. (Granite 4.1 itself reportedly reverted to a plain dense transformer rather than 4.0's hybrid design — see §1 — so it may not even need this code path.) |
| gpt-oss (Harmony format) | [#15091](https://github.com/ggml-org/llama.cpp/pull/15091) "llama: add gpt-oss" | 2025-08-05 | Well before |
| Qwen3.5 (shares an architecture tag with 3.6) | [#19468](https://github.com/ggml-org/llama.cpp/pull/19468) "support qwen3.5 series" | 2026-02-10 | Before |
| Gemma 4 (E2B/E4B/12B/26B-A4B) | [#21309](https://github.com/ggml-org/llama.cpp/pull/21309) "model: support gemma 4" | 2026-04-02 | Before, but by only **11 days** — the pinned commit is itself a follow-up fix to this PR |
| Qwen3.6 **MTP** GGUFs specifically | [#22673](https://github.com/ggml-org/llama.cpp/pull/22673) "llama + spec: MTP Support" | 2026-05-16 | **After** — an MTP-tagged file would likely fail to load on this pin; the plain (non-MTP) Qwen3.6-35B-A3B file is architecturally the same family as Qwen3.5 and predates the pin |

This folder's own eval `README.md` is consistent with this table: Gemma 4
(all four sizes) and Qwen3.5 (9B, 4B) both ran as **local** rows (no Ollama
tag), i.e. through this exact backend. Granite 4.1 (3B, 8B) and Ministral 3
(3B, 8B) also ran locally — Ministral's Mistral-family chat template has
long been in llama.cpp's built-in template list
(`is_legacy_builtin_template_name`, `llamacpp/mod.rs:127-183`, includes
`mistral-v7`/`mistral-v7-tekken`). **Qwen3.6-35B-A3B and gpt-oss-20b were
only ever tested through Ollama in that README, never through goose's own
local backend** — so "Qwen3.6 did well tonight" is evidence about Ollama's
tool-call handling specifically, not yet about goose's pinned llama.cpp.
Given the architecture landed well before the pin, there's no known
architectural reason it wouldn't also work locally, but this hasn't been
run.

### Known fragility in native tool-call parsing, not just architecture support

Loading a model and getting *reliable* native tool calls from it are
different bars. Two specific risks turned up:

- **Gemma 4:** an open llama.cpp issue,
  [#22786](https://github.com/ggml-org/llama.cpp/issues/22786), reports a
  Gemma 4 E4B tool call returned as plain content instead of being parsed,
  with a non-maintainer comment guessing at a wrong-format mismatch after a
  tool result. No maintainer confirmation of root cause was found. This is
  exactly the kind of silent-fallback failure that would look like "the
  model just didn't call the tool," which matches one of tonight's five
  failure modes.
- **Qwen3.5/3.6 (MoE):** community reports (a HF discussion thread on
  froggeric's fixed-template repo) say recent llama.cpp builds can
  auto-derive a tool-call parser from the embedded chat template, but
  multiple independent users report llama.cpp's OpenAI-compatible server
  failing to parse Qwen's own XML tool-call format reliably, and recommend
  forcing Hermes-style JSON via a `chat-template-kwargs` override. No
  official llama.cpp release note confirms a build where this became
  reliable — treat Qwen3.5/3.6 native tool calling as real but fragile
  without a template workaround, not a settled yes.

### MLX as a second local route on Apple Silicon

4-bit MLX builds exist under the `mlx-community` org (confirmed via the HF
API this round) for every Tier A/B candidate checked: Gemma 4 E4B/E2B/26B-A4B,
Qwen3.6-35B-A3B, Granite 4.1 (3B and 8B), Ministral 3 (3B/8B/14B), and
gpt-oss-20b. As noted above, goose's MLX backend's `Auto` mode always
emulates tool calls rather than doing llama.cpp's dry-run check — so running
a model through MLX instead of GGUF trades (likely) faster Apple Silicon
inference for tool calling that's emulated by default unless a user forces
`ForceNative`.

### Ollama as a third route

Everything in the Tier A/B tables that this folder's eval already ran via
Ollama (`gemma4:e4b`, `qwen3.6:35b`, `qwen3-coder:30b`, gpt-oss-20b, Granite
4.1 3B/8B, Ministral 3 3B/8B, Gemma 4 E2B, Qwen 2.5 3B, Llama 3.2 3B — see
`README.md`'s results table) is evidence Ollama can serve that model.
Ollama runs its own, independently-updated llama.cpp fork, so its
compatibility can differ from goose's exact pin — which is the main reason
Qwen3.6-35B-A3B's good showing tonight doesn't yet say anything about
goose's own local backend. This round didn't check Ollama's library
directly for Phi-4-mini, SmolLM3, or the newest Qwen3.8/Gemma-4-31B models;
`ollama.com/library` is the place to check next.

## 4. Shortlist for the eval

### Tier A (16 GB Macs)

| Model | Why |
|---|---|
| **Gemma 4 E4B** (baseline) | Already the suggested model; tonight's five failures are the reason for this whole spike, so it stays in the comparison set |
| Gemma 4 E2B | Same family, same confirmed llama.cpp support, smaller (2.9 GB) — worth knowing whether the smaller sibling does better or worse than E4B on tonight's failure modes |
| Qwen3.5-9B | Confirmed to run locally already; best directly-sourced BFCL-v4/tau2-bench numbers of any Tier A model found |
| Ministral 3 8B | Confirmed to run locally; Apache 2.0, explicit tool-call parser in Mistral's own serving docs — worth testing against Gemma's skill-as-tool and search-trust failures specifically |
| Granite 4.1 8B | Confirmed to run locally; highest single-vendor BFCL v3 score among Tier A candidates with an official number (68.27), and close to the ceiling without exceeding it |

### Tier B (32 GB+)

| Model | Why |
|---|---|
| **Qwen3.6-35B-A3B** (reference) | Already handled tonight's five prompts well in the real app; stays as the bar the others are measured against — but see §3: it's untested on goose's own local backend, only on Ollama |
| Gemma 4 26B-A4B | Same family as the Tier A baseline at MoE scale; already in this folder's eval table (3/3 on most tasks) — worth a rerun under the newer "refs are for tools only" wording |
| gpt-oss-20b | Smallest Tier B download (11.3 GB); Harmony format has a dedicated llama.cpp handler, which may be more reliable than Gemma 4's fragile native parsing (§3) at the "don't hide a call in a shell command" failure mode specifically |
| Mistral Small 3.2 24B | Fits a 24 GB machine with room (13.3 GB); long-standing native tool calling and no Skink eval row yet, widening the comparison beyond the Qwen/Gemma/gpt-oss cluster |
| Qwen3.8-27B | localmodel.run's own top pick for 32-48 GB Macs (15.4 GB here); worth a run precisely because its tool-call format is less clearly documented than Qwen3.5/3.6's — a good test of whether that matters in practice |

## 5. Open questions and risks

- **Licenses.** Gemma's license is a custom "Gemma license," not
  OSI-approved — same as the current baseline, not a new risk for Gemma
  candidates, but it differs from Qwen3.5/3.6/3.8, Ministral 3, Granite 4.1,
  SmolLM3, Mistral Small, and gpt-oss, which are all Apache 2.0. Llama 3.2
  3B's Community License is the most restrictive here (a >700M-MAU clause);
  Skink already avoids shipping it as the default.
- **4-bit quantization quality at small sizes.** None of this round's
  sources measured Q4_K_M-specific degradation for tool-calling tasks
  specifically (as opposed to general benchmarks at full precision). Smaller
  dense models (SmolLM3-3B at 1.8 GB, Ministral 3 3B at 2.0 GB) are more
  likely to show quantization-sensitive tool-call breakage than the
  already-tested 4B-9B range, matching the general pattern in this folder's
  own README (every sub-3B model in its results table failed at least "act"
  or "find").
- **Memory headroom on 16 GB.** `catalog.ts` requires 15 GiB free for Gemma
  4 E4B's 4.6 GB download alone, already most of a 16 GB machine's usable
  memory once the OS, Electron, and goose's own process are running. Any
  Tier A candidate above ~5 GB (Gemma 4 12B at 6.6 GB, here) risks the same
  or worse headroom problem and wasn't designed around that cutoff.
- **Native tool-call reliability, not just support.** §3's Gemma 4 and
  Qwen3.5/3.6 fragility reports matter more than the architecture-support
  table alone: a model can load and still silently fall back to answering
  in plain text instead of calling a tool, which looks identical to several
  of tonight's five failures. This is a reason to run the eval with
  `ToolCallingMode` forced both ways for any shortlisted model, not just
  `Auto`.
- **Qwen-AgentWorld and Flint are traps, not candidates.** Both are real,
  both fit a memory-fit calculator's idea of "this size," and neither is a
  tool-calling agent backbone for Skink's job: Qwen-AgentWorld is a world
  *simulator*, and Flint doesn't document tool calling on its own model
  card. Worth naming so nobody re-discovers them and assumes "listed on
  localmodel.run" means "suitable."
- **Benchmark mismatch, restated.** Every number in §2 is a single-call or
  scripted-domain benchmark; none test Skink's actual loop (open a real
  page, read a snapshot, point or act by ref, chain that across turns, and
  not hallucinate when a title-only match isn't the real answer). The only
  way to settle which Tier A/B candidate actually fixes tonight's five
  failures is `distro/model-eval/eval.sh` itself, ideally extended with
  tasks that reproduce each of the five specifically: a skill-named-as-tool
  case, a title-only-match trap, a "must open the browser, not a hidden
  shell search" case, a "don't just repeat the AI Overview" case, and the
  GTA 6 refusal case.
- **Could not verify in this round:** an authoritative BFCL v4 score for
  Ministral 3 or Llama 3.2 3B; whether gpt-oss's reported ~67-68% BFCL
  figure is for the 20b or 120b variant; Granite 4.1's served context length
  (128K vs. 512K, conflicting sources); Gemma 4 12B's and several
  localmodel.run leads' exact release dates; Ministral 3 3B's context
  length specifically; whether Qwen3.6-35B-A3B's non-MTP GGUF actually loads
  under goose's local backend today (only tested via Ollama); Mistral Small
  3.2 24B's authoritative context length (three conflicting numbers found);
  and anything about "Noodle" beyond localmodel.run's own description of it.
