import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { defineMessages, useIntl } from '../i18n';
import { cn } from '../utils';
import type { TurnContext } from './messageRowContext';
import type { SearchTrailEntry, SearchTrailPage } from '../acp/searchTrail';
import { reopenPageInPane } from '../acp/webPane';

const i18n = defineMessages({
  toggle: {
    id: 'researchJourney.toggle',
    defaultMessage:
      'How this was found · {searches, plural, one {# search} other {# searches}}, {pages, plural, one {# page} other {# pages}}',
  },
  searchLine: {
    id: 'researchJourney.searchLine',
    defaultMessage:
      'Searched for “{query}” — {count, plural, =0 {no results} one {# result} other {# results}}',
  },
  noUsefulResults: {
    id: 'researchJourney.noUsefulResults',
    defaultMessage: 'No useful results',
  },
  statusCited: { id: 'researchJourney.statusCited', defaultMessage: 'Cited' },
  statusOpened: { id: 'researchJourney.statusOpened', defaultMessage: 'Opened' },
  statusBlocked: { id: 'researchJourney.statusBlocked', defaultMessage: 'Needed sign-in' },
  statusNotFound: { id: 'researchJourney.statusNotFound', defaultMessage: 'Page not found' },
  quoted: { id: 'researchJourney.quoted', defaultMessage: '“{text}”' },
});

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

interface ResearchJourneyProps {
  sessionId: string;
  turn?: TurnContext;
}

export default function ResearchJourney({ sessionId, turn }: ResearchJourneyProps) {
  const intl = useIntl();
  const [open, setOpen] = useState(false);
  const trail = turn?.searchTrail;
  if (!trail || trail.searches.length === 0) return null;

  const pagesBySearch = (search: SearchTrailEntry): SearchTrailPage[] =>
    trail.pages.filter((p) => p.searchId === search.searchId).sort((a, b) => a.rank - b.rank);

  function statusLabel(page: SearchTrailPage): string {
    if (page.status === 'cited') return intl.formatMessage(i18n.statusCited);
    if (page.status === 'opened') return intl.formatMessage(i18n.statusOpened);
    return page.reason === 'blocked'
      ? intl.formatMessage(i18n.statusBlocked)
      : intl.formatMessage(i18n.statusNotFound);
  }

  function handlePageClick(page: SearchTrailPage): void {
    if (page.status === 'failed') return;
    void reopenPageInPane(sessionId, page.landedUrl ?? page.url, page.quotedText);
  }

  return (
    <div data-testid="research-journey" className="mt-1 text-xs">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="flex items-center gap-1 text-text-muted hover:text-text-primary"
        aria-expanded={open}
      >
        <ChevronRight className={cn('h-3 w-3 transition-transform', open && 'rotate-90')} />
        {intl.formatMessage(i18n.toggle, {
          searches: trail.searches.length,
          pages: trail.pages.length,
        })}
      </button>
      {open && (
        <div className="mt-1 space-y-2 pl-4 text-text-muted">
          {trail.searches.map((search) => {
            const pages = pagesBySearch(search);
            return (
              <div key={search.searchId}>
                <p>
                  {intl.formatMessage(i18n.searchLine, {
                    query: search.query,
                    count: search.results.length,
                  })}
                </p>
                {pages.length === 0 ? (
                  <p className="pl-4 italic">{intl.formatMessage(i18n.noUsefulResults)}</p>
                ) : (
                  <ul className="list-disc space-y-1 pl-4">
                    {pages.map((page) => (
                      <li key={`${page.searchId}-${page.rank}`}>
                        <button
                          type="button"
                          onClick={() => handlePageClick(page)}
                          disabled={page.status === 'failed'}
                          className={cn(
                            'text-left',
                            page.status === 'failed'
                              ? 'cursor-default italic'
                              : 'text-text-primary underline-offset-2 hover:underline'
                          )}
                        >
                          {hostOf(page.landedUrl ?? page.url)} — {statusLabel(page)}
                        </button>
                        {page.quotedText && (
                          <p className="pl-4 italic">
                            {intl.formatMessage(i18n.quoted, { text: page.quotedText })}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
