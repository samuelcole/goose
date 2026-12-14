import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IntlTestWrapper } from '../../i18n/test-utils';
import type { MeetingSnapshot } from '../../skink/ambient/meetingStore';

const { store, startNewSession } = vi.hoisted(() => {
  let snapshot: MeetingSnapshot = { phase: 'off', notes: [] };
  const listeners = new Set<() => void>();
  return {
    startNewSession: vi.fn(),
    store: {
      get: () => snapshot,
      subscribe: (l: () => void) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
      set(next: MeetingSnapshot) {
        snapshot = next;
        listeners.forEach((l) => l());
      },
      follow: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      dismiss: vi.fn(),
    },
  };
});
vi.mock('../../skink/ambient/meetingStore', () => ({ meetingStore: store }));
vi.mock('../../sessions', () => ({ startNewSession }));
vi.mock('../../utils/workingDir', () => ({ getInitialWorkingDir: () => '/tmp/work' }));
vi.mock('../../hooks/useNavigation', () => ({ useNavigation: () => vi.fn() }));

import MeetingListenButton from './MeetingListenButton';

const renderWithIntl = (ui: React.ReactElement) => render(ui, { wrapper: IntlTestWrapper });

describe('MeetingListenButton', () => {
  beforeEach(() => {
    store.set({ phase: 'off', notes: [] });
    vi.clearAllMocks();
  });

  it('picks up the saved switch on mount, follows when switched on, and pauses', async () => {
    const user = userEvent.setup({ delay: null });
    renderWithIntl(<MeetingListenButton />);
    expect(store.resume).toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Listen to my conversations' }));
    expect(store.follow).toHaveBeenCalledTimes(1);

    act(() => store.set({ phase: 'listening', notes: [] }));
    expect(screen.getByText('Listening')).toBeInTheDocument();
    act(() =>
      store.set({ phase: 'listening', conversation: 'Conversation at 2:00 PM', notes: [] })
    );
    expect(screen.getByText('Listening · in a conversation')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Pause listening' }));
    expect(store.pause).toHaveBeenCalledTimes(1);
  });

  it('says how to pair while connecting, and why it could not listen', () => {
    renderWithIntl(<MeetingListenButton />);
    act(() => store.set({ phase: 'connecting', notes: [] }));
    expect(screen.getByText(/pairing code/)).toBeInTheDocument();
    act(() => store.set({ phase: 'error', error: 'journal not running', notes: [] }));
    expect(screen.getByText(/journal not running/)).toBeInTheDocument();
  });

  it('explains a failed pairing or an unreachable journal in plain words', () => {
    renderWithIntl(<MeetingListenButton />);
    act(() => store.set({ phase: 'error', error: 'raw', errorReason: 'pairing', notes: [] }));
    expect(screen.getByText(/Pairing with Solstone didn’t finish/)).toBeInTheDocument();
    expect(screen.queryByText(/raw/)).not.toBeInTheDocument();
    act(() => store.set({ phase: 'error', error: 'raw', errorReason: 'unreachable', notes: [] }));
    expect(screen.getByText(/Is Solstone running/)).toBeInTheDocument();
  });

  it('shows each note with its sources, and opens a chat about a reflection only when asked', async () => {
    const user = userEvent.setup({ delay: null });
    renderWithIntl(<MeetingListenButton />);
    act(() =>
      store.set({
        phase: 'off',
        notes: [
          {
            id: 'note-0',
            kind: 'recollection',
            meeting: 'Conversation at 2:00 PM',
            note: 'Fred said the grant only funds real users.',
            sources: [{ title: 'Call with Fred', lines: [3, 5], at: '2026-12-03T15:00:00.000Z' }],
          },
          {
            id: 'note-1',
            kind: 'reflection',
            meeting: 'Conversation at 2:00 PM',
            note: 'This connects to what Fred said.',
            sources: [{ title: 'Call with Fred', lines: [3, 5], at: '2026-12-03T15:00:00.000Z' }],
          },
        ],
      })
    );

    expect(screen.getByText('Fred said the grant only funds real users.')).toBeInTheDocument();
    expect(screen.getAllByText(/Call with Fred/)).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Talk it through' })).toHaveLength(1);
    expect(startNewSession).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Talk it through' }));
    expect(startNewSession).toHaveBeenCalledTimes(1);
    expect(startNewSession.mock.calls[0][0]).toContain('This connects to what Fred said.');
    expect(store.dismiss).toHaveBeenCalledWith('note-1');

    await user.click(screen.getAllByRole('button', { name: 'Dismiss' })[0]);
    expect(store.dismiss).toHaveBeenCalledWith('note-0');
  });
});
