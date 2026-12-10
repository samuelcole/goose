// Every permission question for a chat, asked in the chat itself (SKK-130):
// pinned above the message box so it can't scroll out of view, and never as a
// modal over the app or a strip over the page.
import { MessageCircleQuestion } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import {
  getAgentPrompt,
  sessionsAskingToUseAgent,
  subscribeToAgentGrants,
} from '../../acp/agentGrants';
import {
  getApprovalPrompt,
  sessionsWithApprovals,
  subscribeToApprovals,
} from '../../acp/actionGate';
import {
  answerBanner,
  dismissOffer,
  getBanner,
  getGrantPrompt,
  sessionsWithGrantQuestions,
  subscribeToGrants,
} from '../../acp/pageGrants';
import { defineMessages, useIntl } from '../../i18n';
import { Button } from '../ui/button';
import { ApprovalQuestion } from '../WebPane/ActingControls';
import { AgentGrantQuestion } from './AgentGrantQuestion';
import { hostOf, QuestionCard } from './QuestionCard';

const i18n = defineMessages({
  offerTitle: {
    id: 'question.siteOffer',
    defaultMessage: '{host} offers its own tools to your agent. Let it use them?',
  },
  accessTitle: {
    id: 'webPane.promptUseTitle',
    defaultMessage: 'Let the agent use what {origin} offers?',
  },
  session: { id: 'webPane.promptSession', defaultMessage: 'This session' },
  always: { id: 'webPane.promptAlways', defaultMessage: 'Always' },
  no: { id: 'webPane.promptNo', defaultMessage: 'No' },
  notNow: { id: 'question.notNow', defaultMessage: 'Not now' },
  waiting: { id: 'question.waiting', defaultMessage: 'Waiting for your answer' },
});

export function hasPendingQuestion(sessionId: string): boolean {
  return (
    getBanner(sessionId) !== null ||
    getGrantPrompt()?.sessionId === sessionId ||
    getAgentPrompt(sessionId) !== null ||
    getApprovalPrompt(sessionId) !== null
  );
}

function subscribeToQuestions(listener: () => void): () => void {
  const unsubscribes = [
    subscribeToGrants(listener),
    subscribeToAgentGrants(listener),
    subscribeToApprovals(listener),
  ];
  return () => unsubscribes.forEach((unsubscribe) => unsubscribe());
}

export function useHasPendingQuestion(sessionId: string): boolean {
  return useSyncExternalStore(subscribeToQuestions, () => hasPendingQuestion(sessionId));
}

function hasPendingQuestionElsewhere(activeSessionId: string | undefined): boolean {
  return [
    ...sessionsWithGrantQuestions(),
    ...sessionsAskingToUseAgent(),
    ...sessionsWithApprovals(),
  ].some((sessionId) => sessionId !== activeSessionId);
}

function QuestionMarker() {
  const intl = useIntl();
  const label = intl.formatMessage(i18n.waiting);
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="flex-shrink-0 text-blue-500"
      data-testid="session-question-marker"
    >
      <MessageCircleQuestion className="h-3.5 w-3.5" />
    </span>
  );
}

/**
 * Beside chats in the sidebar -- a chat's row, or a collapsed list that hides
 * it -- so a question in a chat out of view isn't missed.
 */
export function PendingQuestionMarker({ sessionIds }: { sessionIds: string[] }) {
  const pending = useSyncExternalStore(subscribeToQuestions, () =>
    sessionIds.some(hasPendingQuestion)
  );
  return pending ? <QuestionMarker /> : null;
}

/** Beside the sidebar's button while the sidebar is folded away, for any chat but the one in view. */
export function PendingQuestionsElsewhere({ activeSessionId }: { activeSessionId?: string }) {
  const pending = useSyncExternalStore(subscribeToQuestions, () =>
    hasPendingQuestionElsewhere(activeSessionId)
  );
  return pending ? <QuestionMarker /> : null;
}

function SiteOfferQuestion({ sessionId }: { sessionId: string }) {
  const intl = useIntl();
  const banner = useSyncExternalStore(subscribeToGrants, () => getBanner(sessionId));
  if (!banner) return null;
  return (
    <QuestionCard
      kind="site-offer"
      asker={{ site: banner.origin }}
      title={intl.formatMessage(i18n.offerTitle, { host: hostOf(banner.origin) })}
      actions={
        <>
          <Button variant="ghost" size="sm" onClick={() => dismissOffer(sessionId)}>
            {intl.formatMessage(i18n.notNow)}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => answerBanner(sessionId, 'always')}>
            {intl.formatMessage(i18n.always)}
          </Button>
          <Button size="sm" onClick={() => answerBanner(sessionId, 'session')}>
            {intl.formatMessage(i18n.session)}
          </Button>
        </>
      }
    />
  );
}

function SiteAccessQuestion({ sessionId }: { sessionId: string }) {
  const intl = useIntl();
  const prompt = useSyncExternalStore(subscribeToGrants, getGrantPrompt);
  if (!prompt || prompt.sessionId !== sessionId) return null;
  return (
    <QuestionCard
      kind="site-access"
      asker={{ site: prompt.origin }}
      title={intl.formatMessage(i18n.accessTitle, { origin: hostOf(prompt.origin) })}
      actions={
        <>
          <Button variant="ghost" size="sm" onClick={() => prompt.answer('no')}>
            {intl.formatMessage(i18n.no)}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => prompt.answer('always')}>
            {intl.formatMessage(i18n.always)}
          </Button>
          <Button size="sm" onClick={() => prompt.answer('session')}>
            {intl.formatMessage(i18n.session)}
          </Button>
        </>
      }
    />
  );
}

/**
 * The questions nearest the message box are the ones holding the agent up. The
 * live region stays mounted while empty, so the first question is announced.
 */
export function PendingQuestions({ sessionId }: { sessionId: string }) {
  const pending = useHasPendingQuestion(sessionId);
  return (
    <div
      aria-live="polite"
      className={pending ? 'mx-4 mb-2 flex max-h-[50vh] flex-col gap-2 overflow-y-auto' : undefined}
      data-pending-questions={sessionId}
    >
      {pending && (
        <>
          <SiteOfferQuestion sessionId={sessionId} />
          <SiteAccessQuestion sessionId={sessionId} />
          <AgentGrantQuestion sessionId={sessionId} />
          <ApprovalQuestion sessionId={sessionId} />
        </>
      )}
    </div>
  );
}
