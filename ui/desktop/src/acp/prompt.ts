import { methods, type ContentBlock, type PromptResponse } from '@agentclientprotocol/sdk/unstable';
import type {
  SteerSessionRequest_unstable,
  SteerSessionResponse_unstable,
} from '@aaif/goose-acp-client';
import type { Message } from '../types/message';
import { getAcpClient } from './acpConnection';
import { takePendingMcpAppModelContext } from './mcpAppModelContext';
import { takeTurnRecallBlocks } from '../skink/memory/turnMemory';

function promptWithAppContext(sessionId: string, message: Message): ContentBlock[] {
  return [...takePendingMcpAppModelContext(sessionId), ...messageToAcpPromptContent(message)];
}

export async function acpPromptSession(
  sessionId: string,
  message: Message
): Promise<PromptResponse> {
  // Started before any await, so this prompt claims its typed turn before a
  // dropped duplicate submit of the same text can discard it.
  const recalling = takeTurnRecallBlocks(sessionId, message);
  const client = await getAcpClient();
  const recallBlocks = await recalling;
  return client.connection.agent.request(methods.agent.session.prompt, {
    sessionId,
    prompt: [...recallBlocks, ...promptWithAppContext(sessionId, message)],
  });
}

export async function acpCancelPrompt(sessionId: string): Promise<void> {
  const client = await getAcpClient();
  await client.connection.agent.notify(methods.agent.session.cancel, { sessionId });
}

export async function acpSteerSession(
  sessionId: string,
  message: Message,
  expectedRunId: string
): Promise<SteerSessionResponse_unstable> {
  const client = await getAcpClient();
  return client.goose.sessionSteer_unstable({
    sessionId,
    expectedRunId,
    prompt: promptWithAppContext(
      sessionId,
      message
    ) as unknown as SteerSessionRequest_unstable['prompt'],
  });
}

export function messageToAcpPromptContent(message: Message): ContentBlock[] {
  const prompt: ContentBlock[] = [];

  for (const content of message.content) {
    switch (content.type) {
      case 'text':
        if (content.text.trim()) {
          prompt.push({
            type: 'text',
            text: content.text,
          });
        }
        break;
      case 'image':
        prompt.push({
          type: 'image',
          data: content.data,
          mimeType: content.mimeType,
          ...(content._meta ? { _meta: content._meta } : {}),
          ...(content.annotations ? { annotations: content.annotations } : {}),
        });
        break;
    }
  }

  return prompt;
}
