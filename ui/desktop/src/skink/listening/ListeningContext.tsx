// Listening across the whole app (SKK-264): one switch, on until the user
// pauses it, kept in settings so it comes back after a restart. Everything
// it hears is transcribed and summarized by goose on this computer.

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { getAcpClient } from '../../acp/acpConnection';
import { acpReadConfig, acpUpsertConfig } from '../../acp/config';
import {
  downloadLocalDictationModel,
  getLocalDictationModelDownloadProgress,
  listLocalDictationModels,
  transcribeDictation,
} from '../../acp/dictation';
import { listLocalModels } from '../../acp/local-inference';
import { acpReadDefaults } from '../../acp/providers';
import { createLocalCompleter } from '../ambient/localComplete';
import { getMemoryBridge } from '../memory/memoryBridge';
import { openAudioSource } from './audioSources';
import {
  createConversationKeeper,
  type ConversationProgress,
  type HeardConversation,
} from './conversationKeeper';
import { createListener } from './listener';
import { wasDictating } from './dictationTimes';
import { createListeningSession, type ListeningState } from './listeningSession';
import { readySpeechModel } from './speechModel';

export interface ListeningSetting {
  on: boolean;
  disclaimerAccepted: boolean;
}

const OFF: ListeningSetting = { on: false, disclaimerAccepted: false };
const MAX_CONVERSATIONS = 20;

interface ListeningContextValue {
  state: ListeningState;
  conversations: HeardConversation[];
  /** The conversation going on now, or being summarized. */
  inProgress?: ConversationProgress;
  disclaimerAccepted: boolean;
  /** Turns listening on; the first time, only after the user accepts the disclaimer. */
  turnOn: (acceptDisclaimer?: boolean) => void;
  turnOff: () => void;
  dismiss: (conversationId: string) => void;
}

const ListeningContext = createContext<ListeningContextValue | null>(null);

const completeLocally = createLocalCompleter({
  listModels: listLocalModels,
  configuredModel: acpReadDefaults,
  complete: async (request) => (await getAcpClient()).goose.providersComplete_unstable(request),
});

function startSession(
  onState: (state: ListeningState) => void,
  onConversation: (heard: HeardConversation) => void,
  onProgress: (progress: ConversationProgress | undefined) => void
) {
  return createListeningSession({
    onState,
    readySpeechModel: (onProgress) =>
      readySpeechModel(
        {
          listModels: listLocalDictationModels,
          readChoice: () => acpReadConfig('LOCAL_WHISPER_MODEL'),
          writeChoice: (id) => acpUpsertConfig('LOCAL_WHISPER_MODEL', id),
          download: downloadLocalDictationModel,
          progress: getLocalDictationModelDownloadProgress,
        },
        onProgress
      ),
    createListener: ({ onLine }) =>
      createListener({
        openSource: openAudioSource,
        transcribe: (wav) => transcribeDictation(wav, 'audio/wav', 'local'),
        onLine,
        skipMic: wasDictating,
      }),
    createKeeper: () =>
      createConversationKeeper({
        retainConversation: async (at, conversation, text) => {
          await getMemoryBridge()?.retainConversation(at, conversation, text);
        },
        complete: (task, prompt) => completeLocally(task, prompt),
        onConversation,
        onProgress,
        // The error, never what was said.
        onError: (error) =>
          console.error('Listening could not keep a conversation:', (error as Error)?.message),
      }),
  });
}

export function ListeningProvider({ children }: { children: ReactNode }) {
  const [setting, setSetting] = useState<ListeningSetting>(OFF);
  const [state, setState] = useState<ListeningState>({ status: 'off' });
  const [conversations, setConversations] = useState<HeardConversation[]>([]);
  const [inProgress, setInProgress] = useState<ConversationProgress | undefined>();
  const session = useRef<ReturnType<typeof createListeningSession> | null>(null);

  useEffect(() => {
    let cancelled = false;
    void window.electron
      .getSetting('skinkListening')
      .then((saved) => {
        if (!cancelled && saved) setSetting(saved);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  // One session per stretch of "on"; StrictMode's second run stops the
  // first before starting its own.
  useEffect(() => {
    // The disclaimer gates every start, including one from a saved setting.
    if (!setting.on || setting.disclaimerAccepted !== true) return;
    const current = startSession(
      setState,
      (heard) => setConversations((all) => [heard, ...all].slice(0, MAX_CONVERSATIONS)),
      setInProgress
    );
    session.current = current;
    void current.start();
    return () => {
      current.stop();
      if (session.current === current) session.current = null;
    };
  }, [setting.on, setting.disclaimerAccepted]);

  const save = useCallback((next: ListeningSetting) => {
    setSetting(next);
    void window.electron.setSetting('skinkListening', next);
  }, []);

  const turnOn = useCallback(
    (acceptDisclaimer = false) => {
      if (!setting.disclaimerAccepted && !acceptDisclaimer) return;
      save({ on: true, disclaimerAccepted: true });
    },
    [save, setting.disclaimerAccepted]
  );

  const turnOff = useCallback(() => save({ ...setting, on: false }), [save, setting]);

  const dismiss = useCallback(
    (id: string) => setConversations((all) => all.filter((c) => c.conversation.id !== id)),
    []
  );

  return (
    <ListeningContext.Provider
      value={{
        state,
        conversations,
        inProgress,
        disclaimerAccepted: setting.disclaimerAccepted,
        turnOn,
        turnOff,
        dismiss,
      }}
    >
      {children}
    </ListeningContext.Provider>
  );
}

export function useListening(): ListeningContextValue | null {
  return useContext(ListeningContext);
}
