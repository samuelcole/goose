# Portable worker roles

These briefs are the source of truth for each worker role. The thin adapters in `.claude/agents/` and `.codex/agents/` register available roles with their harnesses and read the role from here. See [harness bindings](../../distro/harness-agents.md) for names and models. Without a worker facility, the coordinator reads the brief and runs the pass itself.

| Role | Capability and cost | Authority |
| --- | --- | --- |
| [scout](scout.md) | Small and fast; narrow factual reconnaissance | Read-only, no services |
| [planner](planner.md) | Strong reasoning when the split into units is uncertain | Read-only plan proposal |
| [mechanical-builder](mechanical-builder.md) | Smaller capable model | Assigned, decided edits and checks only |
| [builder](builder.md) | Strong reasoning for design-sensitive work | Assigned unit only |
| [finder](finder.md) | Smaller capable model, one review angle | Read-only source inspection |
| [verifier](verifier.md) | Strong reasoning for acceptance and disputed claims | Source read-only; authorized local checks |

## Mapping to a harness

Check the harness's actual workers and models before dispatch, and announce the role and model that ran. Smaller models take scouting and mechanical work. Stronger reasoning takes planning, new behavior and final verification.

Adapters hold only the description, model, tools and the pointer to the brief. Where the harness can't enforce a restriction, the brief states it. "Read-only" means no source edits; builds still write, which is why the verifier has Bash.

- No spawning: run the passes one after another.
- No model override: say that the inherited model ran.
- No isolation: take turns.
- A review you did yourself is called self-review.

## Every brief carries

- the SKK issue and owner;
- decisions and non-goals;
- relevant docs and the invariants;
- the absolute worktree, branch and base;
- exclusive files;
- acceptance;
- allowed operations;
- ports, the `GOOSE_PATH_ROOT` data directory and the `CARGO_TARGET_DIR`;
- the evidence destination;
- when to escalate.

All workers read `AGENTS.md` and the relevant parts of `distro/agent-workflow.md` in their assigned checkout. The workflow's Contribution Workflow override applies: Skink work doesn't go through the upstream issue board. Workers are leaves: no further delegation, tracker edits, merges, publishing, or scope growth. They report flaws they notice outside their unit, with evidence, so the coordinator can fold them in under the workflow's [leave-it-better rule](../../distro/agent-workflow.md#leave-it-better-than-you-found-it). Builders may fix small ones inside their own files, and report each one.

Return the outcome first, then the exact SHA and uncommitted state, changed files, check receipts, limitations, and any owned resources still running. Missing evidence is reported, not inferred. The coordinator reviews every diff, and owns Linear, integration, publication and the handoff to the maintainer's merge decision.
