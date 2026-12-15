import { beforeEach, describe, expect, it } from 'vitest';
import type { Message, MessageContent } from '../types/message';
import {
  deriveMessageRowContexts,
  type InferenceModel,
  inferenceModel,
  isModelChange,
} from './messageRowContext';
import { endSearchTrailTurn, recordSearch, startSearchTrailTurn } from '../acp/searchTrail';

const visibleMetadata: Message['metadata'] = { agentVisible: true, userVisible: true };

function message(
  id: string,
  role: Message['role'],
  content: MessageContent[],
  resolvedModel?: string
): Message {
  return {
    id,
    role,
    created: 1,
    content,
    metadata: {
      ...visibleMetadata,
      ...(resolvedModel
        ? {
            inference: {
              provider: 'test',
              requestedModel: resolvedModel,
              resolvedModel,
            },
          }
        : {}),
    },
  };
}

function messageWithRequestedModel(id: string, requestedModel: string): Message {
  const base = message(id, 'assistant', [{ type: 'text', text: id }]);
  return {
    ...base,
    metadata: { ...base.metadata, inference: { provider: 'test', requestedModel } },
  };
}

function toolRequest(id: string): MessageContent {
  return {
    type: 'toolRequest',
    id,
    toolCall: {
      status: 'success',
      value: { name: 'test_tool', arguments: {} },
    },
  };
}

function toolResponse(id: string, value: string): MessageContent {
  return {
    type: 'toolResponse',
    id,
    toolResult: {
      status: 'success',
      value: { content: [{ type: 'text', text: value }], isError: false },
    },
  };
}

function toolConfirmation(id: string): MessageContent {
  return {
    type: 'actionRequired',
    data: {
      actionType: 'toolConfirmation',
      id,
      toolName: 'test_tool',
      arguments: {},
    },
  };
}

describe('deriveMessageRowContexts', () => {
  it('uses the last matching response after the request', () => {
    const messages = [
      message('response-before', 'user', [toolResponse('tool-1', 'before')]),
      message('request', 'assistant', [toolRequest('tool-1')]),
      message('response-after-1', 'user', [toolResponse('tool-1', 'after-1')]),
      message('response-after-2', 'user', [toolResponse('tool-1', 'after-2')]),
    ];

    const contexts = deriveMessageRowContexts(messages, 's1');

    expect(contexts[1].toolStates).toHaveLength(1);
    expect(contexts[1].toolStates[0].response).toEqual(toolResponse('tool-1', 'after-2'));
  });

  it('derives confirmation and pending state for each tool request', () => {
    const messages = [
      message('requests', 'assistant', [toolRequest('tool-1'), toolRequest('tool-2')]),
      message('confirmation-1', 'user', [toolConfirmation('tool-1')]),
      message('confirmation-2', 'user', [toolConfirmation('tool-2')]),
      message('response', 'user', [toolResponse('tool-1', 'complete')]),
    ];

    const contexts = deriveMessageRowContexts(messages, 's1');

    expect(contexts[0].toolStates).toMatchObject([
      {
        requestId: 'tool-1',
        confirmation: { id: 'tool-1', toolName: 'test_tool', arguments: {} },
        isPending: false,
      },
      {
        requestId: 'tool-2',
        confirmation: { id: 'tool-2', toolName: 'test_tool', arguments: {} },
        isPending: true,
      },
    ]);
    expect(contexts[1].toolConfirmationShownInline).toBe(true);
    expect(contexts[2].toolConfirmationShownInline).toBe(true);
  });

  it('preserves tool-call chain and timestamp behavior', () => {
    const messages = [
      message('tool-1', 'assistant', [
        { type: 'text', text: 'Starting tools.' },
        toolRequest('tool-1'),
      ]),
      message('tool-2', 'assistant', [toolRequest('tool-2')]),
      message('done', 'assistant', [{ type: 'text', text: 'Done.' }]),
    ];

    const contexts = deriveMessageRowContexts(messages, 's1');

    expect(contexts[0]).toMatchObject({ isInToolCallChain: true, hideTimestamp: true });
    expect(contexts[1]).toMatchObject({ isInToolCallChain: true, hideTimestamp: false });
    expect(contexts[2]).toMatchObject({ isInToolCallChain: false, hideTimestamp: false });
  });

  it('tracks the previous resolved model for model disclosures', () => {
    const messages = [
      message('model-a', 'assistant', [{ type: 'text', text: 'A' }], 'model-a'),
      message('user', 'user', [{ type: 'text', text: 'Continue' }]),
      message('model-b', 'assistant', [{ type: 'text', text: 'B' }], 'model-b'),
    ];

    const contexts = deriveMessageRowContexts(messages, 's1');

    expect(contexts[0].previousModel).toBeNull();
    expect(contexts[1].previousModel).toBeNull();
    expect(contexts[2].previousModel).toEqual({
      provider: 'test',
      id: 'model-a',
      requestedModel: 'model-a',
      confirmed: true,
    });
  });

  it('falls back to the requested model when the provider does not report a resolved one', () => {
    const messages = [
      messageWithRequestedModel('model-a', 'model-a'),
      message('user', 'user', [{ type: 'text', text: 'Switch model' }]),
      messageWithRequestedModel('model-b', 'model-b'),
    ];

    const contexts = deriveMessageRowContexts(messages, 's1');

    expect(contexts[2].previousModel).toEqual({
      provider: 'test',
      id: 'model-a',
      requestedModel: 'model-a',
      confirmed: false,
    });
    expect(inferenceModel(messages[2])).toEqual({
      provider: 'test',
      id: 'model-b',
      requestedModel: 'model-b',
      confirmed: false,
    });
  });

  it('keeps the last resolved model across a reply without one', () => {
    const resolvedReply = (id: string, resolvedModel: string): Message => {
      const base = messageWithRequestedModel(id, 'model-a');
      return {
        ...base,
        metadata: {
          ...base.metadata,
          inference: { provider: 'test', requestedModel: 'model-a', resolvedModel },
        },
      };
    };
    const messages = [
      resolvedReply('first', 'model-a-1'),
      message('user-1', 'user', [{ type: 'text', text: 'Continue' }]),
      messageWithRequestedModel('second', 'model-a'),
      message('user-2', 'user', [{ type: 'text', text: 'Continue' }]),
      resolvedReply('third', 'model-a-2'),
    ];

    const contexts = deriveMessageRowContexts(messages, 's1');

    const firstModel = {
      provider: 'test',
      id: 'model-a-1',
      requestedModel: 'model-a',
      confirmed: true,
    };
    expect(contexts[2].previousModel).toEqual(firstModel);
    expect(contexts[4].previousModel).toEqual(firstModel);
  });
});

describe('isModelChange', () => {
  const resolved = (requestedModel: string, id: string): InferenceModel => ({
    provider: 'test',
    id,
    requestedModel,
    confirmed: true,
  });
  const requested = (requestedModel: string): InferenceModel => ({
    provider: 'test',
    id: requestedModel,
    requestedModel,
    confirmed: false,
  });

  it('compares resolved models when both replies report one', () => {
    expect(isModelChange(resolved('model-a', 'model-a-1'), resolved('model-a', 'model-a-2'))).toBe(
      true
    );
    expect(isModelChange(resolved('model-a', 'model-a-1'), resolved('model-b', 'model-a-1'))).toBe(
      false
    );
  });

  it('compares requested models when a reply has no resolved model', () => {
    expect(isModelChange(resolved('model-a', 'model-a-1'), requested('model-a'))).toBe(false);
    expect(isModelChange(requested('model-a'), resolved('model-a', 'model-a-1'))).toBe(false);
    expect(isModelChange(resolved('model-a', 'model-a-1'), requested('model-b'))).toBe(true);
    expect(isModelChange(requested('model-a'), requested('model-b'))).toBe(true);
  });
});

describe('deriveMessageRowContexts turn', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("gives one turn's search trail to that turn's answer, not the next turn's", () => {
    startSearchTrailTurn('s1', 'u1');
    recordSearch(
      's1',
      { query: 'best picture 2026' },
      {
        object: 'search',
        searchId: 's-oscars',
        search_tool: 'otari',
        results: [{ rank: 1, title: 'Oscars', url: 'https://oscars.org/2026', snippet: '...' }],
      }
    );
    endSearchTrailTurn('s1');

    const messages = [
      message('u1', 'user', [{ type: 'text', text: 'Who won best picture?' }]),
      message('a1', 'assistant', [toolRequest('t1')]),
      message('r1', 'user', [toolResponse('t1', 'opened')]),
      message('a2', 'assistant', [{ type: 'text', text: 'Oscars.org has it.' }]),
      message('u2', 'user', [{ type: 'text', text: 'And best actor?' }]),
      message('a3', 'assistant', [{ type: 'text', text: 'Not found.' }]),
    ];
    const contexts = deriveMessageRowContexts(messages, 's1');
    expect(contexts[1].turn.searchTrail).toBeUndefined();
    expect(contexts[3].turn.searchTrail?.searches).toHaveLength(1);
    expect(contexts[5].turn.searchTrail).toBeUndefined();
  });

  it("gives the trail only to the turn's last answer row, not to commentary before a tool call", () => {
    startSearchTrailTurn('s1', 'u1');
    recordSearch(
      's1',
      { query: 'q' },
      { object: 'search', searchId: 's-1', search_tool: 'otari', results: [] }
    );
    endSearchTrailTurn('s1');

    const messages = [
      message('u1', 'user', [{ type: 'text', text: 'Who won?' }]),
      message('a1', 'assistant', [{ type: 'text', text: "I'll search for that." }]),
      message('a2', 'assistant', [toolRequest('t1')]),
      message('r1', 'user', [toolResponse('t1', 'done')]),
      message('a3', 'assistant', [{ type: 'text', text: 'Oscars.org has it.' }]),
    ];
    const contexts = deriveMessageRowContexts(messages, 's1');
    expect(contexts.map((c) => Boolean(c.turn.searchTrail))).toEqual([
      false,
      false,
      false,
      false,
      true,
    ]);
  });

  it('omits searchTrail for a session with no recorded searches', () => {
    const contexts = deriveMessageRowContexts(
      [message('u1', 'user', [{ type: 'text', text: 'hi' }])],
      's1'
    );
    expect('searchTrail' in contexts[0].turn).toBe(false);
  });

  it('keeps each session to its own trail', () => {
    startSearchTrailTurn('s1', 'u1');
    recordSearch(
      's1',
      { query: 'q' },
      { object: 'search', searchId: 's-1', search_tool: 'otari', results: [] }
    );
    endSearchTrailTurn('s1');

    const contexts = deriveMessageRowContexts(
      [message('u1', 'user', [{ type: 'text', text: 'q' }])],
      's2'
    );
    expect(contexts[0].turn.searchTrail).toBeUndefined();
  });

  it("gives each row the user's request that started its turn and how much came before", () => {
    const messages = [
      message('u1', 'user', [{ type: 'text', text: 'Open Walden' }]),
      message('a1', 'assistant', [toolRequest('t1')]),
      message('r1', 'user', [toolResponse('t1', 'opened')]),
      message('u2', 'user', [{ type: 'text', text: 'Highlight the railroad sentence' }]),
      message('a2', 'assistant', [toolRequest('t2')]),
    ];
    const contexts = deriveMessageRowContexts(messages, 's1');
    // Only what was said counts as conversation; tool steps don't.
    expect(contexts[1].turn).toEqual({ request: 'Open Walden', earlierMessages: 1 });
    expect(contexts[4].turn).toEqual({
      request: 'Highlight the railroad sentence',
      earlierMessages: 2,
    });
    expect(
      deriveMessageRowContexts([message('a0', 'assistant', [toolRequest('t0')])], 's1')[0].turn
    ).toEqual({ request: null, earlierMessages: 0 });
  });
});
