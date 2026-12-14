import { Mic, Pause, X } from 'lucide-react';
import { useEffect, useSyncExternalStore } from 'react';
import { useNavigation } from '../../hooks/useNavigation';
import { defineMessages, useIntl } from '../../i18n';
import { startNewSession } from '../../sessions';
import { meetingStore, type MeetingNote } from '../../skink/ambient/meetingStore';
import { getInitialWorkingDir } from '../../utils/workingDir';

const i18n = defineMessages({
  follow: { id: 'meeting.follow', defaultMessage: 'Listen to my conversations' },
  connecting: { id: 'meeting.connecting', defaultMessage: 'Connecting to Solstone…' },
  connectingHint: {
    id: 'meeting.connectingHint',
    defaultMessage:
      'If your browser opens, enter a pairing code from Solstone: agents › connect an agent.',
  },
  listening: { id: 'meeting.listening', defaultMessage: 'Listening' },
  inConversation: { id: 'meeting.inConversation', defaultMessage: 'Listening · in a conversation' },
  pause: { id: 'meeting.pause', defaultMessage: 'Pause listening' },
  stopping: { id: 'meeting.stopping', defaultMessage: 'Thinking it over…' },
  error: { id: 'meeting.error', defaultMessage: "Couldn't listen: {error}" },
  errorPairing: {
    id: 'meeting.errorPairing',
    defaultMessage:
      'Pairing with Solstone didn’t finish. Try again, and enter the pairing code within 5 minutes.',
  },
  errorUnreachable: {
    id: 'meeting.errorUnreachable',
    defaultMessage: 'Couldn’t reach your Solstone journal. Is Solstone running?',
  },
  recollection: { id: 'meeting.recollection', defaultMessage: 'From before' },
  reflection: { id: 'meeting.reflection', defaultMessage: 'After {meeting}' },
  talk: { id: 'meeting.talk', defaultMessage: 'Talk it through' },
  dismiss: { id: 'meeting.dismiss', defaultMessage: 'Dismiss' },
});

function chatAbout(note: MeetingNote): string {
  const sources = note.sources.map((s) => `- ${s.title}, ${s.at.slice(0, 10)}`).join('\n');
  return `After "${note.meeting}", Skink noted:\n\n${note.note}\n\nSources:\n${sources}`;
}

function NoteCard({ note }: { note: MeetingNote }) {
  const intl = useIntl();
  const setView = useNavigation();
  return (
    <div className="rounded-lg border border-border-primary bg-background-primary p-3 text-sm shadow-md">
      <div className="mb-1 flex items-start justify-between gap-2">
        <span className="text-xs text-text-secondary">
          {note.kind === 'reflection'
            ? intl.formatMessage(i18n.reflection, { meeting: note.meeting })
            : intl.formatMessage(i18n.recollection)}
        </span>
        <button
          type="button"
          className="no-drag text-text-secondary hover:text-text-primary"
          onClick={() => meetingStore.dismiss(note.id)}
          aria-label={intl.formatMessage(i18n.dismiss)}
          title={intl.formatMessage(i18n.dismiss)}
        >
          <X size={14} />
        </button>
      </div>
      <p className="text-text-primary">{note.note}</p>
      <ul className="mt-2 text-xs text-text-secondary">
        {note.sources.map((source, i) => (
          <li key={i}>
            {source.title}
            {source.at ? `, ${intl.formatDate(source.at, { month: 'short', day: 'numeric' })}` : ''}
          </li>
        ))}
      </ul>
      {note.kind === 'reflection' && (
        <button
          type="button"
          className="no-drag mt-2 rounded-md bg-background-secondary px-2 py-1 text-xs text-text-primary hover:bg-black/10 dark:hover:bg-white/10"
          onClick={() => {
            meetingStore.dismiss(note.id);
            void startNewSession(chatAbout(note), setView, getInitialWorkingDir());
          }}
        >
          {intl.formatMessage(i18n.talk)}
        </button>
      )}
    </div>
  );
}

/**
 * Following the user's conversations once they switch it on (SKK-166):
 * Solstone transcribes, Skink reads along, finds where each conversation
 * starts and ends, and may surface a sourced note. Visible the whole time
 * it listens, with a pause control.
 */
export default function MeetingListenButton() {
  const intl = useIntl();
  const state = useSyncExternalStore(meetingStore.subscribe, meetingStore.get);

  useEffect(() => {
    void meetingStore.resume();
  }, []);

  return (
    <div className="relative flex flex-col items-end">
      {state.phase === 'off' || state.phase === 'error' ? (
        <button
          type="button"
          className="no-drag rounded-md p-1.5 text-text-secondary hover:bg-black/10 hover:text-text-primary dark:hover:bg-white/10"
          onClick={() => void meetingStore.follow()}
          title={intl.formatMessage(i18n.follow)}
          aria-label={intl.formatMessage(i18n.follow)}
          data-testid="meeting-listen"
        >
          <Mic size={16} />
        </button>
      ) : (
        <div
          className="no-drag flex items-center gap-1.5 rounded-full border border-border-primary bg-background-primary px-2 py-0.5 text-xs text-text-primary"
          data-testid="meeting-status"
        >
          <span
            className={`h-2 w-2 rounded-full ${state.phase === 'listening' ? 'bg-red-500' : 'bg-text-secondary'}`}
          />
          <span>
            {state.phase === 'connecting'
              ? intl.formatMessage(i18n.connecting)
              : state.phase === 'pausing'
                ? intl.formatMessage(i18n.stopping)
                : state.conversation
                  ? intl.formatMessage(i18n.inConversation)
                  : intl.formatMessage(i18n.listening)}
          </span>
          {state.phase === 'listening' && (
            <button
              type="button"
              className="rounded p-0.5 text-text-secondary hover:text-text-primary"
              onClick={() => void meetingStore.pause()}
              title={intl.formatMessage(i18n.pause)}
              aria-label={intl.formatMessage(i18n.pause)}
              data-testid="meeting-pause"
            >
              <Pause size={12} />
            </button>
          )}
        </div>
      )}
      {(state.phase === 'connecting' || state.phase === 'error' || state.notes.length > 0) && (
        <div className="absolute right-0 top-8 flex w-80 flex-col gap-2">
          {state.phase === 'connecting' && (
            <p className="rounded-lg bg-background-secondary p-2 text-xs text-text-secondary">
              {intl.formatMessage(i18n.connectingHint)}
            </p>
          )}
          {state.phase === 'error' && (
            <p className="rounded-lg bg-background-secondary p-2 text-xs text-text-secondary">
              {state.errorReason === 'pairing'
                ? intl.formatMessage(i18n.errorPairing)
                : state.errorReason === 'unreachable'
                  ? intl.formatMessage(i18n.errorUnreachable)
                  : intl.formatMessage(i18n.error, { error: state.error ?? '' })}
            </p>
          )}
          {state.notes.map((note) => (
            <NoteCard key={note.id} note={note} />
          ))}
        </div>
      )}
    </div>
  );
}
