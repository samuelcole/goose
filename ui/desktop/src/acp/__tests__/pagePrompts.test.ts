import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAcpClient } from '../acpConnection';

vi.mock('../acpConnection', () => ({
  getAcpClient: vi.fn(),
}));

const SITE = 'https://tale.fyi';

const defaultsRead = vi.fn();
const complete = vi.fn();
const providersList = vi.fn();

async function fresh() {
  vi.resetModules();
  const grants = await import('../agentGrants');
  const prompts = await import('../pagePrompts');
  const receipts = await import('../siteReceipts');
  grants.resetAgentGrantsForTests();
  prompts.resetPagePromptsForTests();
  receipts.resetSiteReceiptsForTests();
  return { grants, prompts, receipts };
}

type Modules = Awaited<ReturnType<typeof fresh>>;

async function granted(m: Modules, chat = 's1', origin = SITE) {
  const asked = m.grants.requestAgentPermissions(chat, 'd1', origin, ['model:prompt'], '');
  m.grants.getAgentPrompt()!.answer('session');
  await asked;
}

async function create(m: Modules, initialPrompts: unknown[] = [], chat = 's1', doc = 'd1') {
  const reply = await m.prompts.answerPromptRequest(chat, doc, SITE, {
    kind: 'lm.create',
    initialPrompts,
  } as never);
  if (!('ok' in reply)) throw new Error(JSON.stringify(reply));
  return (reply.ok as { sessionId: string }).sessionId;
}

function prompt(m: Modules, sessionId: string, content: string, chat = 's1', doc = 'd1') {
  return m.prompts.answerPromptRequest(chat, doc, SITE, {
    kind: 'lm.prompt',
    sessionId,
    messages: [{ role: 'user', content }],
  } as never);
}

describe('pagePrompts', () => {
  beforeEach(() => {
    localStorage.clear();
    defaultsRead.mockReset().mockResolvedValue({ providerId: 'otari', modelId: 'm' });
    complete.mockReset().mockResolvedValue({ text: 'A fox.' });
    providersList.mockReset().mockResolvedValue({ entries: [{ providerId: 'otari', acp: false }] });
    vi.mocked(getAcpClient).mockResolvedValue({
      goose: {
        defaultsRead_unstable: defaultsRead,
        providersComplete_unstable: complete,
        providersList_unstable: providersList,
      },
    } as unknown as Awaited<ReturnType<typeof getAcpClient>>);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('is available only when the user has a model set up', async () => {
    const m = await fresh();
    const ask = () => m.prompts.answerPromptRequest('s1', 'd1', SITE, { kind: 'lm.availability' });
    await expect(ask()).resolves.toEqual({ ok: 'available' });
    defaultsRead.mockResolvedValue({ providerId: 'otari' });
    await expect(ask()).resolves.toEqual({ ok: 'unavailable' });
    defaultsRead.mockRejectedValue(new Error('down'));
    await expect(ask()).resolves.toEqual({ ok: 'unavailable' });
  });

  it('is unavailable when the default provider is an agent, which goose won\'t prompt', async () => {
    const m = await fresh();
    const ask = () => m.prompts.answerPromptRequest('s1', 'd1', SITE, { kind: 'lm.availability' });
    defaultsRead.mockResolvedValue({ providerId: 'claude-acp', modelId: 'default' });
    providersList.mockResolvedValue({ entries: [{ providerId: 'claude-acp', acp: true }] });
    await expect(ask()).resolves.toEqual({ ok: 'unavailable' });
    expect(providersList).toHaveBeenCalledWith({ providerIds: ['claude-acp'] });
    providersList.mockResolvedValue({ entries: [] });
    await expect(ask()).resolves.toEqual({ ok: 'available' });
    providersList.mockRejectedValue(new Error('down'));
    await expect(ask()).resolves.toEqual({ ok: 'unavailable' });
  });

  it('refuses create without asking the user when the default provider is an agent', async () => {
    const m = await fresh();
    defaultsRead.mockResolvedValue({ providerId: 'claude-acp', modelId: 'default' });
    providersList.mockResolvedValue({ entries: [{ providerId: 'claude-acp', acp: true }] });
    await expect(
      m.prompts.answerPromptRequest('s1', 'd1', SITE, { kind: 'lm.create', initialPrompts: [] })
    ).resolves.toMatchObject({ error: { code: 'ERR_NOT_SUPPORTED' } });
    expect(m.grants.getAgentPrompt()).toBeNull();
  });

  it('asks for model:prompt on create, and makes no session without it', async () => {
    const m = await fresh();
    const reply = m.prompts.answerPromptRequest('s1', 'd1', SITE, {
      kind: 'lm.create',
      initialPrompts: [],
    });
    await vi.waitFor(() => expect(m.grants.getAgentPrompt()).not.toBeNull());
    expect(m.grants.getAgentPrompt()).toMatchObject({ origin: SITE, scopes: ['model:prompt'] });
    m.grants.getAgentPrompt()!.answer('not-now');
    await expect(reply).resolves.toMatchObject({ error: { code: 'ERR_PERMISSION_DENIED' } });
  });

  it('creates a session once the user says yes', async () => {
    const m = await fresh();
    const reply = m.prompts.answerPromptRequest('s1', 'd1', SITE, {
      kind: 'lm.create',
      initialPrompts: [],
    });
    await vi.waitFor(() => expect(m.grants.getAgentPrompt()).not.toBeNull());
    m.grants.getAgentPrompt()!.answer('session');
    await expect(reply).resolves.toMatchObject({
      ok: { sessionId: expect.any(String), contextWindow: 32768 },
    });
  });

  it('refuses to create a session with no model set up', async () => {
    const m = await fresh();
    await granted(m);
    defaultsRead.mockResolvedValue({});
    await expect(
      m.prompts.answerPromptRequest('s1', 'd1', SITE, { kind: 'lm.create', initialPrompts: [] })
    ).resolves.toMatchObject({ error: { code: 'ERR_NOT_SUPPORTED' } });
  });

  it('sends the provider only what the page sent: its system prompt and its own turns', async () => {
    const m = await fresh();
    await granted(m);
    const id = await create(m, [
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello.' },
    ]);
    await expect(prompt(m, id, 'Name an animal')).resolves.toEqual({ ok: { text: 'A fox.' } });
    expect(complete).toHaveBeenLastCalledWith({
      system: 'Be brief.',
      messages: [
        { role: 'user', text: 'Hi' },
        { role: 'assistant', text: 'Hello.' },
        { role: 'user', text: 'Name an animal' },
      ],
    });
    await prompt(m, id, 'Another');
    expect(complete).toHaveBeenLastCalledWith({
      system: 'Be brief.',
      messages: [
        { role: 'user', text: 'Hi' },
        { role: 'assistant', text: 'Hello.' },
        { role: 'user', text: 'Name an animal' },
        { role: 'assistant', text: 'A fox.' },
        { role: 'user', text: 'Another' },
      ],
    });
  });

  it('records what the site sent and received as a receipt', async () => {
    const m = await fresh();
    await granted(m);
    const id = await create(m);
    await prompt(m, id, 'Name an animal');
    expect(m.receipts.receiptsForOrigin(SITE)).toEqual([
      expect.objectContaining({
        origin: SITE,
        sessionId: 's1',
        kind: 'prompt',
        tool: 'LanguageModel',
        received: { prompt: 'Name an animal', answer: 'A fox.' },
      }),
    ]);
  });

  it('checks model:prompt on every prompt, not only at create', async () => {
    const m = await fresh();
    await granted(m);
    const id = await create(m);
    m.grants.forgetAgentSite(SITE);
    await expect(prompt(m, id, 'x')).resolves.toMatchObject({
      error: { code: 'ERR_PERMISSION_DENIED' },
    });
    expect(complete).not.toHaveBeenCalled();
  });

  it('keeps a session to the document and chat that made it', async () => {
    const m = await fresh();
    await granted(m);
    await granted(m, 's2');
    const id = await create(m);
    await expect(prompt(m, id, 'x', 's1', 'd2')).resolves.toMatchObject({
      error: { code: 'ERR_SESSION_NOT_FOUND' },
    });
    await expect(prompt(m, id, 'x', 's2', 'd1')).resolves.toMatchObject({
      error: { code: 'ERR_SESSION_NOT_FOUND' },
    });
    await expect(
      m.prompts.answerPromptRequest('s1', 'd1', 'https://other.example', {
        kind: 'lm.prompt',
        sessionId: id,
        messages: [{ role: 'user', content: 'x' }],
      })
    ).resolves.toMatchObject({ error: { code: 'ERR_SESSION_NOT_FOUND' } });
    expect(complete).not.toHaveBeenCalled();
  });

  it('holds a site to two open sessions, across chats', async () => {
    const m = await fresh();
    await granted(m);
    await granted(m, 's2');
    const first = await create(m);
    await create(m, [], 's2', 'd9');
    await expect(
      m.prompts.answerPromptRequest('s1', 'd1', SITE, { kind: 'lm.create', initialPrompts: [] })
    ).resolves.toMatchObject({ error: { code: 'ERR_TOO_MANY_REQUESTS' } });
    await expect(
      m.prompts.answerPromptRequest('s1', 'd1', SITE, { kind: 'lm.clone', sessionId: first })
    ).resolves.toMatchObject({ error: { code: 'ERR_TOO_MANY_REQUESTS' } });
    await m.prompts.answerPromptRequest('s1', 'd1', SITE, { kind: 'lm.destroy', sessionId: first });
    await expect(create(m)).resolves.toEqual(expect.any(String));
  });

  it('ends a document’s sessions when the document ends', async () => {
    const m = await fresh();
    await granted(m);
    const id = await create(m);
    await create(m);
    m.prompts.endPromptSessions('s1', 'd1');
    await expect(prompt(m, id, 'x')).resolves.toMatchObject({
      error: { code: 'ERR_SESSION_NOT_FOUND' },
    });
    await expect(create(m, [], 's1', 'd2')).resolves.toEqual(expect.any(String));
  });

  it('caps a site’s prompts per minute', async () => {
    vi.useFakeTimers();
    const m = await fresh();
    await granted(m);
    const id = await create(m);
    for (let i = 0; i < 20; i++) {
      await expect(prompt(m, id, `p${i}`)).resolves.toHaveProperty('ok');
    }
    await expect(prompt(m, id, 'one more')).resolves.toMatchObject({
      error: { code: 'ERR_TOO_MANY_REQUESTS' },
    });
    expect(complete).toHaveBeenCalledTimes(20);
    vi.advanceTimersByTime(60_000);
    await expect(prompt(m, id, 'later')).resolves.toHaveProperty('ok');
  });

  it('refuses a prompt that would overflow the session’s context', async () => {
    const m = await fresh();
    await granted(m);
    const id = await create(m, [{ role: 'user', content: 'x'.repeat(100_000) }]);
    await expect(prompt(m, id, 'y'.repeat(31_900))).resolves.toMatchObject({
      error: { code: 'ERR_QUOTA_EXCEEDED' },
    });
    expect(complete).not.toHaveBeenCalled();
  });

  it('tells the page the model failed without passing on the provider’s error', async () => {
    const m = await fresh();
    await granted(m);
    const id = await create(m);
    complete.mockRejectedValue(new Error('401 from https://otari.internal.example/api/v1'));
    const reply = await prompt(m, id, 'x');
    expect(reply).toMatchObject({ error: { code: 'ERR_MODEL_FAILED' } });
    expect(JSON.stringify(reply)).not.toContain('otari');
    expect(m.receipts.receiptsForOrigin(SITE)).toEqual([]);
  });

  it('runs one call at a time per session, so a call made meanwhile is kept', async () => {
    const m = await fresh();
    await granted(m);
    const id = await create(m);
    let answer!: (value: { text: string }) => void;
    complete.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const first = prompt(m, id, 'first');
    const appended = m.prompts.answerPromptRequest('s1', 'd1', SITE, {
      kind: 'lm.append',
      sessionId: id,
      messages: [{ role: 'user', content: 'injected' }],
    });
    await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(1));
    answer({ text: 'one' });
    await first;
    await appended;
    await prompt(m, id, 'second');
    expect(complete).toHaveBeenLastCalledWith({
      messages: [
        { role: 'user', text: 'first' },
        { role: 'assistant', text: 'one' },
        { role: 'user', text: 'injected' },
        { role: 'user', text: 'second' },
      ],
    });
  });

  it('stops append and clone too once the site loses model:prompt', async () => {
    const m = await fresh();
    await granted(m);
    const id = await create(m);
    m.grants.forgetAgentSite(SITE);
    await expect(
      m.prompts.answerPromptRequest('s1', 'd1', SITE, {
        kind: 'lm.append',
        sessionId: id,
        messages: [{ role: 'user', content: 'x' }],
      })
    ).resolves.toMatchObject({ error: { code: 'ERR_PERMISSION_DENIED' } });
    await expect(
      m.prompts.answerPromptRequest('s1', 'd1', SITE, { kind: 'lm.clone', sessionId: id })
    ).resolves.toMatchObject({ error: { code: 'ERR_PERMISSION_DENIED' } });
  });

  it('appends to and clones a session without calling the model', async () => {
    const m = await fresh();
    await granted(m);
    const id = await create(m);
    await expect(
      m.prompts.answerPromptRequest('s1', 'd1', SITE, {
        kind: 'lm.append',
        sessionId: id,
        messages: [{ role: 'user', content: 'Remember: blue.' }],
      })
    ).resolves.toEqual({ ok: null });
    const cloned = await m.prompts.answerPromptRequest('s1', 'd1', SITE, {
      kind: 'lm.clone',
      sessionId: id,
    });
    const copy = (cloned as { ok: { sessionId: string } }).ok.sessionId;
    expect(complete).not.toHaveBeenCalled();
    await prompt(m, copy, 'Which colour?');
    expect(complete).toHaveBeenLastCalledWith({
      messages: [
        { role: 'user', text: 'Remember: blue.' },
        { role: 'user', text: 'Which colour?' },
      ],
    });
  });
});
