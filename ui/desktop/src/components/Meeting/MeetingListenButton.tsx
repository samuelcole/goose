import { Mic, Pause, X } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useNavigation } from '../../hooks/useNavigation';
import { defineMessages, useIntl } from '../../i18n';
import { startNewSession } from '../../sessions';
import { meetingStore, type MeetingNote, type NoteSource } from '../../skink/ambient/meetingStore';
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
  justNow: { id: 'meeting.justNow', defaultMessage: 'Just now' },
  reflection: { id: 'meeting.reflection', defaultMessage: 'After {meeting}' },
  ask: { id: 'meeting.ask', defaultMessage: 'Ask about this' },
  summary: { id: 'meeting.summary', defaultMessage: 'Summary' },
  noSummary: { id: 'meeting.noSummary', defaultMessage: 'No summary of this conversation.' },
  loadingSummary: { id: 'meeting.loadingSummary', defaultMessage: 'Looking for a summary…' },
  said: { id: 'meeting.said', defaultMessage: 'What was said' },
  dismiss: { id: 'meeting.dismiss', defaultMessage: 'Dismiss' },
});

/** What was said, without the "In <title> on <date>:" line a memory starts with. */
function saidIn(source: NoteSource): string | undefined {
  const content = source.content?.trim();
  if (!content) return undefined;
  return content.startsWith('In "') ? content.slice(content.indexOf('\n') + 1).trim() : content;
}

function chatAbout(note: MeetingNote, summaries: (string | undefined)[]): string {
  const sources = note.sources
    .map((source, i) => {
      const parts = [`From ${source.title}, ${source.at.slice(0, 10)}:`];
      if (summaries[i]) parts.push(`Summary: ${summaries[i]}`);
      const said = saidIn(source);
      if (said) parts.push(`What was said:\n${said}`);
      return parts.join('\n');
    })
    .join('\n\n');
  return `During "${note.meeting}", Skink noted:\n\n${note.note}\n\n${sources}`;
}

const MINUTE = 60_000;

function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), MINUTE);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function useAge(at: string): string {
  const intl = useIntl();
  const now = useMinuteClock();
  const minutes = Math.floor((now - Date.parse(at)) / MINUTE);
  if (minutes < 1) return intl.formatMessage(i18n.justNow);
  if (minutes < 60) return intl.formatRelativeTime(-minutes, 'minute', { numeric: 'always' });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return intl.formatRelativeTime(-hours, 'hour', { numeric: 'always' });
  return intl.formatRelativeTime(-Math.floor(hours / 24), 'day', { numeric: 'auto' });
}

type Summary = { state: 'loading' } | { state: 'done'; text?: string };

function NoteCard({ note }: { note: MeetingNote }) {
  const intl = useIntl();
  const setView = useNavigation();
  const [open, setOpen] = useState(false);
  const [summaries, setSummaries] = useState<Summary[]>([]);
  const age = useAge(note.at);

  function toggle() {
    const opening = !open;
    setOpen(opening);
    if (!opening || summaries.length > 0) return;
    setSummaries(note.sources.map(() => ({ state: 'loading' })));
    note.sources.forEach((source, i) => {
      void meetingStore
        .summaryFor(source)
        .catch(() => undefined)
        .then((text) =>
          setSummaries((all) => all.map((s, j) => (j === i ? { state: 'done', text } : s)))
        );
    });
  }

  return (
    <div className="rounded-lg border border-border-primary bg-background-primary p-3 text-sm shadow-md">
      <div className="mb-1 flex items-start justify-between gap-2">
        <span className="text-xs text-text-secondary">
          {note.kind === 'reflection'
            ? intl.formatMessage(i18n.reflection, { meeting: note.meeting })
            : age}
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
      <button
        type="button"
        className="no-drag block w-full text-left"
        aria-expanded={open}
        onClick={toggle}
      >
        <p className="text-text-primary">{note.note}</p>
        {!open && (
          <ul className="mt-2 text-xs text-text-secondary">
            {note.sources.map((source, i) => (
              <li key={i}>
                {source.title}
                {source.at
                  ? `, ${intl.formatDate(source.at, { month: 'short', day: 'numeric' })}`
                  : ''}
              </li>
            ))}
          </ul>
        )}
      </button>
      {open && (
        <div className="mt-2 max-h-80 space-y-3 overflow-y-auto">
          {note.sources.map((source, i) => {
            const summary = summaries[i];
            const said = saidIn(source);
            return (
              <div key={i} className="border-t border-border-primary pt-2">
                <div className="text-xs text-text-secondary">
                  {source.title}
                  {source.at
                    ? `, ${intl.formatDate(source.at, { month: 'short', day: 'numeric' })}`
                    : ''}
                </div>
                {source.conversationId && (
                  <div className="mt-1">
                    <div className="text-xs font-medium text-text-secondary">
                      {intl.formatMessage(i18n.summary)}
                    </div>
                    <p className="text-text-primary">
                      {summary?.state === 'done'
                        ? (summary.text ?? intl.formatMessage(i18n.noSummary))
                        : intl.formatMessage(i18n.loadingSummary)}
                    </p>
                  </div>
                )}
                {said && (
                  <div className="mt-1">
                    <div className="text-xs font-medium text-text-secondary">
                      {intl.formatMessage(i18n.said)}
                    </div>
                    <p className="whitespace-pre-line text-text-primary">{said}</p>
                  </div>
                )}
              </div>
            );
          })}
          <button
            type="button"
            className="no-drag rounded-md bg-background-secondary px-2 py-1 text-xs text-text-primary hover:bg-black/10 dark:hover:bg-white/10"
            onClick={() => {
              meetingStore.dismiss(note.id);
              const texts = summaries.map((s) => (s.state === 'done' ? s.text : undefined));
              void startNewSession(chatAbout(note, texts), setView, getInitialWorkingDir());
            }}
          >
            {intl.formatMessage(i18n.ask)}
          </button>
        </div>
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
