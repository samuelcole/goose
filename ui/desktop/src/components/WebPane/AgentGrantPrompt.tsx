import { useSyncExternalStore } from 'react';
import type { AgentScope } from '../../agentScopes';
import { getAgentPrompt, subscribeToAgentGrants } from '../../acp/agentGrants';
import { defineMessages, useIntl } from '../../i18n';
import { Button } from '../ui/button';

const i18n = defineMessages({
  title: { id: 'agentGrant.title', defaultMessage: 'Let {origin} use your agent?' },
  asks: { id: 'agentGrant.asks', defaultMessage: 'It’s asking to:' },
  reason: { id: 'agentGrant.reason', defaultMessage: 'The site says: “{reason}”' },
  scopeModelPrompt: {
    id: 'agentGrant.scope.modelPrompt',
    defaultMessage: 'Send prompts to your model',
  },
  scopeModelTools: {
    id: 'agentGrant.scope.modelTools',
    defaultMessage: 'Have your model use tools',
  },
  scopeToolsList: { id: 'agentGrant.scope.toolsList', defaultMessage: 'See which tools you have' },
  scopeToolsCall: { id: 'agentGrant.scope.toolsCall', defaultMessage: 'Use your tools' },
  never: { id: 'agentGrant.never', defaultMessage: 'Never' },
  notNow: { id: 'agentGrant.notNow', defaultMessage: 'Not now' },
  always: { id: 'agentGrant.always', defaultMessage: 'Always' },
  session: { id: 'agentGrant.session', defaultMessage: 'This session' },
});

const SCOPE_LABELS = {
  'model:prompt': i18n.scopeModelPrompt,
  'model:tools': i18n.scopeModelTools,
  'mcp:tools.list': i18n.scopeToolsList,
  'mcp:tools.call': i18n.scopeToolsCall,
} satisfies Record<AgentScope, (typeof i18n)[keyof typeof i18n]>;

/** A site in this chat's web pane asking to use your agent (window.agent.requestPermissions). */
export function AgentGrantPrompt({ sessionId }: { sessionId: string }) {
  const intl = useIntl();
  const prompt = useSyncExternalStore(subscribeToAgentGrants, () => getAgentPrompt(sessionId));
  if (!prompt) return null;
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40">
      <div
        role="alertdialog"
        aria-modal="true"
        data-testid="agent-grant-prompt"
        aria-label={intl.formatMessage(i18n.title, { origin: prompt.origin })}
        className="w-full max-w-sm rounded-lg bg-background-primary p-4 shadow-lg"
      >
        <p className="break-words text-sm font-medium text-text-primary">
          {intl.formatMessage(i18n.title, { origin: prompt.origin })}
        </p>
        <p className="mt-3 text-xs text-text-secondary">{intl.formatMessage(i18n.asks)}</p>
        <ul className="mt-1 list-disc pl-5 text-sm text-text-primary">
          {prompt.scopes.map((scope) => (
            <li key={scope}>{intl.formatMessage(SCOPE_LABELS[scope])}</li>
          ))}
        </ul>
        {prompt.reason && (
          <p className="mt-3 break-words text-xs italic text-text-secondary">
            {intl.formatMessage(i18n.reason, { reason: prompt.reason })}
          </p>
        )}
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={() => prompt.answer('never')}>
            {intl.formatMessage(i18n.never)}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => prompt.answer('not-now')}>
            {intl.formatMessage(i18n.notNow)}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => prompt.answer('always')}>
            {intl.formatMessage(i18n.always)}
          </Button>
          <Button size="sm" onClick={() => prompt.answer('session')}>
            {intl.formatMessage(i18n.session)}
          </Button>
        </div>
      </div>
    </div>
  );
}
