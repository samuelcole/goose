# Otari

[Otari](https://github.com/mozilla-ai/otari) is Mozilla.ai's model gateway. It speaks the OpenAI API in front of local models (Ollama) and hosted providers. Skink offers it first in onboarding.

The design follows [Thunderbolt](https://github.com/thunderbird/thunderbolt)'s Otari provider (`docs/internals/architecture/standalone-mode.md`, "Otari").

## Connecting

Onboarding opens on **Use Otari**. It looks for Otari at `http://localhost:8000` straight away:

- **Found on this computer**: "Otari is running on this computer."
- **Found elsewhere**: "This Otari is run by *host*, not on this computer. Your chats go to that server." Only a loopback address (`localhost`, `127.0.0.1`, `[::1]`) counts as local. "Local" is never inferred from a model ID: `ollama:…` on someone else's server is still their server.
- **Nothing answers**: it says so, and says how to start Otari (`docker compose up -d otari`), with **Check again**.
- **Something else answers**: "Something answers at *address*, but it isn't Otari."

**Use a different server** takes another address and an OAuth client ID. An address must be `https://`, or `http://` on loopback only. It may end in `/api/v1`, or `/v1` for a deployment whose proxy rewrites `/v1` to Otari's `/api/v1`. With no path, Skink tries `/api/v1`, then `/v1`.

Then one of two ways in:

- **Connect**: OAuth 2 with S256 PKCE. Skink opens `<api>/oauth/apps/authorize` in the browser with client ID `skink` (or the one you set), and listens for the redirect on `http://localhost:<free port>/`. The listener binds `127.0.0.1` and accepts only a request addressed to itself (Host check) carrying the state it issued; anything else is turned away and it keeps waiting, for up to five minutes. **Cancel** stops it, even after the browser has come back. The code is exchanged at `<api>/oauth/apps/token` for an `access_token`, which Otari issues as a long-lived key with no refresh token. The Otari server must register the client and allow the loopback redirect.
- **An API key**, pasted. Offered after a failed sign-in, on request, and on its own when the server has no app sign-in. Otari 0.54 and earlier don't (`<api>/oauth/apps/authorize` is a 404), and a local Otari's keys are in its config (`api_keys` in `otari.yml`).

Skink lists the key's models (`GET <api>/models`) and you pick one. Before saving, it checks the model can call tools, which goose needs: a one-line chat request offering one tool. If that's refused for a reason other than the key or load, the same request without the tool tells "this model can't use tools" apart from "the server failed". A model without tools isn't saved.

Skink then saves a custom OpenAI-compatible provider through goose (`providersCustomCreate`): **Otari** for a local server, **Otari (*host*)** for a remote one, with `base_url` `<origin><prefix>/chat/completions`, every listed model, and the key, which goose keeps in its secret store (the keychain, or `secrets.yaml` when the keychain is off). Connecting again to the same server updates that provider instead of adding another; a custom provider that only shares the name, pointed elsewhere, is left alone. It becomes the default provider and model.

If Otari later refuses the key, chats fail with goose's provider error. Connect again from onboarding, or edit the custom provider's key in Settings.

## Where it lives

- `ui/desktop/src/skink/otari/otariAddress.ts`: address rules, endpoints, local or remote.
- `ui/desktop/src/skink/otari/otariMain.ts`: the main process side: finding Otari, the sign-in check, OAuth with the loopback listener, the model list, the tool probe, and IPC. Each handler re-parses the address it's given, so the renderer can only reach an HTTPS server or one on this computer, and only Otari's endpoints. It runs in main so requests aren't subject to the page's CORS and the listener can exist.
- `ui/desktop/src/skink/otari/OtariConnect.tsx`: the onboarding screen.
- Upstream files touched: `ProviderSelector.tsx` (the Otari card, selected by default), `main.ts` and `preload.ts` (the IPC bridge), `test/setup.ts` and `App.test.tsx` (the bridge's mock).
- `ui/desktop/tests/e2e/otari-onboarding.spec.ts`: onboarding through a running Otari to one reply. It skips unless given a key and a throwaway goose directory; the command is at the top of the file.
- `crates/oi-kit-provider-types/src/formats/openai.rs`: Otari 0.54 gives every streamed chunk a new `id`, and goose took each message's ID from it, so replies rendered one message per token. The decoder keeps the stream's first `id`. See [stock-binary-ledger.md](stock-binary-ledger.md).

## Not here

- Which upstream provider served a request is shown by receipts (SKK-30), not here.
- Otari's web search and fetch tools, the hosted otari.ai as a default, and revoking the key on disconnect.
- The key passes through the renderer once, on its way to goose's secret store, because the ACP client lives there.
