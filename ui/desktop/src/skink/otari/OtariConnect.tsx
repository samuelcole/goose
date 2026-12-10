// Onboarding's Otari path (distro/otari.md): find the gateway (one on this
// computer if it's running, otherwise Mozilla's hosted otari.ai), sign in with
// OAuth or take a pasted key, check the chosen model can call tools, then
// save Otari as a custom OpenAI-compatible provider through goose.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  acpCreateCustomProviderFromRequest,
  acpGetCustomProvider,
  acpListProviderDetails,
  acpUpdateCustomProviderFromRequest,
} from '../../acp/providers';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { defineMessages, useIntl } from '../../i18n';
import type { UpdateCustomProviderRequest } from '../../types/providers';
import { DEFAULT_OTARI_CLIENT_ID, HOSTED_OTARI_ADDRESS, LOCAL_OTARI_ADDRESS } from './otariAddress';
import type { OtariServerCheck } from './otariMain';
import { pickOtariModel } from './otariModels';

const i18n = defineMessages({
  checking: { id: 'otariConnect.checking', defaultMessage: 'Looking for Otari…' },
  foundLocal: {
    id: 'otariConnect.foundLocal',
    defaultMessage: 'Otari is running on this computer.',
  },
  foundRemote: {
    id: 'otariConnect.foundRemote',
    defaultMessage:
      'This Otari is run by {host}, not on this computer. Your chats go to that server.',
  },
  unreachableLocal: {
    id: 'otariConnect.unreachableLocal',
    defaultMessage:
      "Can't reach Otari at {address}. Start it (for example, run `docker compose up -d otari` in its folder), then check again.",
  },
  unreachableRemote: {
    id: 'otariConnect.unreachableRemote',
    defaultMessage:
      "Can't reach Otari at {address}. Check the address, or ask whoever runs the server.",
  },
  notOtari: {
    id: 'otariConnect.notOtari',
    defaultMessage: "Something answers at {address}, but it isn't Otari.",
  },
  invalid: {
    id: 'otariConnect.invalid',
    defaultMessage: 'Enter a server address, like http://localhost:8000.',
  },
  insecure: {
    id: 'otariConnect.insecure',
    defaultMessage: 'Use an https:// address. Plain http:// only works for this computer.',
  },
  checkAgain: { id: 'otariConnect.checkAgain', defaultMessage: 'Check again' },
  check: { id: 'otariConnect.check', defaultMessage: 'Check' },
  advanced: { id: 'otariConnect.advanced', defaultMessage: 'Advanced' },
  serverAddress: { id: 'otariConnect.serverAddress', defaultMessage: 'Server address' },
  clientId: { id: 'otariConnect.clientId', defaultMessage: 'Client ID' },
  connect: { id: 'otariConnect.connect', defaultMessage: 'Connect' },
  signingIn: {
    id: 'otariConnect.signingIn',
    defaultMessage: 'Finish signing in to Otari in your browser.',
  },
  cancel: { id: 'otariConnect.cancel', defaultMessage: 'Cancel' },
  noSignIn: {
    id: 'otariConnect.noSignIn',
    defaultMessage:
      "This Otari doesn't offer sign-in for apps. Paste an API key from Otari's dashboard or config.",
  },
  signInFailed: {
    id: 'otariConnect.signInFailed',
    defaultMessage: "Signing in to Otari didn't work. You can paste an API key from Otari instead.",
  },
  useKeyInstead: { id: 'otariConnect.useKeyInstead', defaultMessage: 'Use an API key instead' },
  apiKey: { id: 'otariConnect.apiKey', defaultMessage: 'API key' },
  useKey: { id: 'otariConnect.useKey', defaultMessage: 'Use key' },
  keyRefused: {
    id: 'otariConnect.keyRefused',
    defaultMessage: "Otari didn't accept that key. Connect again, or paste a different key.",
  },
  modelsFailed: {
    id: 'otariConnect.modelsFailed',
    defaultMessage: "Connected, but couldn't load Otari's models. Try again.",
  },
  noModels: {
    id: 'otariConnect.noModels',
    defaultMessage: 'Otari has no models for this key. Add one in Otari, then try again.',
  },
  model: { id: 'otariConnect.model', defaultMessage: 'Model' },
  useModel: { id: 'otariConnect.useModel', defaultMessage: 'Use this model' },
  checkingModel: { id: 'otariConnect.checkingModel', defaultMessage: 'Checking the model…' },
  noTools: {
    id: 'otariConnect.noTools',
    defaultMessage: "{model} can't use tools, which Skink needs. Choose another model.",
  },
  probeFailed: {
    id: 'otariConnect.probeFailed',
    defaultMessage: "Couldn't check {model}. Otari may be busy. Try again.",
  },
  saveFailed: {
    id: 'otariConnect.saveFailed',
    defaultMessage: "Couldn't save Otari as your provider. Try again.",
  },
});

type Phase = 'idle' | 'signing-in' | 'working';
type Problem = {
  message:
    | 'signInFailed'
    | 'keyRefused'
    | 'modelsFailed'
    | 'noModels'
    | 'noTools'
    | 'probeFailed'
    | 'saveFailed';
  model?: string;
};
type FoundServer = Extract<OtariServerCheck, { status: 'found' }>;

interface OtariConnectProps {
  onConfigured: (providerName: string, modelId?: string) => void | Promise<void>;
}

/** A remote server gets its own provider, named for whoever runs it. */
function otariDisplayName(server: FoundServer): string {
  return server.operator.kind === 'local' ? 'Otari' : `Otari (${server.operator.host})`;
}

/**
 * The provider an earlier connect to this same server saved. A custom
 * provider that only shares the name (one the user made by hand, say) is
 * left alone, and goose gives the new one a numbered ID instead.
 */
async function findSavedOtari(displayName: string, apiUrl: string) {
  const candidates = (await acpListProviderDetails()).filter(
    (provider) =>
      provider.name.startsWith('custom_') && provider.metadata.display_name === displayName
  );
  for (const candidate of candidates) {
    const { provider } = await acpGetCustomProvider(candidate.name);
    if (provider.apiUrl === apiUrl) return candidate;
  }
  return undefined;
}

export default function OtariConnect({ onConfigured }: OtariConnectProps) {
  const intl = useIntl();
  const [address, setAddress] = useState(LOCAL_OTARI_ADDRESS);
  const [clientId, setClientId] = useState(DEFAULT_OTARI_CLIENT_ID);
  const [showServerFields, setShowServerFields] = useState(false);
  const [server, setServer] = useState<OtariServerCheck | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [problem, setProblem] = useState<Problem | null>(null);
  const [showKeyField, setShowKeyField] = useState(false);
  const [pastedKey, setPastedKey] = useState('');
  const [key, setKey] = useState<string | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [model, setModel] = useState('');
  const [askModel, setAskModel] = useState(false);
  const checkSeq = useRef(0);
  const signingIn = useRef(false);

  const found = server?.status === 'found' ? server : null;
  const serverAddress = found ? `${found.origin}${found.prefix}` : null;

  const check = useCallback(async (target: string, id: string) => {
    const seq = ++checkSeq.current;
    setServer(null);
    setProblem(null);
    setKey(null);
    setModels([]);
    setAskModel(false);
    const result = await window.electron.otari.check(target, id);
    if (seq === checkSeq.current) setServer(result);
  }, []);

  // A local Otari is used only when it's already running. Otherwise the
  // hosted one is shown, and the not-running hint waits until someone asks
  // for a local server by hand.
  useEffect(() => {
    const seq = ++checkSeq.current;
    void (async () => {
      const local = await window.electron.otari.check(LOCAL_OTARI_ADDRESS, DEFAULT_OTARI_CLIENT_ID);
      if (seq !== checkSeq.current) return;
      if (local.status === 'found') {
        setServer(local);
        return;
      }
      setAddress((typed) => (typed === LOCAL_OTARI_ADDRESS ? HOSTED_OTARI_ADDRESS : typed));
      await check(HOSTED_OTARI_ADDRESS, DEFAULT_OTARI_CLIENT_ID);
    })();
  }, [check]);

  useEffect(
    () => () => {
      if (signingIn.current) void window.electron.otari.cancelConnect();
    },
    []
  );

  const applyKey = async (candidate: string) => {
    if (!serverAddress) return;
    setPhase('working');
    setProblem(null);
    const result = await window.electron.otari.listModels(serverAddress, candidate);
    setPhase('idle');
    if (!result.ok) {
      setProblem({ message: result.reason === 'unauthorized' ? 'keyRefused' : 'modelsFailed' });
      if (result.reason === 'unauthorized') setShowKeyField(true);
      return;
    }
    if (result.models.length === 0) {
      setProblem({ message: 'noModels' });
      return;
    }
    const picked = pickOtariModel(result.models)!;
    setKey(candidate);
    setModels(result.models);
    setModel(picked);
    await tryModel(candidate, result.models, picked);
  };

  const connect = async () => {
    if (!serverAddress) return;
    setProblem(null);
    setPhase('signing-in');
    signingIn.current = true;
    const result = await window.electron.otari.connect(
      serverAddress,
      clientId.trim() || DEFAULT_OTARI_CLIENT_ID
    );
    signingIn.current = false;
    setPhase('idle');
    if (result.ok) {
      await applyKey(result.key);
    } else if (result.reason !== 'cancelled') {
      setProblem({ message: 'signInFailed' });
      setShowKeyField(true);
    }
  };

  const save = async (server: FoundServer, savedKey: string, offered: string[], chosen: string) => {
    const displayName = otariDisplayName(server);
    const request: UpdateCustomProviderRequest = {
      display_name: displayName,
      engine: 'openai',
      api_url: `${server.origin}${server.prefix}/chat/completions`,
      api_key: savedKey,
      models: offered,
      requires_auth: true,
      supports_streaming: true,
      toolshim: false,
    };
    const existing = await findSavedOtari(displayName, request.api_url);
    let providerName: string;
    if (existing) {
      await acpUpdateCustomProviderFromRequest(existing.name, request);
      providerName = existing.name;
    } else {
      providerName = (await acpCreateCustomProviderFromRequest(request)).provider_name;
    }
    // Only now may the main process keep a key it issued, and revoke one
    // this replaced (otariKeys.ts).
    await window.electron.otari.saved(`${server.origin}${server.prefix}`, savedKey);
    await onConfigured(providerName, chosen);
  };

  // The model is chosen for the user (otariModels.ts). The picker appears
  // only when the chosen one can't be used, so the user can try another.
  const tryModel = async (savedKey: string, offered: string[], chosen: string) => {
    if (!found || !serverAddress) return;
    setPhase('working');
    setProblem(null);
    const support = await window.electron.otari.probeTools(serverAddress, savedKey, chosen);
    if (support !== 'supported') {
      setPhase('idle');
      if (support === 'unauthorized') {
        setKey(null);
        setModels([]);
        setShowKeyField(true);
        setProblem({ message: 'keyRefused' });
      } else {
        setAskModel(true);
        setProblem({
          message: support === 'unsupported' ? 'noTools' : 'probeFailed',
          model: chosen,
        });
      }
      return;
    }
    try {
      await save(found, savedKey, offered, chosen);
    } catch (error) {
      console.error('Failed to save the Otari provider:', error);
      setProblem({ message: 'saveFailed' });
    } finally {
      setPhase('idle');
    }
  };

  const busy = phase !== 'idle';

  const statusText = (): string => {
    if (!server) return intl.formatMessage(i18n.checking);
    switch (server.status) {
      case 'found':
        return server.operator.kind === 'local'
          ? intl.formatMessage(i18n.foundLocal)
          : intl.formatMessage(i18n.foundRemote, { host: server.operator.host });
      case 'unreachable':
        return intl.formatMessage(
          server.operator.kind === 'local' ? i18n.unreachableLocal : i18n.unreachableRemote,
          { address: server.origin }
        );
      case 'not-otari':
        return intl.formatMessage(i18n.notOtari, { address: server.origin });
      case 'insecure':
        return intl.formatMessage(i18n.insecure);
      default:
        return intl.formatMessage(i18n.invalid);
    }
  };

  return (
    <div className="space-y-4 text-left" data-testid="otari-connect">
      <div className="space-y-2">
        <p className={`text-sm ${server ? 'text-text-default' : 'text-text-muted'}`}>
          {statusText()}
        </p>
        {server && server.status !== 'found' && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => void check(address, clientId.trim() || DEFAULT_OTARI_CLIENT_ID)}
          >
            {intl.formatMessage(i18n.checkAgain)}
          </Button>
        )}
      </div>

      {found && !key && (
        <div className="space-y-3">
          {!found.signIn ? (
            <p className="text-sm text-text-muted">{intl.formatMessage(i18n.noSignIn)}</p>
          ) : phase === 'signing-in' ? (
            <div className="flex items-center gap-3">
              <p className="text-sm text-text-muted">{intl.formatMessage(i18n.signingIn)}</p>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void window.electron.otari.cancelConnect()}
              >
                {intl.formatMessage(i18n.cancel)}
              </Button>
            </div>
          ) : (
            <Button disabled={busy} onClick={() => void connect()}>
              {intl.formatMessage(i18n.connect)}
            </Button>
          )}

          {showKeyField || !found.signIn ? (
            <div className="flex items-end gap-2">
              <label className="block flex-1 text-sm text-text-default">
                {intl.formatMessage(i18n.apiKey)}
                <Input
                  className="mt-1"
                  type="password"
                  value={pastedKey}
                  onChange={(event) => setPastedKey(event.target.value)}
                  autoComplete="off"
                />
              </label>
              <Button
                variant="outline"
                disabled={busy || !pastedKey.trim()}
                onClick={() => void applyKey(pastedKey.trim())}
              >
                {intl.formatMessage(i18n.useKey)}
              </Button>
            </div>
          ) : (
            <button
              type="button"
              className="block text-sm text-text-muted hover:text-text-default transition-colors"
              onClick={() => setShowKeyField(true)}
            >
              {intl.formatMessage(i18n.useKeyInstead)}
            </button>
          )}
        </div>
      )}

      {key && askModel && models.length > 0 && (
        <div className="flex items-end gap-2">
          <label className="block flex-1 text-sm text-text-default">
            {intl.formatMessage(i18n.model)}
            <select
              className="mt-1 block w-full rounded-md border border-border-default bg-background-default px-3 py-2 text-sm"
              value={model}
              onChange={(event) => setModel(event.target.value)}
            >
              {models.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </label>
          <Button disabled={busy} onClick={() => void tryModel(key, models, model)}>
            {intl.formatMessage(i18n.useModel)}
          </Button>
        </div>
      )}

      {phase === 'working' && key && (
        <p className="text-sm text-text-muted">{intl.formatMessage(i18n.checkingModel)}</p>
      )}

      {problem && (
        <p className="text-sm text-text-danger" role="alert">
          {intl.formatMessage(i18n[problem.message], { model: problem.model })}
        </p>
      )}

      <div className="space-y-3">
        <button
          type="button"
          aria-expanded={showServerFields}
          className="text-sm text-text-muted hover:text-text-default transition-colors"
          onClick={() => setShowServerFields((open) => !open)}
        >
          {intl.formatMessage(i18n.advanced)}
        </button>
        {showServerFields && (
          <div className="space-y-3">
            <label className="block text-sm text-text-default">
              {intl.formatMessage(i18n.serverAddress)}
              <Input
                className="mt-1"
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                spellCheck={false}
              />
            </label>
            <label className="block text-sm text-text-default">
              {intl.formatMessage(i18n.clientId)}
              <Input
                className="mt-1"
                value={clientId}
                onChange={(event) => setClientId(event.target.value)}
                spellCheck={false}
              />
            </label>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void check(address, clientId.trim() || DEFAULT_OTARI_CLIENT_ID)}
            >
              {intl.formatMessage(i18n.check)}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
