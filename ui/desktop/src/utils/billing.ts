// How a provider's use is paid for. goose prices every model it can find at
// API list prices, so a chat on a subscription shows a dollar figure nobody
// was charged; these say what the figure means instead.

const SUBSCRIPTION_PLANS: Record<string, string> = {
  chatgpt_codex: 'ChatGPT',
  'codex-acp': 'ChatGPT',
  'claude-acp': 'Claude',
  'copilot-acp': 'GitHub Copilot',
  github_copilot: 'GitHub Copilot',
  'amp-acp': 'Amp',
  xai_oauth: 'SuperGrok',
};

const LOCAL_PROVIDERS = new Set(['ollama', 'local', 'localhost', 'lmstudio', 'lemonade']);

/** The plan that covers this provider's use, or null when use is metered or local. */
export function subscriptionPlan(provider: string | null | undefined): string | null {
  return provider ? (SUBSCRIPTION_PLANS[provider.toLowerCase()] ?? null) : null;
}

export function runsLocally(provider: string | null | undefined): boolean {
  return !!provider && LOCAL_PROVIDERS.has(provider.toLowerCase());
}
