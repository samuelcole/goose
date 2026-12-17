---
name: start
model: sonnet
description: Resolve and claim one ready Skink task before building. Check Linear scope, human gates, dependencies, existing PRs and competing claims; isolate a worktree and write the scope ledger. Use for an SKK number, a plain-English build request, or choosing the next task.
---

# Start

Rules: [the workflow](../../../distro/agent-workflow.md). This skill prepares a task's scope, a worktree and a ledger, and records a claim in Linear. Then it invokes **orchestrate**.

1. **Resolve the request.** Skink's tracker is team `SKK` in Mozilla's Linear workspace (`linear.app/mozillaorg`), through the `linear-server-mozilla` MCP server.
   - Check the workspace once per session (`whoami`), not once per task: it must be Mozilla, and team `SKK` must be reachable. Never use another Linear connection for Skink work, even if one is available. If `SKK` can't be reached, say so and prepare locally with no remote claim.
   - With an SKK number, read the issue, its comments and its relations. For a plain-English request, search and explain the match.
   - With no task, list **Todo** yourself: one `list_issues` call (team `SKK`, state Todo), summaries only. Todo holds only what merge or filing judged next in its project, so it is already the short list. Offer it grouped by project, at most two lines per issue, and wait. Read the chosen issue in full, with its comments and relations, only after the maintainer picks.
   - If Todo is empty, or the maintainer asks for the backlog, hand Backlog to one read-only scout (Claude Code: `skink-scout`). Brief it to read Linear only and return at most eight candidates. For each, it reports the project, labels, blockers and their states, the newest claim comment, and what the issue blocks. Rank them yourself against step 2, offer a short list, and wait.
   - With the Todo list, also list projects **In Progress** and In Progress issues. A project with neither a Todo nor an In Progress issue is stalled (Upkeep and Offer upstream excepted): name it, with what would restart it (an issue to promote, or a decision to cancel it).
   - Create an issue only for work the maintainer has authorized. A suggestion is not permission. File it as the workflow's [filing rules](../../../distro/agent-workflow.md#work-streams-and-filing-issues) say.
   - In Codex, once one issue is selected and confirmed in Linear, name the current thread `SKK-<n> — <short issue title>` with the Codex app tool `set_thread_title`. Use the current thread ID (`CODEX_THREAD_ID`) and verify the title with `read_thread` (`includeTurns: false`). Leave the title alone while listing candidates or waiting for a choice. If the app tools or thread ID are unavailable, continue intake without guessing a thread.
2. **Check readiness.** A Todo issue was judged ready when it was put there: unblocked, no question for the maintainer. Don't re-derive that. Check only that it has no **Needs human** label; step 4 rereads the claim. A Backlog issue, or one named by number, needs the full check: prerequisites delivered (Canceled or Duplicate blockers don't count), no live claim, and no **Needs human** label or unanswered human question. Say what would make blocked work ready.
3. **Check reality.** Fetch both remotes, then run these in one shell call:

   ```sh
   gh pr list --repo samuelcole/goose --search 'SKK-<n> in:body' --state all
   git branch -a --list '*skk-<n>-*' '*skk-<n>'
   git worktree list | grep -iE 'skk-<n>([^0-9]|$)'
   git log fork/skink --oneline -E -i --grep 'SKK-<n>([^0-9]|$)'
   ```

   Searches match prefixes (SKK-1 finds SKK-12), so a hit counts only when its number is exactly `<n>`. Also read any PR links attached to the issue. Read further only on a hit.
   - A Backlog issue with a ready PR is resumed, not rebuilt.
   - An issue that's In Review, or In Progress with a live coordinator, isn't yours.
   - Work that's already delivered gets evidence and reconciliation, not a rebuild.
4. **Claim.** If the issue has no project, put it in one first, as the filing rules say, and set that project to **In Progress**. Read the status and the newest claim comment again. Then post the claim in the [workflow's format](../../../distro/agent-workflow.md#ownership) and move the issue to In Progress. In Rex, the session ID names the pane too: `rex:<REX_SESSION uuid>/<REX_BLOCK uuid>`. If someone else owns it, stop. A claim over 24 hours old with no commit or comment is abandoned; take it over with a note.
5. **Isolate.** Never switch the shared root checkout.
   - The workflow's [known pitfalls](../../../distro/agent-workflow.md#known-pitfalls) are already in your context; don't re-read them. The ones that bite during setup: `CARGO_TARGET_DIR` must be absolute, `ui/` needs `pnpm install` before `just check-acp-artifacts`, and never `git stash`.
   - Fetch, then create the branch and worktree in one step. Base on `fork/skink` unless the issue says the change should stay upstreamable (see [branches](../../../distro/agent-workflow.md#repositories-and-branches)). `--no-track` keeps the branch from tracking the base, so the first `git push -u fork` sets the right upstream:

     ```sh
     git fetch fork && git fetch origin
     git worktree add --no-track -b sam/skk-<n>-<slug> ../goose-wt/skk-<n>-<slug> fork/skink
     cd ../goose-wt/skk-<n>-<slug>
     source bin/activate-hermit
     export CARGO_TARGET_DIR="$(cd .. && pwd)/target-skk-<n>-<slug>"   # absolute: see pitfalls
     (cd ui && pnpm install)                       # if you'll touch or check the desktop app
     (cd ui && pnpm --filter @aaif/goose-acp-client run build)
     ```

   - Don't silence the install, and don't skip install scripts to get past a failure. If it still fails, stop and record the error in the ledger.
   - To compare against the base, add a detached worktree at the base SHA. Never use `git stash`.
   - Record in the ledger the ports and the `GOOSE_PATH_ROOT` data directory you'll use.
   - Use absolute paths in every brief.
   - Name the current tab after the task where the harness allows. In Rex a tab is a window: `rex window rename "$(rex block inspect "$REX_BLOCK" | awk '/^window:/{print $2}')" skk-<n>-<slug>`. Never rename the Rex session; every tab shares it.
6. **Write the ledger** in the SKK description, using the workflow's [template](../../../distro/agent-workflow.md#ledger): outcomes, exclusions, base SHA, worktree, acceptance source, expected files and size, and open decisions. Anything on the [maintainer-decides list](../../../distro/agent-workflow.md#what-the-maintainer-decides) goes to the maintainer before coding. Keep the human-readable issue text at the top, and put the ledger in a collapsed `+++ Ledger` section at the end.
7. **Hand off** by invoking the **orchestrate** skill, which sizes the work. Don't carry on building inside this skill. Intake alone finishes nothing, unless the request was explicitly intake-only.

If you pause or abandon the work, save the ledger and return the claim to Backlog.
