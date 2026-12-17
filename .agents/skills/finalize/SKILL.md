---
name: finalize
description: Review and verify a Skink change against its acceptance at an exact head, update docs and the Linear ledger, open a PR on the fork that stands on its own and stop for the maintainer's decision. Never authorizes its own merge.
---

# Finalize

Rules: [the workflow](../../../distro/agent-workflow.md). This is the gate between a builder's claim and the maintainer's decision. It never consents to a merge.

1. **Freeze the scope.** Record the base and head, and `git diff <base>...HEAD`. Record uncommitted work separately. Review the whole change against the current SKK acceptance. Any later push reopens the claims it touches.
2. **Review at the workflow's tier.** At standard tier, dispatch one fresh [skink-finder](../../../distro/harness-agents.md#codex) with **correctness** first, and copy, docs, coverage and effects in other files second. Add finders only for distinct risk areas. What pages can reach, memory, permissions, secrets and the ACP protocol are deep at minimum. Report a review you did yourself as self-review. Record the tier, why, and what actually ran.
3. **Triage and repair.** Each finding needs a file, line, failure scenario and evidence. Classify it as required, regression, adjacent flaw, or disproved. Confirm it in the checkout before fixing. Fix adjacent flaws here under the workflow's [leave-it-better rule](../../../distro/agent-workflow.md#leave-it-better-than-you-found-it); ticket only what that rule excludes. Material fixes get reviewed again within their scope.
4. **Review coverage.** Map each required outcome and each changed behavior to a test at the right boundary. Add missing edge, failure and regression cases. Cite the recorded red for each regression test. Record the mapping and the gaps. A material gap blocks readiness unless the maintainer accepts it.
5. **Run the final gates** in the workflow, at the exact head (for `skink-gecko`, the gates in its `AGENTS.md`). Record the commands and results. Record each command's own exit code (`cmd > log 2>&1; echo "exit=$?" >> log`), never through a pipe, and treat anything but 0 as failed, whatever its summary says ([pitfall](../../../distro/agent-workflow.md#known-pitfalls)). Skips, timeouts and unrelated failures are named gaps, not passes.
6. **Use the change where it's visible.** Run the app with a throwaway `GOOSE_PATH_ROOT` and a real model, do the real interaction, and read the logs and the DevTools console. For web pane and fragment work, use a real page.
7. **Check what's public.** Read the diff, the commit messages and the PR text you're about to publish for non-public partner material, internal-only detail, tokens and personal data. The repo is public.
8. **Update docs and lessons.** Put new and changed behavior into the area docs, preferring `distro/` for Skink-only behavior. Put process lessons into `distro/agent-workflow.md` or the relevant skill. Say when nothing needs updating.
9. **Package.** If publishing is authorized: commit through normal hooks, push to `fork`, and open one PR with `gh pr create --repo samuelcole/goose --base skink`. Gecko work pushes to `samuelcole/skink-gecko` and opens its PR with `--repo samuelcole/skink-gecko --base main`. Never push to either base branch directly.
   - The title has no ticket ID. The body has `Fixes SKK-<n>`.
   - The body covers the problem, the change, the testing (including what wasn't tested), the upstream files touched and why, and what's left.
   - List every flaw fixed along the way under **Also fixed**.
   - Mention other tickets with a few words of description.
   - No security detail from internal tickets.

   Without authorization, preserve the branch and ask.
10. **Present.** Update the ledger with the PR, head and evidence. Attach the PR link to the issue, and move it to **In Review**. Give a verdict, **READY FOR REVIEW** or **BLOCKED: <reason>**, and stop.
