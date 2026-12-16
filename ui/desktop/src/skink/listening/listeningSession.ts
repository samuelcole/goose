// One stretch of listening, from the switch going on to it going off: ready
// a local speech model, open the mic and the call, and keep what's heard as
// conversations. Everything it reports is a state the UI can show as is.

import type { SpokenLine } from '../ambient/types';
import { BluetoothMicUnavailableError } from './audioSources';

export type ListeningState =
  | { status: 'off' }
  | { status: 'preparing'; downloadPercent?: number }
  | { status: 'listening'; call: boolean }
  | { status: 'failed'; reason: 'mic' | 'speechModel' | 'other' }
  | { status: 'failed'; reason: 'bluetoothMic'; device: string };

interface Listener {
  start: () => Promise<{ mic: boolean; call: boolean }>;
  stop: () => void;
}

interface Keeper {
  take: (line: SpokenLine) => void;
  stop: () => void;
}

export interface ListeningSessionDeps {
  readySpeechModel: (onProgress: (percent: number) => void) => Promise<string>;
  createListener: (deps: { onLine: (line: SpokenLine) => void }) => Listener;
  createKeeper: () => Keeper;
  onState: (state: ListeningState) => void;
}

function isMicRefusal(error: unknown): boolean {
  return (
    error instanceof DOMException &&
    (error.name === 'NotAllowedError' || error.name === 'NotFoundError')
  );
}

export function createListeningSession({
  readySpeechModel,
  createListener,
  createKeeper,
  onState,
}: ListeningSessionDeps) {
  let stopped = false;
  let listener: Listener | null = null;
  let keeper: Keeper | null = null;

  const close = () => {
    listener?.stop();
    keeper?.stop();
    listener = null;
    keeper = null;
  };

  return {
    async start(): Promise<void> {
      onState({ status: 'preparing' });
      try {
        await readySpeechModel((downloadPercent) => {
          if (!stopped) onState({ status: 'preparing', downloadPercent });
        });
      } catch {
        if (!stopped) onState({ status: 'failed', reason: 'speechModel' });
        return;
      }
      if (stopped) return;
      const activeKeeper = createKeeper();
      keeper = activeKeeper;
      listener = createListener({ onLine: (line) => activeKeeper.take(line) });
      try {
        const { call } = await listener.start();
        if (!stopped) onState({ status: 'listening', call });
      } catch (error) {
        close();
        if (stopped) return;
        if (error instanceof BluetoothMicUnavailableError) {
          onState({ status: 'failed', reason: 'bluetoothMic', device: error.device });
        } else {
          onState({ status: 'failed', reason: isMicRefusal(error) ? 'mic' : 'other' });
        }
      }
    },
    stop(): void {
      stopped = true;
      close();
      onState({ status: 'off' });
    },
  };
}
