// Always showing while listening is on (SKK-264): what Skink is doing, the
// conversations it heard as note cards, and a way to pause.
import { useState } from 'react';
import { defineMessages, useIntl } from '../../i18n';
import { cn } from '../../utils';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../../components/ui/dialog';
import NoteCard from '../../components/Notes/NoteCard';
import { useListening } from './ListeningContext';
import { ListeningStatus } from './ListeningStatus';
import { noteFor } from './conversationNote';

const i18n = defineMessages({
  listening: { id: 'listening.indicator.listening', defaultMessage: 'Listening' },
  preparing: { id: 'listening.indicator.preparing', defaultMessage: 'Getting ready' },
  stopped: { id: 'listening.indicator.stopped', defaultMessage: 'Not listening' },
  title: { id: 'listening.indicator.title', defaultMessage: 'Conversations' },
  nothingYet: { id: 'listening.indicator.nothingYet', defaultMessage: 'Nothing heard yet.' },
  going: {
    id: 'listening.indicator.going',
    defaultMessage:
      '{title} is still going: {lines, plural, one {# line} other {# lines}} so far. It ends after 5 minutes of quiet, or when you pause listening.',
  },
  summarizing: {
    id: 'listening.indicator.summarizing',
    defaultMessage: '{title} has ended. Writing its summary…',
  },
  pause: { id: 'listening.indicator.pause', defaultMessage: 'Pause listening' },
});

export default function ListeningIndicator() {
  const intl = useIntl();
  const listening = useListening();
  const [open, setOpen] = useState(false);
  if (!listening) return null;
  // Paused, it stays while there's something heard to look back at.
  if (
    listening.state.status === 'off' &&
    listening.conversations.length === 0 &&
    !listening.inProgress
  )
    return null;
  const { state, conversations, inProgress, turnOff, dismiss } = listening;
  const label =
    state.status === 'listening'
      ? i18n.listening
      : state.status === 'preparing'
        ? i18n.preparing
        : i18n.stopped;
  const summaries = new Map(conversations.map((c) => [c.conversation.id, c.summary]));

  return (
    <>
      <button
        type="button"
        data-testid="listening-indicator"
        className="no-drag flex items-center gap-1.5 rounded-full px-2 py-1 text-xs text-text-secondary hover:bg-background-tertiary"
        onClick={() => setOpen(true)}
      >
        <span
          aria-hidden="true"
          className={cn(
            'h-2 w-2 rounded-full',
            state.status === 'listening' && 'bg-red-500',
            state.status === 'preparing' && 'animate-pulse bg-text-muted',
            state.status === 'failed' && 'bg-text-muted'
          )}
        />
        {intl.formatMessage(label)}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle>{intl.formatMessage(i18n.title)}</DialogTitle>
          </DialogHeader>
          <ListeningStatus state={state} />
          <div className="max-h-[60vh] space-y-2 overflow-y-auto">
            {inProgress && (
              <p className="text-sm text-text-secondary">
                {intl.formatMessage(i18n[inProgress.stage], {
                  title: inProgress.conversation.title,
                  lines: inProgress.lines,
                })}
              </p>
            )}
            {conversations.length === 0 && !inProgress ? (
              <p className="text-sm text-text-muted">{intl.formatMessage(i18n.nothingYet)}</p>
            ) : (
              conversations.map((heard) => (
                <NoteCard
                  key={heard.conversation.id}
                  note={noteFor(heard)}
                  summaryFor={async (source) =>
                    source.conversationId ? summaries.get(source.conversationId) : undefined
                  }
                  onDismiss={dismiss}
                />
              ))
            )}
          </div>
          {state.status !== 'off' && (
            <div className="flex justify-end">
              <Button
                variant="secondary"
                onClick={() => {
                  turnOff();
                  setOpen(false);
                }}
              >
                {intl.formatMessage(i18n.pause)}
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
