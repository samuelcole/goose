# Consumer mode and Developer mode

Skink is a personal agent first. Out of the box it hides goose's developer tooling and keeps the agent away from your shell and files. A **Developer mode** switch in Settings brings everything back.

## What Developer mode changes

| | Off (default on a fresh install) | On |
| --- | --- | --- |
| Agent capabilities | No Developer (shell, file editing) or Analyze (code structure); Computer Controller can't be enabled | Developer and Analyze enabled; Computer Controller can be |
| Sidebar | No Recipes, Skills, Scheduler or Extensions; recent chats in one list | As upstream, chats grouped by project folder |
| Chat input | No working directory, git branch, cost tracker or extension menu; the placeholder asks "What would you like to do?" | As upstream |
| Chat | No goose watermark; the status line doesn't name the product ("Working on it…") | As upstream |
| `goose://` extension links | Ignored | Install dialog, as upstream |

Extension Manager, Scheduler and Summon stay enabled in both modes; only their screens are hidden.

## The lock in the core

Hiding the screens isn't enough: goose's Extension Manager lets the agent enable extensions itself, and recipes can bring their own. So the desktop also writes `SKINK_DEVELOPER_MODE` to the goose config. While it's `false`, goose refuses to enable **Developer**, **Analyze** or **Computer Controller**, whoever asks (the agent, a recipe, a scheduled job or a session request), new sessions drop them from recipe and client selections, and goose won't serve them to any chat, including one saved while Developer mode was on and reopened, loaded or copied afterwards, or one started from the goose CLI. The agent gets "needs Developer mode, which the user can turn on in Settings". It can still enable other extensions. When the key is unset, as in plain goose, nothing is locked (`crates/goose/src/config/developer_mode.rs`).

`goose://` extension install links are ignored while Developer mode is off.

Switching applies to new chats. A chat that's already open keeps the tools it started with.

## First launch

On the first launch of a Skink build, `ensureDeveloperModeInitialized` (`ui/desktop/src/skink/developerMode.tsx`) decides the mode once:

- **Existing install** (the goose config already has a saved `developer` extension of type `builtin` that's enabled): Developer mode starts on, and nothing else changes.
- **Anything else** is treated as a fresh install: Developer mode starts off, and `developer` and `analyze` are saved as disabled.

goose reports `developer` and `analyze` as enabled even when nothing is saved, so "is it enabled" can't tell the two apart; the saved `builtin` entry can. Someone who only ever used the goose CLI has no such entry, so they start in consumer mode and can turn Developer mode on.

## Always, in Skink

- Telemetry is off (`GOOSE_TELEMETRY_ENABLED: false`). There's no consent prompt, no opt-in on onboarding's last screen and no toggle in Settings: goose's telemetry goes to the goose project's PostHog.
- goose's release announcements don't show.
- Loading and working marks are the skink, not goose's logo or flying bird: the startup screen (`suspense-loader.tsx`), the chat's status line (`LoadingGoose.tsx`) and an MCP App frame's placeholder (`McpAppRenderer.tsx`). `ui/desktop/src/skink/ScurryingSkink.tsx` wiggles it while an answer streams, and holds it still when the system asks for reduced motion.

## Where it lives

- `ui/desktop/src/skink/developerMode.tsx`: first-launch setup, `DeveloperModeProvider` and `useDeveloperMode`.
- `crates/goose/src/config/developer_mode.rs`: the lock. Checked in `enable_extension` and where a chat's tools are served (`session_tools`, both in `agents/services.rs`), and in new-session selection (`acp/server.rs`). Only the literal `false` locks: `SKINK_DEVELOPER_MODE=0` reads as unset.
- Upstream desktop files touched, each with a render-site conditional or a filter entry: `ConfigContext.tsx`, `renderer.tsx`, `App.tsx`, `NavigationPanel.tsx`, `ChatInput.tsx`, `BaseChat.tsx` (renders the new `GooseWatermark.tsx`), `LoadingGoose.tsx`, `settings/app/AppSettingsSection.tsx`, `onboarding/OnboardingSuccess.tsx`, `utils/settings.ts` and `main.ts` (the settings allowlist).
