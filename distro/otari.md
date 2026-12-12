# Otari

[Otari](https://github.com/mozilla-ai/otari) is Mozilla.ai's model gateway. It speaks the OpenAI API in front of local models (Ollama) and hosted providers. Skink offers it first in onboarding, and in Settings → Providers.

The design follows [Thunderbolt](https://github.com/thunderbird/thunderbolt)'s Otari provider (`docs/internals/architecture/standalone-mode.md`, "Otari").

## Connecting

**Online** is Otari; the screen doesn't name it, since newcomers don't know the word. Its card says who runs it ("Run by Mozilla.ai"). Onboarding never picks Online for the user (see `distro/README.md`, Local models): choosing it is the go-ahead to sign in. Once Online is chosen, it looks for Otari at `http://localhost:8000` straight away. If Otari is running there, Skink uses it. Otherwise (nothing answers, or something that isn't Otari), it opens on [otari.ai](https://otari.ai), the Otari Mozilla hosts, so someone who has never run a server can still connect. The screen then says one of:

- **Found on this computer**: "Your chats stay on this computer."
- **Found elsewhere**, otari.ai included: "Your chats go to *host*." Only a loopback address (`localhost`, `127.0.0.1`, `[::1]`) counts as local. "Local" is never inferred from a model ID: `ollama:…` on someone else's server is still their server.
- **Nothing answers**: it says so, with **Check again**. For a local address the user entered, it also says how to start Otari (`docker compose up -d otari`).
- **Something else answers**: "Something answers at *address*, but it isn't Otari."

In onboarding, choosing Online starts **Connect** on its own as soon as a server with app sign-in is found, and the screen shows only the wait and **Cancel**. **Connect** and More options appear after a cancelled or failed sign-in. In Settings, sign-in starts only from **Connect**.

**More options**, closed by default, below everything else and hidden while a sign-in waits, takes an API key, another server address and an OAuth client ID, so the first screen has no fields a newcomer needs to understand. It opens on its own after a failed sign-in or a refused key. An address must be `https://`, or `http://` on loopback only. It may end in `/api/v1`, or `/v1` for a deployment whose proxy rewrites `/v1` to Otari's `/api/v1`. With no path, Skink tries `/api/v1`, then `/v1`.

Then one of two ways in:

- **Connect**: Otari's [app sign-in](https://docs.otari.ai/self-hosting/oauth-apps.md), OAuth 2 with S256 PKCE. Skink opens `<api>/oauth/apps/authorize` in the browser and listens for the redirect on `http://localhost:<free port>/`. The client ID is `skink` (or the one you set) when the server has registered it. Otherwise, on a server with open apps (otari.ai, for now), it's the callback's origin, `http://localhost:<port>`, and the consent screen shows that address as an unverified app. The listener binds `127.0.0.1` and accepts only a request addressed to itself (Host check) carrying the state it issued; anything else is turned away and it keeps waiting, for up to five minutes. A callback whose `iss` isn't the server Skink opened (RFC 9207) ends the sign-in; one without `iss` is accepted, for servers that predate it. Declining on the consent screen (`access_denied`) counts as cancelling. **Cancel** stops it, even after the browser has come back. The code is exchanged at `<api>/oauth/apps/token` for an `access_token`, which Otari issues as a long-lived key with no refresh token.
- **An API key**, pasted. It's under More options, except when the server has no app sign-in for Skink, when it's the only way in and shows on its own. To decide that, Skink sends the authorize endpoint a well-formed request, first with the client ID, then as an open app, and counts only a redirect to the consent page as a yes; nothing reaches the user's browser. Otari 0.54 and earlier have no app sign-in (`<api>/oauth/apps/authorize` is a 404), and a local Otari's keys are in its config (`api_keys` in `otari.yml`).

Skink lists the key's models (`GET <api>/models`) and keeps the chat models that can call tools, which goose needs: Otari marks them with `type: chat` and `tools` in `supported_parameters`. Models from an older Otari that sends neither are kept. Then Skink chooses one for the user instead of showing the list, the first that's offered from `PREFERRED_OTARI_MODELS` in `otariModels.ts`, or else the first listed. The preference is open-weights models first, balancing quality against cost, since this is the default for everyone who doesn't choose. Firefox's Smart Window offers Mistral Small 4, and the list starts one step above it (Mistral Large 4, GLM 5.3, DeepSeek V4.1 Flash, Mistral Small 4).

Before saving, it checks the model can call tools: a one-line chat request offering one tool. If that's refused for a reason other than the key or load, the same request without the tool tells "this model can't use tools" apart from "the server failed". Only then does the user see a model picker, to choose another. A model without tools isn't saved. The model can be changed later in Settings.

Skink then saves a custom OpenAI-compatible provider through goose (`providersCustomCreate`): **Otari** for a local server, **Otari (*host*)** for a remote one, with `base_url` `<origin><prefix>/chat/completions`, the models it kept, and the key, which goose keeps in its secret store (the keychain, or `secrets.yaml` when the keychain is off). Connecting again to the same server updates that provider instead of adding another; a custom provider that only shares the name, pointed elsewhere, is left alone. It becomes the default provider and model.

If Otari later refuses the key, chats fail with goose's provider error. Connect again from Settings, or edit the custom provider's key there.

## In Settings

Settings → Providers starts with an **Otari** card (also found by searching "otari"; onboarding has its own). Not connected, it opens the same connect flow as onboarding in a dialog, and the result becomes the default provider and model. Connected, it names the saved Otari and offers the actions below. Only a provider Skink's connect saved counts: Skink records it, per Otari API, when it saves it (`otariKeys.ts`), and the card also checks that its URL is that Otari's chat endpoint and its name the one Skink gives that server. A provider the user made by hand and named Otari is never disconnected or revoked, however much it looks like Skink's. An Otari connected before Skink kept this record shows as not connected until it's connected again, which updates the same provider. The record is forgotten by Disconnect and by deleting the provider in Settings; if the provider's file is removed outside the app, the record stays, and a new provider made by hand with the same name for the same Otari (goose derives the ID from the name) would count as Skink's.

- **Connect again**: the same flow; it updates the saved provider.
- **Manage key**: opens the page where otari.ai shows and revokes the key (`manage_url` from the token response). Shown only for a key Skink's sign-in issued, and only when that page is on the same server as the API. The main process opens it; the renderer never sees the URL.
- **Disconnect**: removes the provider, then revokes the key Skink's sign-in issued (`POST <api>/oauth/apps/revoke`, RFC 7009). Revoking only after goose has let go of the provider means a failure never leaves goose on a dead key. goose refuses to delete the provider in use, so when Otari is the default the card asks for another provider first and touches nothing. If removing fails, nothing is revoked and the card says so. If revoking fails, Otari is still disconnected and the card says the key wasn't revoked; the kept key stays recorded, so the next connect to that Otari revokes it, and the user can revoke it in Otari meanwhile. A message about a connection that has since changed some other way is dropped. A key the user pasted was never kept, so it isn't revoked: it may be in use elsewhere. Deleting the Otari provider Skink saved from its edit dialog does the same, and the dialog says when the delete fails.

The provider the card shows is never listed among the custom providers below it, not even for a moment while the page opens, and not when a search hides the card: a search for its name finds the card instead. Telling it apart takes a lookup in the main process, so until that lookup is done for the current list, any provider that could be Skink's Otari is held back (`useSavedOtari.ts`). A provider the user made by hand and named Otari is listed as soon as the lookup clears it.

### The kept key

goose keeps the working key as a secret and hands the app back only a masked value, so revoking needs a copy of its own (maintainer's decision, 2026-12-10). `otariKeys.ts` keeps, per Otari API, the provider Skink saved and, for a key Skink's sign-in issued, the key and its `manage_url`. It lives in the main process, in `skink-otari-keys.json` in the app's user data directory; the key is encrypted with the system keychain (Electron `safeStorage`), and the renderer only ever learns which provider it is and whether there's a key to revoke or a page to open. A pasted key is never kept. Without system encryption, no key is kept, and Disconnect just removes the provider. A sign-in's key is kept only after the provider is saved with it, so an abandoned sign-in never replaces it. When a new key replaces a kept one (a new sign-in, or a pasted key), the old one is revoked. The development app asks for the keychain the first time, because it isn't the signed Skink that owns the "Skink Safe Storage" item.

## Where it lives

- `ui/desktop/src/skink/otari/otariAddress.ts`: address rules, endpoints, local or remote.
- `ui/desktop/src/skink/otari/otariMain.ts`: the main process side: finding Otari, the sign-in check, OAuth with the loopback listener, the model list, the tool probe, and IPC. Each handler re-parses the address it's given, so the renderer can only reach an HTTPS server or one on this computer, and only Otari's endpoints. It runs in main so requests aren't subject to the page's CORS and the listener can exist.
- `ui/desktop/src/skink/otari/otariModels.ts`: the model Skink chooses for the user.
- `ui/desktop/src/skink/otari/OtariConnect.tsx`: the connect screen, in onboarding and in Settings.
- `ui/desktop/src/skink/otari/OtariSettingsCard.tsx`: the Settings card.
- `ui/desktop/src/skink/otari/useSavedOtari.ts`: finds the saved Otari for the Settings grid and its card.
- `ui/desktop/src/skink/otari/otariKeys.ts`, `otariElectron.ts`: the kept keys, and wiring them into the main process.
- Upstream files touched: `ProviderSelector.tsx` (the Otari card, selected by default), `ProviderGrid.tsx` (the Settings card, and revoking when an Otari provider is deleted), `main.ts` and `preload.ts` (the IPC bridge), `test/setup.ts` and `App.test.tsx` (the bridge's mock).
- `ui/desktop/tests/e2e/otari-onboarding.spec.ts`: onboarding through a running Otari to one reply. It skips unless given a key (`OTARI_E2E_KEY`); the command is at the top of the file.
- `crates/oi-kit-provider-types/src/formats/openai.rs`: Otari 0.54 gives every streamed chunk a new `id`, and goose took each message's ID from it, so replies rendered one message per token. The decoder keeps the stream's first `id`. See [stock-binary-ledger.md](stock-binary-ledger.md).

## Not here

- Which upstream provider served a request is shown by receipts (SKK-30), not here.
- Otari's web search and fetch tools.
- The `limit` and `expiration` suggestions the authorize request can carry. Skink sends neither (maintainer's decision, 2026-12-10), so otari.ai starts the consent screen at no limit and no expiry, and the user can set both there.
- Registering `skink` as a client at otari.ai, so its consent screen names Skink. That's on the Otari side; until then Skink signs in as an open app.
- The key passes through the renderer once, on its way to goose's secret store, because the ACP client lives there.
