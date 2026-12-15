import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { ListeningProvider, useListening } from './ListeningContext';
import type { ListeningSessionDeps } from './listeningSession';
import { forgetDictation, noteDictation } from './dictationTimes';

const sessions = vi.hoisted(() => ({
  made: [] as {
    deps: ListeningSessionDeps;
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
  }[],
}));
const kept = vi.hoisted(() => ({
  onConversation: undefined as undefined | ((h: unknown) => void),
}));
vi.mock(import('./conversationKeeper'), async (importOriginal) => ({
  ...(await importOriginal()),
  createConversationKeeper: ((deps: { onConversation: (h: unknown) => void }) => {
    kept.onConversation = deps.onConversation;
    return { take: vi.fn(), current: () => null, stop: vi.fn() };
  }) as never,
}));
const listeners = vi.hoisted(() => ({
  deps: undefined as undefined | { skipMic?: (startedAt: number, endedAt: number) => boolean },
}));
vi.mock(import('./listener'), async (importOriginal) => ({
  ...(await importOriginal()),
  createListener: ((deps: { skipMic?: (startedAt: number, endedAt: number) => boolean }) => {
    listeners.deps = deps;
    return { start: vi.fn(), stop: vi.fn() };
  }) as never,
}));
vi.mock(import('./listeningSession'), async (importOriginal) => ({
  ...(await importOriginal()),
  createListeningSession: (deps: ListeningSessionDeps) => {
    const session = {
      deps,
      start: vi.fn(async () => deps.onState({ status: 'listening', call: true })),
      stop: vi.fn(() => deps.onState({ status: 'off' })),
    };
    sessions.made.push(session);
    return session;
  },
}));

let api: ReturnType<typeof useListening>;
function Probe() {
  api = useListening();
  return <div data-testid="status">{api?.state.status}</div>;
}

function mount(saved: unknown, strict = false) {
  vi.spyOn(window.electron, 'getSetting').mockResolvedValue(saved as never);
  const tree = (
    <ListeningProvider>
      <Probe />
    </ListeningProvider>
  );
  return render(strict ? <StrictMode>{tree}</StrictMode> : tree);
}

const live = () => sessions.made.filter((s) => s.stop.mock.calls.length === 0);

beforeEach(() => {
  sessions.made = [];
  vi.spyOn(window.electron, 'setSetting').mockResolvedValue(undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('ListeningProvider', () => {
  it('starts listening again after a restart when it was left on, with one live session', async () => {
    mount({ on: true, disclaimerAccepted: true }, true);
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('listening'));
    expect(live()).toHaveLength(1);
  });

  it("won't start from a saved setting whose disclaimer was never accepted", async () => {
    mount({ on: true, disclaimerAccepted: false });
    await act(async () => {});
    expect(sessions.made).toHaveLength(0);
  });

  it("won't start from a saved setting missing the disclaimer", async () => {
    mount({ on: true });
    await act(async () => {});
    expect(sessions.made).toHaveLength(0);
  });

  it('stays off when it was left off', async () => {
    mount({ on: false, disclaimerAccepted: true });
    await act(async () => {});
    expect(sessions.made).toHaveLength(0);
  });

  it("won't turn on before the disclaimer is accepted", async () => {
    mount(undefined);
    await act(async () => api!.turnOn());
    expect(sessions.made).toHaveLength(0);
    expect(window.electron.setSetting).not.toHaveBeenCalled();
  });

  it('remembers the accepted disclaimer and the switch', async () => {
    mount(undefined);
    await act(async () => api!.turnOn(true));
    expect(window.electron.setSetting).toHaveBeenCalledWith('skinkListening', {
      on: true,
      disclaimerAccepted: true,
    });
    expect(live()).toHaveLength(1);
    await act(async () => api!.turnOff());
    expect(window.electron.setSetting).toHaveBeenLastCalledWith('skinkListening', {
      on: false,
      disclaimerAccepted: true,
    });
    expect(live()).toHaveLength(0);
  });

  it('shows each conversation heard, newest first', async () => {
    mount({ on: true, disclaimerAccepted: true });
    await waitFor(() => expect(live()).toHaveLength(1));
    live()[0].deps.createKeeper();
    const heard = (id: string) => ({
      conversation: { id, title: id, startedAt: '' },
      lines: [],
      endedAt: '',
    });
    act(() => kept.onConversation!(heard('first')));
    act(() => kept.onConversation!(heard('second')));
    expect(api!.conversations.map((c) => c.conversation.id)).toEqual(['second', 'first']);
    act(() => api!.dismiss('second'));
    expect(api!.conversations.map((c) => c.conversation.id)).toEqual(['first']);
  });

  it("leaves out what the mic hears while Skink's own dictation records", async () => {
    mount({ on: true, disclaimerAccepted: true });
    await waitFor(() => expect(live()).toHaveLength(1));
    live()[0].deps.createListener({ onLine: () => {} });
    forgetDictation();
    expect(listeners.deps?.skipMic?.(1_000, 2_000)).toBe(false);
    noteDictation(true, 1_500);
    expect(listeners.deps?.skipMic?.(1_000, 2_000)).toBe(true);
    forgetDictation();
  });
});
