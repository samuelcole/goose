// A note about something Skink noticed (SKK-263, from SKK-166): a short line
// with its sources and age. Opening it shows each source's summary and what
// was said, and "Ask about this" starts a chat about it. The card never acts
// on its own.
import { X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigation } from '../../hooks/useNavigation';
import { defineMessages, useIntl } from '../../i18n';
import { startNewSession } from '../../sessions';
import { getInitialWorkingDir } from '../../utils/workingDir';

const i18n = defineMessages({
  justNow: { id: 'noteCard.justNow', defaultMessage: 'Just now' },
  ask: { id: 'noteCard.ask', defaultMessage: 'Ask about this' },
  summary: { id: 'noteCard.summary', defaultMessage: 'Summary' },
  noSummary: { id: 'noteCard.noSummary', defaultMessage: 'No summary of this conversation.' },
  loadingSummary: { id: 'noteCard.loadingSummary', defaultMessage: 'Looking for a summary…' },
  said: { id: 'noteCard.said', defaultMessage: 'What was said' },
  dismiss: { id: 'noteCard.dismiss', defaultMessage: 'Dismiss' },
});

export interface NoteSource {
  title: string;
  at: string;
  /** The conversation the memory came from, if it came from one. */
  conversationId?: string;
  /** What the memory says. */
  content?: string;
}

export interface Note {
  id: string;
  /** When the note came up. */
  at: string;
  note: string;
  sources: NoteSource[];
  /** What was going on when it came up, such as a conversation's title. */
  during?: string;
  /** Shown in place of the note's age. */
  heading?: string;
}

/** What was said, without the "In <title> on <date>:" line a memory starts with. */
function saidIn(source: NoteSource): string | undefined {
  const content = source.content?.trim();
  if (!content) return undefined;
  return content.startsWith('In "') ? content.slice(content.indexOf('\n') + 1).trim() : content;
}

function chatAbout(note: Note, summaries: (string | undefined)[]): string {
  const sources = note.sources
    .map((source, i) => {
      const parts = [`From ${source.title}, ${source.at.slice(0, 10)}:`];
      if (summaries[i]) parts.push(`Summary: ${summaries[i]}`);
      const said = saidIn(source);
      if (said) parts.push(`What was said:\n${said}`);
      return parts.join('\n');
    })
    .join('\n\n');
  const intro = note.during ? `During "${note.during}", Skink noted:` : 'Skink noted:';
  return `${intro}\n\n${note.note}\n\n${sources}`;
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

/** A note's text: "## " lines as headings, "- " lines as points, other lines as they are. */
function NoteText({ text }: { text: string }) {
  return (
    <p className="text-text-primary">
      {text.split('\n').map((line, i) =>
        line.startsWith('## ') ? (
          <span key={i} className="mt-2 block font-semibold first:mt-0">
            {line.slice(3)}
          </span>
        ) : line.startsWith('- ') ? (
          <span key={i} className="flex gap-1.5 pl-1">
            <span aria-hidden="true">•</span>
            <span className="block">{line.slice(2)}</span>
          </span>
        ) : (
          <span key={i} className="block">
            {line}
          </span>
        )
      )}
    </p>
  );
}

export default function NoteCard({
  note,
  summaryFor,
  onDismiss,
}: {
  note: Note;
  summaryFor: (source: NoteSource) => Promise<string | undefined>;
  onDismiss: (id: string) => void;
}) {
  const intl = useIntl();
  const setView = useNavigation();
  const [open, setOpen] = useState(false);
  const [summaries, setSummaries] = useState<Summary[]>([]);
  const [shownId, setShownId] = useState(note.id);
  const noteId = useRef(note.id);
  noteId.current = note.id;
  const age = useAge(note.at);

  // A card given a different note starts afresh, so it never shows the last
  // note's summaries against this one's sources.
  if (shownId !== note.id) {
    setShownId(note.id);
    setOpen(false);
    setSummaries([]);
  }

  function toggle() {
    const opening = !open;
    setOpen(opening);
    if (!opening || summaries.length > 0) return;
    setSummaries(note.sources.map(() => ({ state: 'loading' })));
    const forId = note.id;
    note.sources.forEach((source, i) => {
      void summaryFor(source)
        .catch(() => undefined)
        .then((text) => {
          if (noteId.current !== forId) return;
          setSummaries((all) => all.map((s, j) => (j === i ? { state: 'done', text } : s)));
        });
    });
  }

  const dated = (source: NoteSource) =>
    source.at ? `, ${intl.formatDate(source.at, { month: 'short', day: 'numeric' })}` : '';

  return (
    <div className="rounded-lg border border-border-primary bg-background-primary p-3 text-sm shadow-md">
      <div className="mb-1 flex items-start justify-between gap-2">
        <span className="text-xs text-text-secondary">{note.heading ?? age}</span>
        <button
          type="button"
          className="no-drag text-text-secondary hover:text-text-primary"
          onClick={() => onDismiss(note.id)}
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
        <NoteText text={note.note} />
        {!open && (
          <ul className="mt-2 text-xs text-text-secondary">
            {note.sources.map((source, i) => (
              <li key={i}>
                {source.title}
                {dated(source)}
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
                  {dated(source)}
                </div>
                {source.conversationId && (
                  <div className="mt-1">
                    <div className="text-xs font-medium text-text-secondary">
                      {intl.formatMessage(i18n.summary)}
                    </div>
                    <NoteText
                      text={
                        summary?.state === 'done'
                          ? (summary.text ?? intl.formatMessage(i18n.noSummary))
                          : intl.formatMessage(i18n.loadingSummary)
                      }
                    />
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
              onDismiss(note.id);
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
