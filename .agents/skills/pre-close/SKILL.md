---
name: pre-close
description: Termination cleanup, run only when the user asks to exit the session or erase its context. Preserve work and evidence, release this session's claims, stop only owned processes and restore shared resources. Never a completion verdict.
---

# Pre-close

Rules: [the workflow](../../../distro/agent-workflow.md). Run this when the user asks to end the session, and only then. Waiting on a merge, a blocker or the end of a reply doesn't count. Once every requested outcome is delivered you may offer it, and run it only if accepted.

List this session's resources from its ledger: claimed SKK issues, workers, branches, worktrees and their target directories, PRs, server PIDs and ports, `GOOSE_PATH_ROOT` data directories, and temporary files. Anything that isn't yours isn't yours to clean. No broad `pkill`, `git clean` or resets, and never stop the user's own goose.

1. **Workers.** Collect their reports, and account for every one. A running worker needs a live coordinator who accepts it, or the maintainer's decision; don't kill it.
2. **Git.** For each checkout you own, record `git status --short`, the branch, the upstream and any unpushed commits. Preserve uncommitted and unique work. Commit and push only with existing authorization; otherwise record where the work is. Never switch the shared root, and never `stash` or `stash pop` as cleanup.
3. **Claims.** Set each of this session's issues to its true state:
   - In Review for a ready PR;
   - Backlog for blocked or incomplete work, with what's in the way and how to resume;
   - In Progress only for a named live worker who accepted it.

   Leave other sessions' claims alone.
4. **Promises.** Reconcile every worker thread, review finding and promised follow-up. Remaining work goes in the open issue's ledger, or an authorized follow-up issue, not in chat. Name anything not recorded as an open handoff gap.
5. **Processes.** Stop the servers and app instances you started, by their launcher or by a PID you've confirmed from its command, working directory and port. Check the listeners afterwards. Leave Ollama and Otari running unless this session started them.
6. **Artifacts.** Put sanitized evidence into `~/.skink-dev/evidence/SKK-<n>/` and the issue. Delete the temporary data directories you made. Remove only clean, integrated worker worktrees. Never delete unique work, remote branches, `~/.config/goose/` or the desktop app's data.
7. **Retitle.** Start named this tab `skk-<n>-<slug>`. Rename it `closed-skk-<n>` so the name stops claiming live work: `closed-skk-<n>-skk-<m>` for several issues, `closed` when there was none. Do this last, after the other steps succeed. In Rex: `rex window rename "$(rex block inspect "$REX_BLOCK" | awk '/^window:/{print $2}')" closed-skk-<n>`. Never rename the Rex session.

Report the PR state, the claims released or handed over, the work preserved, the next actions, and the resources stopped. Complete means delivered with evidence; parked means parked. Never merge, publish or discard work to tidy a handoff.
