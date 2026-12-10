---
name: merge
description: Land a Skink PR the maintainer has explicitly approved. Recheck the head, rerun the gates, squash into skink with a head guard, reconcile Linear and resources, and bring the root checkout up to date. Only the maintainer's approval starts this.
---

# Merge

Rules: [the workflow](../../../distro/agent-workflow.md). Approval is the maintainer's GitHub review, the maintainer's Linear comment naming the PR, or the maintainer's words in this session. Nothing else counts. If the target or the consent is unclear, ask first.

1. **Identify the approved work.** Find the PR number and its current head on `samuelcole/goose`. Read the finalize ledger and the maintainer's actual instruction. Approval of one PR doesn't cover others. If there's no finalize record, run finalize first.
2. **Recheck the head.** Fetch without touching the shared root. Confirm that the PR is open, targets `skink`, and is mergeable; that it has no unresolved required findings and its dependencies are merged; and that the evidence describes this exact head. A changed head needs fresh evidence and the maintainer's approval again.
3. **Rerun the gates** from the workflow on the approved head, in a clean worktree. A failure stops the merge, whatever the ledger says. A repair returns to finalize.
4. **Say what else it needs.** Nothing deploys on merge. Name anything that needs a separate act, such as a release build or offering a change upstream. A merge authorizes none of those.
5. **Merge the named head.** Squash by default. Write the subject and body from `git diff <base>...<approved-head>`, not from the commit list. Keep `Fixes SKK-<n>` in the body, and name each **Also fixed** item. Run `gh pr merge <n> --repo samuelcole/goose --squash --match-head-commit <head> --subject ... --body ...`. No admin override, force-push, or fallback when a guard fails. Verify the landed commit and its message.
6. **Reconcile.**
   - Comment on the SKK issue with the approved head, the landed commit, the checks run, and remaining work.
   - Move the issue to Done only when its required outcome is delivered. Partial work stays partial, with next actions recorded.
   - If goose should take the change too, file a separate **Upstream** issue for offering it, as the workflow's [Human-only work](../../../distro/agent-workflow.md#human-only-work) section describes. Don't keep the delivered issue open for that.
   - Account for workers, servers, data directories and worktrees. Remove only clean, integrated work.
   - Report merged and verified separately.
7. **Bring the root checkout up to date.** Sessions load skills and the workflow from the shared root checkout, so it should match `skink` after a merge. Find it with `ROOT=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")`. Run `git fetch fork`, then, only if `git -C "$ROOT" symbolic-ref --short HEAD` is `skink` and `git -C "$ROOT" status --porcelain --untracked-files=no` is empty, run `git -C "$ROOT" merge --ff-only fork/skink`. Otherwise, or if the fast-forward refuses, leave the root as it is and report its branch and why. The root may hold the maintainer's own work: never stash, reset, switch branches, or commit there. Don't use `git sync` (`git town sync`) for this: with tag syncing on it pushes upstream's tags to the fork, which starts upstream's release workflows there.

A merge is the maintainer's judgment. The agent carries it out and records it.
