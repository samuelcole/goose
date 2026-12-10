# Stock-binary ledger

Every change Skink makes under `crates/`, which keeps Skink from running the stock goose binary instead of one built from this fork. The goal is an empty list: then Skink's desktop app can run the goose release it was synced with.

Check it with:

```sh
git diff --stat $(git merge-base HEAD origin/main) HEAD -- crates/
```

Update this file whenever a change under `crates/` lands on `skink`. Each row links the SKK issue, labeled **Upstream**, that tracks getting goose to take the change or making it unnecessary.

| Change | Files | Why it exists | Path to removal |
| --- | --- | --- | --- |
| Tool-name suggestion | `crates/oi-kit-agent/src/inference.rs`, `crates/oi-kit-agent/tests/unadvertised_tools.rs` | When a model calls a tool by a wrong prefix (e.g. `site__point_at` for `pages__site_point_at`), the error names the tool it most likely meant. That matters more now that page tools carry the `pages__` prefix. | SKK-20. Generic. Offer it upstream (maintainer's call), or drop it if models stop guessing prefixes. Skink works without it, just with more failed calls. |
| Consumer-mode extension lock | `crates/goose/src/config/developer_mode.rs`; checks in `agents/services.rs` (`enable_extension`, `session_tools`) and `acp/server.rs` (initial session extensions); test `crates/goose/tests/developer_mode_lock.rs` | Hiding developer UI isn't enough: the agent, or a recipe, could enable the developer, analyze or computer-control extensions and run shell commands. The lock refuses them in the runtime unless Developer mode is on, including in saved, reopened, loaded and copied chats and in the CLI. It's a denylist, so the desktop app's `pages` server and `site_<host>` servers pass. | SKK-21. Propose a generic, config-driven extension allowlist or denylist upstream. Until then it stays, because capability limits must hold in the runtime. |
| One message per OpenAI stream | `crates/oi-kit-provider-types/src/formats/openai.rs` (`response_to_streaming_message`), test `crates/oi-kit-provider-types/tests/openai_stream_message_id.rs`; `crates/goose/src/agents/state_machine/tests/hooks_lifecycle.rs` (`stop_hook_receives_complete_user_visible_assistant_response` expects one ID per stream; its visibility case still covers joining messages with distinct IDs) | Otari 0.54 sends a new `id` on every streamed chunk, and goose took each message's ID from it, so a reply through Otari rendered as one message per token. The decoder now keeps the stream's first `id` for everything the stream yields. | SKK-44. Generic. Offer it upstream (maintainer's call), or drop it once Otari keeps one `id` per stream. Without it, Otari replies render in fragments. |
| Extension instructions in Code Mode | `crates/goose/src/agents/state_machine/ops_toolcalling.rs` (`prompt_parts`, `extension_prompt_parts`), `ops_platform_extensions.rs` (`prompt_parts`); tests in `crates/goose/src/agents/state_machine/tests/tool_lifecycle.rs` | Upstream goose sends no extension instructions at all while Code Mode is on, including Code Mode's own. The pages server's "open the web pane first" instructions were lost there. Now every extension's instructions are kept, and the prompt says that tools missing from the tool specification are called through Code Mode. | SKK-116. Generic. Offer it upstream (maintainer's call). Without it, Skink's extension guidance only works with Code Mode off, goose's default. |
| One-shot provider completion | `crates/goose-acp-types/src/custom_requests.rs` (`ProviderCompleteRequest`), `crates/goose/src/acp/server/providers.rs`, `crates/goose/src/acp/server/custom_dispatch.rs`, regenerated ACP schema and client; test `crates/goose/tests/acp_provider_complete_test.rs` | A page's `LanguageModel` is answered by the user's own model with exactly what the page sent. goose had no way to run one completion outside a session, and never gives the app a provider's key. `_goose/unstable/providers/complete` runs one on the default provider and model, with no session, tools or memory. | SKK-94. Generic. Offer it upstream (maintainer's call). Without it, a page's prompts fail with `OperationError`. |

## What no longer needs the fork

The web pane, page tools (WebMCP), MCP App fragment tools and site MCP servers used to reach the agent through custom `_goose/unstable/session/app-tools/*` and `web-pane/*` ACP methods, backed by about 2k lines of Rust. The desktop app now offers them as a standard MCP server it hosts itself, attached with `_goose/unstable/session/extensions/add`. That works on stock goose: it was verified with goose 1.61.1 from npm before the change.

## Running a stock binary

When the table above is empty, or holds only changes Skink can live without, the desktop app can use the matching upstream release (for example `@aaif/goose-acp` at the version `main` was synced to) instead of building `crates/`. The desktop app's ACP client must match that goose version, since it uses goose's `_goose/unstable/*` methods.
