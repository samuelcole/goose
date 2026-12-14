---
name: sync-upstream
description: Bring upstream goose into Skink. Fast-forward main from aaif-goose, merge it into skink, resolve conflicts, rerun the gates and push to the fork. Use when asked to pull, sync or update from upstream.
---

# Sync upstream

Rules: [the workflow](../../../distro/agent-workflow.md). `origin` is upstream goose and is read-only. `fork` is `samuelcole/goose`. Pushing `main` or `skink` publishes to the public fork, so it needs the maintainer's word in this session.

1. **Look first.** Fetch both remotes. Report how far `skink` is ahead of and behind `origin/main`, the merge base, and any open PRs into `skink`. Note uncommitted files in the checkout you'll use.
2. **Fast-forward `main`.** Update `main` to `origin/main` with a fast-forward only. If it can't fast-forward, someone committed to `main`: stop and ask.
3. **Merge into `skink`** in a detached worktree at `fork/skink`, with its own absolute `CARGO_TARGET_DIR`. Always do this, even when the root checkout is on a clean `skink`. Other sessions load skills and docs from the root, and a merge there leaves it mid-merge for the whole gate run. Merge rather than rebase: `skink` is published, and rebasing it would need a force-push.
4. **Resolve conflicts.** Keep both sides' intent. Skink-only code wins only when upstream's change is truly incompatible; record each such case. Conflicts in generated files are resolved by regenerating them (`just generate-acp-types`), not by hand.
5. **Check.** Rebuild the ACP client (`(cd ui && pnpm --filter @aaif/goose-acp-client run build)`), then run at least `cargo check` on the workspace and the desktop `lint:check`. Run the full final gates when the merge touched Skink's own code. Record what ran and what didn't.
6. **Commit and push.** Commit the merge with its default message, plus a line per resolved conflict. With the maintainer's word, push `main` and the worktree's `HEAD:skink` to `fork`. PRs often land on `fork/skink` during a long gate run, so fetch it again right before pushing, and push only if `git merge-base --is-ancestor fork/skink HEAD` holds. If it doesn't, merge `fork/skink` in, rerun the gates its new commits reach, and check again. Then fast-forward the root checkout to `fork/skink`, but only if it's on `skink` with no uncommitted changes, as merge does. Remove the worktree and its target directory, checking first that nothing is running from it.
7. **Report** the number of upstream commits taken, the conflicts and how they were resolved, the checks and their results, and anything upstream changed that affects open SKK work.
