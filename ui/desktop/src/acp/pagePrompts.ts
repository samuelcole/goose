// A page's LanguageModel (the Prompt API), answered by the model the user set
// up. goose runs one completion with only what the page sent, through
// _goose/unstable/providers/complete: no goose session, tools, memory or chat
// history, and the provider's key never leaves goose. A session's history is
// kept here rather than in the page, so what goes to the model is exactly the
// page's own turns and the model's answers to them.
import { getAcpClient } from './acpConnection';
import { hasAgentScope, requestAgentPermissions } from './agentGrants';
import { recordReceipt } from './siteReceipts';
import type { AgentReply, AgentRequest, PromptMessage } from '../webPaneMain';

export type PromptRequest = Extract<AgentRequest, { kind: `lm.${string}` }>;

// Harbor's cap on live sessions per site.
export const MAX_PROMPT_SESSIONS_PER_SITE = 2;
// A page can prompt in a loop, and every prompt costs the user, so a site gets
// this many a minute, across all its sessions and chats.
export const MAX_PROMPTS_PER_MINUTE = 20;
// Tokens, estimated at four characters each, as Harbor does.
export const CONTEXT_WINDOW = 32_768;
const CHARS_PER_TOKEN = 4;
const MINUTE_MS = 60_000;

interface PromptSession {
  chatSessionId: string;
  documentId: string;
  origin: string;
  system: string | undefined;
  history: PromptMessage[];
  // A session's calls run one at a time, in the order the page made them, as
  // the Prompt API queues them, so a prompt's answer never lands on top of a
  // history something else changed while the model was answering.
  queue: Promise<unknown>;
}

const sessions = new Map<string, PromptSession>();
const recentPrompts = new Map<string, number[]>();

function fail(code: string, message: string): AgentReply {
  return { error: { code, message } };
}

async function modelIsSetUp(): Promise<boolean> {
  try {
    const client = await getAcpClient();
    const { providerId, modelId } = await client.goose.defaultsRead_unstable({});
    if (!providerId || !modelId) return false;
    // goose won't answer a page's prompt with an ACP agent provider, which
    // has tools of its own, so a page isn't offered one it can't use.
    const { entries } = await client.goose.providersList_unstable({ providerIds: [providerId] });
    return !entries.some((entry) => entry.providerId === providerId && entry.acp);
  } catch {
    return false;
  }
}

function sessionsFor(origin: string): number {
  let count = 0;
  for (const session of sessions.values()) if (session.origin === origin) count++;
  return count;
}

function open(session: PromptSession): AgentReply {
  if (sessionsFor(session.origin) >= MAX_PROMPT_SESSIONS_PER_SITE) {
    return fail(
      'ERR_TOO_MANY_REQUESTS',
      `A site can have ${MAX_PROMPT_SESSIONS_PER_SITE} LanguageModel sessions open at once.`
    );
  }
  const sessionId = window.crypto.randomUUID();
  sessions.set(sessionId, session);
  return { ok: { sessionId, contextWindow: CONTEXT_WINDOW } };
}

function usage(session: PromptSession, extra: PromptMessage[] = []): number {
  let chars = session.system?.length ?? 0;
  for (const m of [...session.history, ...extra]) chars += m.content.length;
  return Math.ceil(chars / CHARS_PER_TOKEN);
}

function underRateLimit(origin: string): boolean {
  const now = Date.now();
  const recent = (recentPrompts.get(origin) ?? []).filter((at) => now - at < MINUTE_MS);
  if (recent.length >= MAX_PROMPTS_PER_MINUTE) {
    recentPrompts.set(origin, recent);
    return false;
  }
  recent.push(now);
  recentPrompts.set(origin, recent);
  return true;
}

async function create(
  chatSessionId: string,
  documentId: string,
  origin: string,
  initialPrompts: PromptMessage[]
): Promise<AgentReply> {
  if (!(await modelIsSetUp())) {
    return fail('ERR_NOT_SUPPORTED', 'No model is set up to answer prompts.');
  }
  if (!hasAgentScope(chatSessionId, origin, 'model:prompt')) {
    const result = await requestAgentPermissions(
      chatSessionId,
      documentId,
      origin,
      ['model:prompt'],
      ''
    );
    if (!result.granted) return fail('ERR_PERMISSION_DENIED', 'Permission model:prompt required');
  }
  const [first, ...rest] = initialPrompts;
  const system = first?.role === 'system' ? first.content : undefined;
  const session: PromptSession = {
    chatSessionId,
    documentId,
    origin,
    system,
    history: system === undefined ? initialPrompts : rest,
    queue: Promise.resolve(),
  };
  if (usage(session) > CONTEXT_WINDOW) {
    return fail('ERR_QUOTA_EXCEEDED', 'The initial prompts are larger than the context window.');
  }
  return open(session);
}

async function prompt(
  sessionId: string,
  session: PromptSession,
  messages: PromptMessage[]
): Promise<AgentReply> {
  if (usage(session, messages) > CONTEXT_WINDOW) {
    return fail('ERR_QUOTA_EXCEEDED', 'This prompt would overflow the context window.');
  }
  if (!underRateLimit(session.origin)) {
    return fail(
      'ERR_TOO_MANY_REQUESTS',
      `A site can send ${MAX_PROMPTS_PER_MINUTE} prompts a minute.`
    );
  }
  const turn = [...session.history, ...messages];
  let text: string;
  try {
    const client = await getAcpClient();
    ({ text } = await client.goose.providersComplete_unstable({
      ...(session.system !== undefined && { system: session.system }),
      messages: turn.map((m) => ({ role: m.role as 'user' | 'assistant', text: m.content })),
    }));
  } catch {
    // The provider's own error can name its server or the user's account.
    return fail('ERR_MODEL_FAILED', 'The model could not answer.');
  }
  // Destroyed, or its document ended, while the model was answering.
  if (sessions.get(sessionId) !== session) {
    return fail('ERR_SESSION_NOT_FOUND', 'This LanguageModel session has ended.');
  }
  session.history = [...turn, { role: 'assistant', content: text }];
  recordReceipt({
    id: window.crypto.randomUUID(),
    origin: session.origin,
    sessionId: session.chatSessionId,
    kind: 'prompt',
    tool: 'LanguageModel',
    exposedName: 'LanguageModel',
    received: { prompt: messages.map((m) => m.content).join('\n'), answer: text },
  });
  return { ok: { text } };
}

/**
 * Answers a page's LanguageModel call. main has already checked its shape and
 * named the site; a session is found only by the chat, document and site that
 * made it.
 */
export async function answerPromptRequest(
  chatSessionId: string,
  documentId: string,
  origin: string,
  request: PromptRequest
): Promise<AgentReply> {
  if (request.kind === 'lm.availability') {
    return { ok: (await modelIsSetUp()) ? 'available' : 'unavailable' };
  }
  if (request.kind === 'lm.create') {
    return create(chatSessionId, documentId, origin, request.initialPrompts);
  }
  const session = sessions.get(request.sessionId);
  if (
    !session ||
    session.chatSessionId !== chatSessionId ||
    session.documentId !== documentId ||
    session.origin !== origin
  ) {
    return fail('ERR_SESSION_NOT_FOUND', 'No such LanguageModel session.');
  }
  if (request.kind === 'lm.destroy') {
    sessions.delete(request.sessionId);
    return { ok: null };
  }
  const { sessionId } = request;
  const run = session.queue.then((): AgentReply | Promise<AgentReply> => {
    if (sessions.get(sessionId) !== session) {
      return fail('ERR_SESSION_NOT_FOUND', 'This LanguageModel session has ended.');
    }
    // Checked on every call, so removing a site in Settings stops its sessions.
    if (!hasAgentScope(session.chatSessionId, session.origin, 'model:prompt')) {
      return fail('ERR_PERMISSION_DENIED', 'Permission model:prompt required');
    }
    if (request.kind === 'lm.prompt') return prompt(sessionId, session, request.messages);
    if (request.kind === 'lm.append') {
      if (usage(session, request.messages) > CONTEXT_WINDOW) {
        return fail('ERR_QUOTA_EXCEEDED', 'This would overflow the context window.');
      }
      session.history = [...session.history, ...request.messages];
      return { ok: null };
    }
    return open({ ...session, history: [...session.history], queue: Promise.resolve() });
  });
  session.queue = run.catch(() => undefined);
  return run;
}

/** A document ended, or its chat's pane closed: its sessions end with it. */
export function endPromptSessions(chatSessionId: string, documentId?: string): void {
  for (const [id, session] of sessions) {
    if (
      session.chatSessionId === chatSessionId &&
      (documentId === undefined || session.documentId === documentId)
    ) {
      sessions.delete(id);
    }
  }
}

export function resetPagePromptsForTests(): void {
  sessions.clear();
  recentPrompts.clear();
}
