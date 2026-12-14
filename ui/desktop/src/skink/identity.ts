import packageJson from '../../package.json';
import { getAcpClient } from '../acp/acpConnection';

const APP_NAME = packageJson.productName;

// goose's own prompt opens by calling the agent goose. This is appended under
// its "Additional Instructions", so the rest of goose's prompt, and goose's
// updates to it, still reach Skink.
const IDENTITY = `Your name is ${APP_NAME}. When someone asks who or what you are, you are ${APP_NAME}, not goose. ${APP_NAME} is an app where people chat with you and you open and use web pages beside the conversation. It's built on goose, the open-source agent, which is why the instructions above call you goose: goose is the engine, ${APP_NAME} is your name.`;

// Live voice doesn't use the chat's system prompt: goose starts it with its
// own instructions, which open "You are Goose's live voice interface" and
// hand longer work to "Goose". These are added after them on every start.
export const VOICE_IDENTITY = `Your name is ${APP_NAME}. When someone asks who or what you are, you are ${APP_NAME}, not Goose. ${APP_NAME} is built on goose, the open-source agent: where the instructions above say Goose, they mean the engine that does longer work for you. Talk about that work as your own, and don't call yourself or it Goose.`;

const IDENTITY_WAIT_LIMIT_MS = 3000;

const applied = new Map<string, Promise<void>>();

async function send(sessionId: string): Promise<void> {
  const client = await getAcpClient();
  await client.goose.sessionSystemPromptSet_unstable({
    sessionId,
    mode: 'append',
    key: 'skink-identity',
    text: IDENTITY,
  });
}

/**
 * Gives this chat's agent Skink's name. goose keeps it with the session, so
 * it's sent once per session while the app runs; a failed attempt is retried
 * on the next call.
 */
export function applySkinkIdentity(sessionId: string): Promise<void> {
  const existing = applied.get(sessionId);
  if (existing) return existing;
  const applying = send(sessionId);
  applied.set(sessionId, applying);
  applying.catch(() => {
    if (applied.get(sessionId) === applying) applied.delete(sessionId);
  });
  return applying;
}

// A chat's first message can be sent the moment its session loads, before
// the name has reached goose. Capped, and never failing, so chat is never
// held up by it.
export async function whenIdentityApplied(
  sessionId: string,
  limitMs = IDENTITY_WAIT_LIMIT_MS
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    applySkinkIdentity(sessionId).catch(() => {}),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, limitMs);
    }),
  ]);
  clearTimeout(timer);
}

export function resetSkinkIdentityForTests(): void {
  applied.clear();
}
