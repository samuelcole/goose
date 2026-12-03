# Consumer mode and Developer mode

Skink is a personal agent first. Out of the box it hides goose's developer tooling and keeps the agent away from your shell and files. A **Developer mode** switch in Settings brings everything back.

## What Developer mode changes

| | Off (default on a fresh install) | On |
| --- | --- | --- |
| Agent capabilities | No Developer (shell, file editing) or Analyze (code structure) extensions | Both enabled |
| Sidebar | No Recipes, Skills, Scheduler or Extensions; recent chats in one list | As upstream, chats grouped by project folder |
| Chat input | No working directory, git branch, cost tracker or extension menu | As upstream |

Extension Manager, Scheduler and Summon stay enabled in both modes; only their screens are hidden.

Switching applies to new chats. A chat that's already open keeps the tools it started with.

## First launch

On the first launch of a Skink build, `ensureDeveloperModeInitialized` (`ui/desktop/src/skink/developerMode.tsx`) decides the mode once:

- **Existing install** (the goose config already has a saved `developer` extension of type `builtin` that's enabled): Developer mode starts on, and nothing else changes.
- **Anything else** is treated as a fresh install: Developer mode starts off, and `developer` and `analyze` are saved as disabled.

goose reports `developer` and `analyze` as enabled even when nothing is saved, so "is it enabled" can't tell the two apart; the saved `builtin` entry can. Someone who only ever used the goose CLI has no such entry, so they start in consumer mode and can turn Developer mode on.

## Always, in Skink

- Telemetry is off (`GOOSE_TELEMETRY_ENABLED: false`), with no consent prompt. goose's telemetry goes to the goose project's PostHog.
- goose's release announcements don't show.

## Where it lives

- `ui/desktop/src/skink/developerMode.tsx`: first-launch setup, `DeveloperModeProvider` and `useDeveloperMode`.
- Upstream files touched, each with a render-site conditional or a filter entry: `ConfigContext.tsx`, `renderer.tsx`, `App.tsx`, `NavigationPanel.tsx`, `ChatInput.tsx`, `settings/app/AppSettingsSection.tsx`, `utils/settings.ts` and `main.ts` (the settings allowlist).
