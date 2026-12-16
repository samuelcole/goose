import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createListeningSession,
  type ListeningSessionDeps,
  type ListeningState,
} from './listeningSession';
import { BluetoothMicUnavailableError } from './audioSources';
import type { SpokenLine } from '../ambient/types';

let states: ListeningState[];
let onLine: ((line: SpokenLine) => void) | undefined;
let listenerStop: ReturnType<typeof vi.fn<() => void>>;
let keeperStop: ReturnType<typeof vi.fn<() => void>>;
let taken: SpokenLine[];

function deps(over: Partial<ListeningSessionDeps> = {}): ListeningSessionDeps {
  return {
    readySpeechModel: vi.fn(async (onProgress: (p: number) => void) => {
      onProgress(50);
      return 'small';
    }),
    createListener: vi.fn((d: { onLine: (line: SpokenLine) => void }) => {
      onLine = d.onLine;
      return { start: vi.fn(async () => ({ mic: true, call: true })), stop: listenerStop };
    }),
    createKeeper: vi.fn(() => ({
      take: (line: SpokenLine) => taken.push(line),
      current: () => null,
      stop: keeperStop,
    })),
    onState: (s) => states.push(s),
    ...over,
  };
}

beforeEach(() => {
  states = [];
  onLine = undefined;
  taken = [];
  listenerStop = vi.fn();
  keeperStop = vi.fn();
});
afterEach(() => vi.useRealTimers());

const line: SpokenLine = { at: '2026-12-15T10:00:00Z', speaker: 'You', isUser: true, text: 'Hi.' };

describe('createListeningSession', () => {
  it('readies the speech model, then listens and keeps what it hears', async () => {
    const session = createListeningSession(deps());
    await session.start();
    expect(states.map((s) => s.status)).toEqual(['preparing', 'preparing', 'listening']);
    expect(states[1]).toMatchObject({ downloadPercent: 50 });
    expect(states.at(-1)).toMatchObject({ status: 'listening', call: true });
    onLine!(line);
    expect(taken).toEqual([line]);
  });

  it('says when it hears only the mic', async () => {
    const session = createListeningSession(
      deps({
        createListener: vi.fn((d: { onLine: (line: SpokenLine) => void }) => {
          onLine = d.onLine;
          return { start: vi.fn(async () => ({ mic: true, call: false })), stop: listenerStop };
        }),
      })
    );
    await session.start();
    expect(states.at(-1)).toMatchObject({ status: 'listening', call: false });
  });

  it('fails plainly, holding nothing open, when the mic is refused', async () => {
    const session = createListeningSession(
      deps({
        createListener: vi.fn(() => ({
          start: vi.fn(async () => {
            throw new DOMException('denied', 'NotAllowedError');
          }),
          stop: listenerStop,
        })),
      })
    );
    await session.start();
    expect(states.at(-1)).toEqual({ status: 'failed', reason: 'mic' });
    expect(keeperStop).toHaveBeenCalled();
  });

  it('names the device, as its own reason, when the only mic is a Bluetooth headset', async () => {
    const session = createListeningSession(
      deps({
        createListener: vi.fn(() => ({
          start: vi.fn(async () => {
            throw new BluetoothMicUnavailableError('MOMENTUM 4');
          }),
          stop: listenerStop,
        })),
      })
    );
    await session.start();
    expect(states.at(-1)).toEqual({
      status: 'failed',
      reason: 'bluetoothMic',
      device: 'MOMENTUM 4',
    });
    expect(keeperStop).toHaveBeenCalled();
  });

  it("fails plainly when the speech model can't be readied", async () => {
    const session = createListeningSession(
      deps({ readySpeechModel: vi.fn(async () => Promise.reject(new Error('offline'))) })
    );
    await session.start();
    expect(states.at(-1)).toEqual({ status: 'failed', reason: 'speechModel' });
  });

  it('stops listening and ends the conversation going on', async () => {
    const session = createListeningSession(deps());
    await session.start();
    session.stop();
    expect(listenerStop).toHaveBeenCalled();
    expect(keeperStop).toHaveBeenCalled();
    expect(states.at(-1)).toEqual({ status: 'off' });
  });

  it('never starts listening when stopped while the speech model is still downloading', async () => {
    let ready: (id: string) => void = () => {};
    const d = deps({ readySpeechModel: vi.fn(() => new Promise<string>((r) => (ready = r))) });
    const session = createListeningSession(d);
    const starting = session.start();
    session.stop();
    ready('small');
    await starting;
    expect(d.createListener).not.toHaveBeenCalled();
    expect(states.at(-1)).toEqual({ status: 'off' });
  });
});
