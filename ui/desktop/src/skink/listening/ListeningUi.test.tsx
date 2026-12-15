import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import type { ReactNode } from 'react';
import { IntlTestWrapper } from '../../i18n/test-utils';
import ListeningCard from '../../components/settings/app/ListeningCard';
import ListeningIndicator from './ListeningIndicator';
import type { ConversationProgress, HeardConversation } from './conversationKeeper';
import type { ListeningState } from './listeningSession';

const listening = vi.hoisted(() => ({
  value: null as null | {
    state: ListeningState;
    conversations: HeardConversation[];
    inProgress?: ConversationProgress;
    disclaimerAccepted: boolean;
    turnOn: ReturnType<typeof vi.fn>;
    turnOff: ReturnType<typeof vi.fn>;
    dismiss: ReturnType<typeof vi.fn>;
  },
}));
vi.mock(import('./ListeningContext'), async (importOriginal) => ({
  ...(await importOriginal()),
  useListening: () => listening.value as never,
}));

function use(state: ListeningState, over: Partial<NonNullable<typeof listening.value>> = {}) {
  listening.value = {
    state,
    conversations: [],
    disclaimerAccepted: false,
    turnOn: vi.fn(),
    turnOff: vi.fn(),
    dismiss: vi.fn(),
    ...over,
  };
  return listening.value;
}

const wrapper = ({ children }: { children: ReactNode }) => (
  <MemoryRouter>
    <IntlTestWrapper>{children}</IntlTestWrapper>
  </MemoryRouter>
);

afterEach(() => {
  listening.value = null;
});

describe('ListeningCard', () => {
  it('asks the user to accept responsibility before listening the first time', async () => {
    const value = use({ status: 'off' });
    render(<ListeningCard />, { wrapper });
    await userEvent.click(screen.getByRole('switch'));
    expect(value.turnOn).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toHaveTextContent(/you're responsible/i);
    expect(screen.getByRole('dialog')).toHaveTextContent(/no audio is kept/i);
    await userEvent.click(screen.getByRole('button', { name: 'Turn on listening' }));
    expect(value.turnOn).toHaveBeenCalledWith(true);
  });

  it('leaves listening off when the disclaimer is cancelled', async () => {
    const value = use({ status: 'off' });
    render(<ListeningCard />, { wrapper });
    await userEvent.click(screen.getByRole('switch'));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(value.turnOn).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('turns on straight away once the disclaimer was accepted, and off again', async () => {
    const value = use({ status: 'off' }, { disclaimerAccepted: true });
    const { rerender } = render(<ListeningCard />, { wrapper });
    await userEvent.click(screen.getByRole('switch'));
    expect(value.turnOn).toHaveBeenCalledWith();
    use({ status: 'listening', call: true }, { disclaimerAccepted: true, turnOff: value.turnOff });
    rerender(<ListeningCard />);
    expect(screen.getByRole('switch')).toBeChecked();
    await userEvent.click(screen.getByRole('switch'));
    expect(value.turnOff).toHaveBeenCalled();
  });

  it('says how to let Skink hear calls when it hears only the mic', () => {
    use({ status: 'listening', call: false }, { disclaimerAccepted: true });
    render(<ListeningCard />, { wrapper });
    expect(screen.getByTestId('listening-status')).toHaveTextContent(/can't hear your calls/i);
  });

  it('shows the speech model download', () => {
    use({ status: 'preparing', downloadPercent: 42 }, { disclaimerAccepted: true });
    render(<ListeningCard />, { wrapper });
    expect(screen.getByTestId('listening-status')).toHaveTextContent('42%');
  });

  it('says plainly when the mic was refused', () => {
    use({ status: 'failed', reason: 'mic' }, { disclaimerAccepted: true });
    render(<ListeningCard />, { wrapper });
    expect(screen.getByTestId('listening-status')).toHaveTextContent(/microphone/i);
  });
});

describe('ListeningIndicator', () => {
  const heard: HeardConversation = {
    conversation: {
      id: 'c1',
      title: 'Conversation at 10:00 AM',
      startedAt: '2026-12-15T10:00:00Z',
    },
    endedAt: '2026-12-15T10:20:00Z',
    summary: 'You agreed to send the draft tonight.',
    lines: [
      { index: 0, at: '2026-12-15T10:00:00Z', speaker: 'You', isUser: true, text: 'Tonight.' },
    ],
  };

  it('shows nothing while listening is off and nothing was heard', () => {
    use({ status: 'off' });
    render(<ListeningIndicator />, { wrapper });
    expect(screen.queryByTestId('listening-indicator')).not.toBeInTheDocument();
  });

  it('keeps what was heard reachable after listening is paused', async () => {
    use({ status: 'off' }, { conversations: [heard], disclaimerAccepted: true });
    render(<ListeningIndicator />, { wrapper });
    expect(screen.getByTestId('listening-indicator')).toHaveTextContent('Not listening');
    await userEvent.click(screen.getByTestId('listening-indicator'));
    expect(screen.getByRole('dialog')).toHaveTextContent('You agreed to send the draft tonight.');
    expect(screen.queryByRole('button', { name: 'Pause listening' })).not.toBeInTheDocument();
  });

  it('is always showing while listening, and opens what was heard', async () => {
    use({ status: 'listening', call: true }, { conversations: [heard], disclaimerAccepted: true });
    render(<ListeningIndicator />, { wrapper });
    await userEvent.click(screen.getByTestId('listening-indicator'));
    expect(screen.getByRole('dialog')).toHaveTextContent('You agreed to send the draft tonight.');
  });

  it('shows the conversation going on now, instead of nothing heard', async () => {
    use(
      { status: 'listening', call: true },
      {
        disclaimerAccepted: true,
        inProgress: { conversation: heard.conversation, lines: 627, stage: 'going' },
      }
    );
    render(<ListeningIndicator />, { wrapper });
    await userEvent.click(screen.getByTestId('listening-indicator'));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('Conversation at 10:00 AM is still going: 627 lines so far.');
    expect(dialog).toHaveTextContent(/ends after 5 minutes of quiet, or when you pause listening/);
    expect(dialog).not.toHaveTextContent(/nothing heard yet/i);
  });

  it('says the summary is being written once a conversation ends', async () => {
    use(
      { status: 'off' },
      {
        disclaimerAccepted: true,
        inProgress: { conversation: heard.conversation, lines: 627, stage: 'summarizing' },
      }
    );
    render(<ListeningIndicator />, { wrapper });
    await userEvent.click(screen.getByTestId('listening-indicator'));
    expect(screen.getByRole('dialog')).toHaveTextContent(
      'Conversation at 10:00 AM has ended. Writing its summary…'
    );
  });

  it('pauses listening from the indicator', async () => {
    const value = use({ status: 'listening', call: true }, { disclaimerAccepted: true });
    render(<ListeningIndicator />, { wrapper });
    await userEvent.click(screen.getByTestId('listening-indicator'));
    expect(screen.getByRole('dialog')).toHaveTextContent(/nothing heard yet/i);
    await userEvent.click(screen.getByRole('button', { name: 'Pause listening' }));
    expect(value.turnOff).toHaveBeenCalled();
  });
});
