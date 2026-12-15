import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IntlTestWrapper } from '../../i18n/test-utils';

const { startNewSession } = vi.hoisted(() => ({ startNewSession: vi.fn() }));
vi.mock('../../sessions', () => ({ startNewSession }));
vi.mock('../../utils/workingDir', () => ({ getInitialWorkingDir: () => '/tmp/work' }));
vi.mock('../../hooks/useNavigation', () => ({ useNavigation: () => vi.fn() }));

import NoteCard, { type Note } from './NoteCard';

const renderWithIntl = (ui: React.ReactElement) => render(ui, { wrapper: IntlTestWrapper });

const fred = {
  title: 'Call with Fred',
  at: '2026-12-03T15:00:00.000Z',
  conversationId: 'meeting-fred',
  content: 'In "Call with Fred" on 2026-12-03:\nFred: the grant only funds real users.',
};

const note: Note = {
  id: 'note-0',
  at: '2026-12-14T14:00:00.000Z',
  during: 'Conversation at 2:00 PM',
  note: 'Fred said the grant only funds real users.',
  sources: [fred],
};

describe('NoteCard', () => {
  beforeEach(() => vi.clearAllMocks());

  it('opens to show the summary and what was said for each source, and asks about it in a new chat', async () => {
    const user = userEvent.setup();
    const summaryFor = vi.fn(async () => 'Fred explained the grant rules.');
    const onDismiss = vi.fn();
    renderWithIntl(<NoteCard note={note} summaryFor={summaryFor} onDismiss={onDismiss} />);

    expect(screen.getByText(/Call with Fred/)).toBeInTheDocument();
    expect(screen.queryByText('Fred: the grant only funds real users.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ask about this' })).not.toBeInTheDocument();

    const open = screen.getByRole('button', { name: /Fred said the grant only funds real users/ });
    expect(open).toHaveAttribute('aria-expanded', 'false');
    await user.click(open);
    expect(open).toHaveAttribute('aria-expanded', 'true');
    expect(await screen.findByText('Fred explained the grant rules.')).toBeInTheDocument();
    expect(screen.getByText('Fred: the grant only funds real users.')).toBeInTheDocument();
    expect(summaryFor).toHaveBeenCalledWith(fred);

    await user.click(screen.getByRole('button', { name: 'Ask about this' }));
    expect(startNewSession).toHaveBeenCalledTimes(1);
    const message = startNewSession.mock.calls[0][0] as string;
    expect(message).toContain('During "Conversation at 2:00 PM", Skink noted:');
    expect(message).toContain('Fred said the grant only funds real users.');
    expect(message).toContain('Fred: the grant only funds real users.');
    expect(message).toContain('Fred explained the grant rules.');
    expect(onDismiss).toHaveBeenCalledWith('note-0');
  });

  it('says when a conversation has no summary, and loads summaries only once', async () => {
    const user = userEvent.setup();
    const summaryFor = vi.fn(async () => undefined);
    renderWithIntl(<NoteCard note={note} summaryFor={summaryFor} onDismiss={vi.fn()} />);
    const open = screen.getByRole('button', { name: /Fred said/ });
    await user.click(open);
    expect(await screen.findByText('No summary of this conversation.')).toBeInTheDocument();
    await user.click(open);
    await user.click(open);
    expect(summaryFor).toHaveBeenCalledTimes(1);
  });

  it("starts closed for a different note, and never shows the last note's summary", async () => {
    const user = userEvent.setup();
    let finishLate: (text: string) => void = () => {};
    const summaryFor = vi
      .fn()
      .mockImplementationOnce(() => new Promise<string>((resolve) => (finishLate = resolve)))
      .mockResolvedValue('The second summary.');
    const { rerender } = renderWithIntl(
      <NoteCard note={note} summaryFor={summaryFor} onDismiss={vi.fn()} />
    );
    await user.click(screen.getByRole('button', { name: /Fred said/ }));

    const other: Note = { ...note, id: 'note-1', note: 'Dana asked about a livestream.' };
    rerender(<NoteCard note={other} summaryFor={summaryFor} onDismiss={vi.fn()} />);
    const open = screen.getByRole('button', { name: /Dana asked/ });
    expect(open).toHaveAttribute('aria-expanded', 'false');

    await user.click(open);
    expect(await screen.findByText('The second summary.')).toBeInTheDocument();
    await act(async () => finishLate('The first summary, arriving late.'));
    expect(screen.queryByText('The first summary, arriving late.')).not.toBeInTheDocument();
    expect(summaryFor).toHaveBeenCalledTimes(2);
  });

  it('dismisses', async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    renderWithIntl(<NoteCard note={note} summaryFor={vi.fn()} onDismiss={onDismiss} />);
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledWith('note-0');
    expect(startNewSession).not.toHaveBeenCalled();
  });

  it('shows a summary in sections: headings and points on their own lines', () => {
    renderWithIntl(
      <NoteCard
        note={{
          ...note,
          note: '## Invoices\n- The first invoice was paid.\n## Next steps\n- You: Cancel the 29th.',
        }}
        summaryFor={vi.fn()}
        onDismiss={vi.fn()}
      />
    );
    expect(screen.getByText('Invoices')).toHaveClass('font-semibold');
    expect(screen.getByText('Next steps')).toHaveClass('font-semibold');
    expect(screen.getByText('The first invoice was paid.')).toHaveClass('block');
    expect(screen.queryByText(/##/)).not.toBeInTheDocument();
    expect(screen.queryByText(/^- /)).not.toBeInTheDocument();
  });

  it('shows its own heading when given one, instead of its age', () => {
    renderWithIntl(
      <NoteCard
        note={{ ...note, heading: 'After Conversation at 2:00 PM' }}
        summaryFor={vi.fn()}
        onDismiss={vi.fn()}
      />
    );
    expect(screen.getByText('After Conversation at 2:00 PM')).toBeInTheDocument();
  });

  it('says how long ago it came up, and keeps that current', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    try {
      vi.setSystemTime(new Date('2026-12-14T14:00:20.000Z'));
      renderWithIntl(<NoteCard note={note} summaryFor={vi.fn()} onDismiss={vi.fn()} />);
      expect(screen.getByText('Just now')).toBeInTheDocument();
      act(() => {
        vi.setSystemTime(new Date('2026-12-14T14:22:00.000Z'));
        vi.advanceTimersByTime(60_000);
      });
      expect(screen.getByText('23 minutes ago')).toBeInTheDocument();
      act(() => {
        vi.setSystemTime(new Date('2026-12-14T17:04:00.000Z'));
        vi.advanceTimersByTime(60_000);
      });
      expect(screen.getByText('3 hours ago')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
