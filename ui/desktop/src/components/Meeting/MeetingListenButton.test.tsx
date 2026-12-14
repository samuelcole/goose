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
      summaryFor: vi.fn(async (_source: unknown) => undefined as string | undefined),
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

  it('shows each note with its sources; opening one shows the summary and what was said', async () => {
    const user = userEvent.setup({ delay: null });
    store.summaryFor.mockImplementation(async (source: unknown) =>
      (source as { conversationId?: string }).conversationId === 'meeting-fred'
        ? 'Fred explained the grant rules.'
        : undefined
    );
    renderWithIntl(<MeetingListenButton />);
    const fred = {
      title: 'Call with Fred',
      lines: [3, 5] as [number, number],
      at: '2026-12-03T15:00:00.000Z',
      conversationId: 'meeting-fred',
      content: 'In "Call with Fred" on 2026-12-03:\nFred: the grant only funds real users.',
    };
    act(() =>
      store.set({
        phase: 'off',
        notes: [
          {
            id: 'note-0',
            at: '2026-12-14T14:00:00.000Z',
            kind: 'recollection',
            meeting: 'Conversation at 2:00 PM',
            note: 'Fred said the grant only funds real users.',
            sources: [fred],
          },
          {
            id: 'note-1',
            at: '2026-12-14T14:00:00.000Z',
            kind: 'reflection',
            meeting: 'Conversation at 2:00 PM',
            note: 'This connects to what Fred said.',
            sources: [{ ...fred, conversationId: 'unsummarized' }],
          },
        ],
      })
    );

    expect(screen.getAllByText(/Call with Fred/)).toHaveLength(2);
    expect(screen.queryByText('Fred: the grant only funds real users.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ask about this' })).not.toBeInTheDocument();

    const open = screen.getByRole('button', { name: /Fred said the grant only funds real users/ });
    expect(open).toHaveAttribute('aria-expanded', 'false');
    await user.click(open);
    expect(open).toHaveAttribute('aria-expanded', 'true');
    expect(await screen.findByText('Fred explained the grant rules.')).toBeInTheDocument();
    expect(screen.getByText('Fred: the grant only funds real users.')).toBeInTheDocument();
    expect(store.summaryFor).toHaveBeenCalledWith(fred);

    await user.click(screen.getByRole('button', { name: /This connects to what Fred said/ }));
    expect(await screen.findByText('No summary of this conversation.')).toBeInTheDocument();
    expect(startNewSession).not.toHaveBeenCalled();

    await user.click(screen.getAllByRole('button', { name: 'Ask about this' })[0]);
    expect(startNewSession).toHaveBeenCalledTimes(1);
    const message = startNewSession.mock.calls[0][0] as string;
    expect(message).toContain('Fred said the grant only funds real users.');
    expect(message).toContain('Fred: the grant only funds real users.');
    expect(message).toContain('Fred explained the grant rules.');
    expect(store.dismiss).toHaveBeenCalledWith('note-0');

    await user.click(screen.getAllByRole('button', { name: 'Dismiss' })[1]);
    expect(store.dismiss).toHaveBeenCalledWith('note-1');
  });

  it('says how long ago a note from before came up, and keeps it current', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    try {
      vi.setSystemTime(new Date('2026-12-14T14:23:00.000Z'));
      renderWithIntl(<MeetingListenButton />);
      act(() =>
        store.set({
          phase: 'off',
          notes: [
            {
              id: 'note-0',
              at: '2026-12-14T14:00:00.000Z',
              kind: 'recollection',
              meeting: 'Conversation at 2:00 PM',
              note: 'Fred said the grant only funds real users.',
              sources: [],
            },
          ],
        })
      );
      expect(screen.getByText('23 minutes ago')).toBeInTheDocument();
      expect(screen.queryByText('From before')).not.toBeInTheDocument();

      act(() => {
        vi.setSystemTime(new Date('2026-12-14T17:05:00.000Z'));
        vi.advanceTimersByTime(60_000);
      });
      expect(screen.getByText('3 hours ago')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
