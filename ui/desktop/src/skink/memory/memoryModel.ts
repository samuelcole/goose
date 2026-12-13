// The memory server's model: goose's one-shot completion, with the model the
// user set up. goose runs it with only what the memory server sent, through
// _goose/unstable/providers/complete: no session, tools or chat, and the
// provider's key never leaves goose (see acp/pagePrompts.ts).
import { getAcpClient } from '../../acp/acpConnection';
import type { MemoryModelRequest } from './types';

async function modelIsSetUp(): Promise<boolean> {
  const client = await getAcpClient();
  const { providerId, modelId } = await client.goose.defaultsRead_unstable({});
  if (!providerId || !modelId) return false;
  // An ACP agent provider has tools of its own; goose won't run it one-shot.
  const { entries } = await client.goose.providersList_unstable({ providerIds: [providerId] });
  return !entries.some((entry) => entry.providerId === providerId && entry.acp);
}

export async function answerMemoryModel(request: MemoryModelRequest): Promise<string> {
  if (!(await modelIsSetUp())) throw new Error('No model is set up.');
  try {
    const client = await getAcpClient();
    const { text } = await client.goose.providersComplete_unstable({
      ...(request.system !== undefined && { system: request.system }),
      messages: request.messages,
    });
    return text;
  } catch {
    // The provider's own error can name its server or the user's account.
    throw new Error('The model could not answer.');
  }
}

let wired = false;

/** Answers the memory server's model calls main sends this window. Idempotent. */
export function wireMemoryModel(): void {
  if (wired) return;
  wired = true;
  window.electron.memory.onModelRequest(answerMemoryModel);
}
