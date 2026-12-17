# Native agent bindings

Role behavior lives in [`.agents/roles/`](../.agents/roles/README.md). The files described here register those roles with a harness. Every adapter reads `AGENTS.md`, [the workflow](agent-workflow.md), this document and its role **from the assigned checkout**, then follows the unit brief. A missing file is an escalation, not permission to read another checkout.

The skills live in `.agents/skills/`. `.claude/skills` is a symlink to that directory, so Claude Code discovers the same files.

## Roster

The `skink-` prefix keeps the names from shadowing built-in roles. These are runtime defaults.

| Native agent | Shared role | Claude model / effort | Codex model / effort |
| --- | --- | --- | --- |
| `skink-scout` | `scout` | haiku / medium | — |
| `skink-planner` | `planner` | opus / high | — |
| `skink-mechanical-builder` | `mechanical-builder` | haiku / medium | — |
| `skink-builder` | `builder` | sonnet / high | — |
| `skink-finder` | `finder` | sonnet / medium | inherited / medium |
| `skink-verifier` | `verifier` | opus / high | — |

Model changes go in the adapters and in this table, not in the role briefs. Announce the role and model that actually ran. If a preset overrides a requested model, say so. Don't interrupt an in-flight worker to change tiers.

Coordinators pass no model override: the table is the budget. In Claude Code, built-in agents that aren't presets (general-purpose, Explore) default to Sonnet through `CLAUDE_CODE_SUBAGENT_MODEL` in `.claude/settings.json`. A preset's own model still wins. Explore runs on the parent's model regardless, so pass `model: haiku` when dispatching it.

## Linear access

The scout reads Backlog for **start** when Todo is empty or the maintainer asks; **start** lists Todo itself. Its preset allows read-only tools from an MCP server named `linear-server-mozilla` (`list_issues`, `get_issue`, `list_comments`). The server is defined in the repo's [`.mcp.json`](../.mcp.json), and each person signs in with their Mozilla account on first use. Only members of Mozilla's Linear workspace can sign in. Without access, skip the Linear steps and keep the ledger in the PR description.

## Claude Code

[`.claude/agents/`](../.claude/agents/) holds six Markdown agents. Their frontmatter sets `name`, `description`, `model`, `effort` and `tools`, and their body loads the role. A running session may need a restart to see changes. Dispatch the named agent with the brief from **orchestrate**.

Read-only presets leave out Edit and Write, but their Bash can still write: read-only is an instruction, not a sandbox. The verifier's Bash is for checks that write build artifacts.

## Codex

From the Goose checkout, ask Codex to spawn [skink-finder](../.codex/agents/skink-finder.toml) for an independent review. Include the [worker brief](../.agents/roles/README.md#every-brief-carries), the exact base and head, and one review angle. For Gecko, give the worker both the Goose workflow checkout and the Gecko source worktree. The adapter reads the same [finder instructions](../.agents/roles/finder.md) as Claude Code. Read-only is an instruction because the worker inherits the parent's permissions.

If the session cannot select named agents, use the Claude Code preset when available. Run `claude -p --agent skink-finder --strict-mcp-config --permission-mode dontAsk -- "$brief"` from Goose, adding `--add-dir "$worktree"` before `--` for a separate source tree. If neither preset is available, follow the shared brief inline and label it self-review. A task name alone does not select a preset.

## Verifying the bindings

After editing adapters, parse the frontmatter, and check the role paths, unique names, and the model and tool fields. A parser check is not a live run. Run one bounded read-only dispatch before claiming the path works, and record the model, checkout and result.
