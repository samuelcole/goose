import { Bot, Globe } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { defineMessages, useIntl } from '../../i18n';

const i18n = defineMessages({
  fromSite: { id: 'question.fromSite', defaultMessage: '{host} asks' },
  fromAgent: { id: 'question.fromAgent', defaultMessage: 'Your agent asks' },
});

export type Asker = { site: string } | 'agent';

// Only https gets the short name, so an http origin never reads as the https one.
export function siteLabel(origin: string): string {
  try {
    const url = new URL(origin);
    return url.protocol === 'https:' ? url.host : url.origin;
  } catch {
    return origin;
  }
}

/**
 * One permission question, drawn by the app in the chat. It always names who
 * is asking -- a site by its host, or the agent -- because the answer widens
 * what that one can do.
 */
export function QuestionCard({
  kind,
  asker,
  title,
  children,
  actions,
}: {
  kind: string;
  asker: Asker;
  title: ReactNode;
  children?: ReactNode;
  actions: ReactNode;
}) {
  const intl = useIntl();
  const titleId = useId();
  const fromSite = asker !== 'agent';
  return (
    <section
      role="group"
      aria-labelledby={titleId}
      data-testid={`question-${kind}`}
      className="rounded-lg border border-blue-500/40 bg-background-primary p-3 shadow-sm"
    >
      <div
        className="flex items-center gap-1.5 text-xs font-medium text-text-secondary"
        data-testid="question-asker"
      >
        {fromSite ? <Globe size={12} /> : <Bot size={12} />}
        {fromSite
          ? intl.formatMessage(i18n.fromSite, { host: siteLabel(asker.site) })
          : intl.formatMessage(i18n.fromAgent)}
      </div>
      <p id={titleId} className="mt-1 break-words text-sm text-text-primary">
        {title}
      </p>
      {children}
      <div className="mt-3 flex flex-wrap justify-end gap-2">{actions}</div>
    </section>
  );
}
