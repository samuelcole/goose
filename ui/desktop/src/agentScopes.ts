// What a site may ask to use your agent for: the sub-scopes of Skink's "use
// your agent" grant, named as in Harbor's Web Agent API so a site written for
// Harbor asks the same way here. Browser scopes are left out on purpose: a site
// never gets reach outside its own document (tabs, the active tab, navigation).
export const AGENT_SCOPES = [
  'model:prompt',
  'model:tools',
  'mcp:tools.list',
  'mcp:tools.call',
] as const;

export type AgentScope = (typeof AGENT_SCOPES)[number];

// Harbor gates agent.mcp.register() on this scope. In Skink, a site offering
// its server to your agent is what the site-access grant (pageGrants.ts)
// already covers, so this scope is answered from that grant and asked for with
// its prompt: one permission, one meaning.
export const SITE_ACCESS_SCOPE = 'mcp:servers.register';

// Every scope a page may ask for, in the order capabilities() lists them.
export const OFFERED_SCOPES = [...AGENT_SCOPES, SITE_ACCESS_SCOPE] as const;

export type PermissionGrant = 'granted-once' | 'granted-always' | 'denied' | 'not-granted';

export interface PermissionGrantResult {
  granted: boolean;
  scopes: Record<string, PermissionGrant>;
  allowedTools: string[];
}

export interface PermissionList {
  origin: string;
  scopes: Record<string, PermissionGrant>;
  allowedTools: string[];
}

export function isAgentScope(scope: string): scope is AgentScope {
  return (AGENT_SCOPES as readonly string[]).includes(scope);
}

export const AGENT_API_VERSION = '1.0.0';
