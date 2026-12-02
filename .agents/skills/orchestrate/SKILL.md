---
name: orchestrate
description: Plan and build a claimed Skink task in thin end-to-end units. Route mechanical work to smaller workers, keep design and contract decisions with the coordinator, capture red before green, integrate verified work. Works serially when delegation is unavailable.
---

# Orchestrate

Rules: [the workflow](../../../distro/agent-workflow.md). Worker briefs: [roles](../../roles/README.md). This skill requires a start ledger and a live claim.

## Plan

Read the routed docs and the actual code. Write the smallest complete path to acceptance, with a named consumer and no speculative foundation.

- One coherent unit stays inline.
- Split only at real boundaries: the Rust core, the desktop app, the ACP types between them, an MCP extension, docs. Record each unit's outcome, files, dependencies and owner.
- Create child SKK issues only for units that are handed off independently.
- Prefer changes in `distro/` or new files over edits to upstream files. Record every upstream file you must touch, and why.
- Open product, protocol or trust-boundary questions go to the maintainer now.

## Dispatch

Match the role to the work:

| Role | Work |
| --- | --- |
| scout | reconnaissance |
| planner | uncertain decomposition |
| mechanical-builder | decided edits |
| builder | design-sensitive work |
| finder | one review angle |
| verifier | adversarial acceptance |

- Announce the role and model that actually ran. Without spawning, run the passes one after another and say so.
- Spawn the `skink-*` presets, never a built-in general-purpose agent. Pass no model override: the preset's model is the budget ([harness bindings](../../../distro/harness-agents.md)). Raising one is the maintainer's call.

Every brief carries:

- the SKK unit and its parent;
- the outcome and non-goals;
- settled decisions and routed docs;
- the invariants;
- repo, absolute worktree, branch and base;
- exclusive files;
- ports, the `GOOSE_PATH_ROOT` data directory and the `CARGO_TARGET_DIR`;
- the acceptance source and the red test;
- the checks, and the evidence path (`~/.skink-dev/evidence/SKK-<n>/`);
- stop conditions;
- the expected report: SHA, dirty state, receipts, limits.

Workers are leaves: no fan-out, product decisions, PRs, merges or tracker edits. Each writer gets its own initialized worktree off the integration branch. Take turns with shared files and ports, and limit concurrency to what the machine can build: a Rust build per worktree is heavy. Stop an in-flight worker only on the maintainer's decision or an accepted checkpoint, not on a hunch.

## Build

1. **Red, recorded.** Write the failing test at the real boundary and commit it, or paste its failing output into the ledger. Use a Rust test for the core (prefer a crate's `tests/` folder), vitest for the desktop app, and Playwright for the running app. Where no harness reaches the behavior, record a scripted reproduction. For docs-only work, use content and link checks.
2. **Implement** only the ledger. Mechanical workers escalate any undecided API, protocol, trust-boundary or UX choice. When ACP types change, regenerate (`just generate-acp-types`) and rebuild the ACP client; never edit generated files.
3. **Verify** against acceptance, preferably with an independent verifier that reruns the checks and reads the code. Look at visible behavior in the running app, with a throwaway `GOOSE_PATH_ROOT`. Don't weaken assertions.
4. **Gate** each unit READY / BOUNCE / RE-APPROACH. Bugs go back to the builder. Flaws workers report outside their unit are folded in under the workflow's [leave-it-better rule](../../../distro/agent-workflow.md#leave-it-better-than-you-found-it), or ticketed when that rule says so. Apply the workflow's size rule when a threshold is crossed.
5. **Fold** READY units into the feature branch. Review every delegated diff, and reverify shared paths. Remove only clean, integrated worker worktrees, and their target directories.

Keep the ledger current: unit → SHA → evidence → disposition. Continue into **finalize** over the whole change without re-asking. Never invoke merge.
