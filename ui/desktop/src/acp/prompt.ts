import { methods, type ContentBlock, type PromptResponse } from '@agentclientprotocol/sdk/unstable';
import type {
  SteerSessionRequest_unstable,
  SteerSessionResponse_unstable,
} from '@aaif/goose-acp-client';
import type { Message } from '../types/message';
import { getAcpClient } from './acpConnection';
import { takePendingMcpAppModelContext } from './mcpAppModelContext';
import { takeTurnRecallBlocks } from '../skink/memory/turnMemory';
import { webPaneModelContext } from './webPane';
import { siteToolsModelContext } from './siteToolsIndex';
import { forgetStandingContext, onlyChangedStandingContext } from './standingContext';

function promptWithAppContext(sessionId: string, message: Message): ContentBlock[] {
  return [
    ...onlyChangedStandingContext(sessionId, webPaneModelContext(sessionId)),
    ...takePendingMcpAppModelContext(sessionId),
    ...messageToAcpPromptContent(message),
  ];
}

export async function acpPromptSession(
  sessionId: string,
  message: Message
): Promise<PromptResponse> {
  // Started before any await, so this prompt claims its typed turn before a
  // dropped duplicate submit of the same text can discard it.
  const recalling = takeTurnRecallBlocks(sessionId, message);
  const listingTools = siteToolsModelContext(sessionId).catch(() => []);
  const client = await getAcpClient();
  const recallBlocks = await recalling;
  const toolBlocks = onlyChangedStandingContext(sessionId, await listingTools);
  try {
    return await client.connection.agent.request(methods.agent.session.prompt, {
      sessionId,
      prompt: [...recallBlocks, ...toolBlocks, ...promptWithAppContext(sessionId, message)],
    });
  } catch (error) {
    forgetStandingContext(sessionId);
    throw error;
  }
}

/**
 * Sends a prompt with exactly the given blocks, with no message-derived
 * content added. Used for a hidden turn (SKK-57, see chatSessionController's
 * submitHiddenTurn): unlike acpPromptSession, this never recalls or adds app
 * context, because the caller builds the whole prompt itself.
 */
export async function acpPromptHiddenTurn(
  sessionId: string,
  blocks: ContentBlock[]
): Promise<PromptResponse> {
  const client = await getAcpClient();
  return client.connection.agent.request(methods.agent.session.prompt, {
    sessionId,
    prompt: blocks,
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
  try {
    return await client.goose.sessionSteer_unstable({
      sessionId,
      expectedRunId,
      prompt: promptWithAppContext(
        sessionId,
        message
      ) as unknown as SteerSessionRequest_unstable['prompt'],
    });
  } catch (error) {
    forgetStandingContext(sessionId);
    throw error;
  }
}

/**
 * Steers blocks the app built into the running turn, as given. Blocks for
 * the assistant only never show in the chat: goose leaves a message with
 * nothing user-visible out of what it sends the client, live and on reload.
 */
export async function acpSteerAppContext(
  sessionId: string,
  blocks: ContentBlock[],
  expectedRunId: string
): Promise<void> {
  const client = await getAcpClient();
  await client.goose.sessionSteer_unstable({
    sessionId,
    expectedRunId,
    prompt: blocks as unknown as SteerSessionRequest_unstable['prompt'],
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
