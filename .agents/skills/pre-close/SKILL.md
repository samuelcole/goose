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
4. **Handoff test.** A fresh session knows only what `/start` and `/merge` find: SKK issues, their ledgers and comments, and the repo's docs. It never sees this chat, a PR thread, or this harness's memory. List everything this session leaves behind: remaining and promised work, worker threads, review findings, open decisions, the next step on each PR, and lessons learned. Then deal with each one before closing:
   - do it now, if it's small and inside the claimed scope;
   - record it in the open issue's ledger, with what's left and how to resume;
   - file a Backlog issue for remaining work no issue covers. Recording known work doesn't need separate authorization; starting it does;
   - write a lesson into `distro/agent-workflow.md`, an area doc or the relevant skill, or into the ledger if that change can't land yet.

   For each issue this session finished or worked on, also check its work stream, as [merge](../merge/SKILL.md) does: the next issue is named and linked on it, or the stream is recorded as complete, or the maintainer dropped it. A stream with none of these is an unrecorded item.

   An item counts as recorded only when you've written it there yourself, not when you've listed it in your report. If any item can't be recorded yet, for example because Linear is down or it needs an answer only the maintainer can give, the session isn't closed: ask, or report it as the open gap.
5. **Processes.** Stop the servers and app instances you started, by their launcher or by a PID you've confirmed from its command, working directory and port. Check the listeners afterwards. Leave Ollama and Otari running unless this session started them.
6. **Artifacts.** Put sanitized evidence into `~/.skink-dev/evidence/SKK-<n>/` and the issue. Delete the temporary data directories you made. Remove only clean, integrated worker worktrees, and only when no process runs from them: `pgrep -fl <path> && { echo "running in <path>"; exit 1; }` before `git worktree remove <path>`. Never delete unique work, remote branches, `~/.config/goose/` or the desktop app's data.
7. **Unmerged work.** Be very reluctant to close a session with unmerged work: an open PR, a pushed branch with no PR, or commits nobody has reviewed. Recording it isn't enough here. Before closing, name each piece of unmerged work to the maintainer and ask what to do: approve it and merge it now, keep working on it, or park it. Only parking closes the session, and only as the maintainer's explicit choice. Write it into the ledger as "parked by <maintainer>, <date>", with what's left. Never park by default, and never treat the maintainer's silence or a request to end the session as that choice.
8. **Retitle.** Only after the handoff test passes and no unmerged work is left except what the maintainer parked. Start named this tab `skk-<n>-<slug>`. Rename it `closed-skk-<n>` so the name stops claiming live work: `closed-skk-<n>-skk-<m>` for several issues, `closed` when there was none. If anything is unrecorded, keep the live name and say why the session isn't closed. In Rex: `rex window rename "$(rex block inspect "$REX_BLOCK" | awk '/^window:/{print $2}')" closed-skk-<n>`. Never rename the Rex session.

Report the PR state, the claims released or handed over, the next issue in each work stream (or that the stream is complete or dropped), the work preserved, where each remaining item is recorded (issue or doc), and the resources stopped. A next step that's only in the report isn't recorded. Complete means delivered with evidence; parked means parked. Never merge, publish or discard work to tidy a handoff.
