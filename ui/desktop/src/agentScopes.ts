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
