import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getAcpClient } from '../../acp/acpConnection';
import { answerMemoryModel } from './memoryModel';

vi.mock('../../acp/acpConnection', () => ({
  getAcpClient: vi.fn(),
}));

const defaultsRead = vi.fn();
const providersList = vi.fn();
const complete = vi.fn();

beforeEach(() => {
  defaultsRead.mockReset().mockResolvedValue({ providerId: 'chatgpt_codex', modelId: 'gpt' });
  providersList
    .mockReset()
    .mockResolvedValue({ entries: [{ providerId: 'chatgpt_codex', acp: false }] });
  complete.mockReset().mockResolvedValue({ text: '{"relationship": "duplicate"}' });
  vi.mocked(getAcpClient).mockResolvedValue({
    goose: {
      defaultsRead_unstable: defaultsRead,
      providersComplete_unstable: complete,
      providersList_unstable: providersList,
    },
  } as never);
});

describe('the memory server thinking with goose\'s model', () => {
  it('asks goose for one completion with only what the memory server sent', async () => {
    const text = await answerMemoryModel({
      system: 'Judge these memories.',
      messages: [{ role: 'user', text: 'NEW: I like green' }],
    });
    expect(text).toBe('{"relationship": "duplicate"}');
    expect(complete).toHaveBeenCalledWith({
      system: 'Judge these memories.',
      messages: [{ role: 'user', text: 'NEW: I like green' }],
    });
  });

  it('refuses when no model is set up', async () => {
    defaultsRead.mockResolvedValue({ providerId: null, modelId: null });
    await expect(
      answerMemoryModel({ messages: [{ role: 'user', text: 'x' }] })
    ).rejects.toThrow('No model is set up');
    expect(complete).not.toHaveBeenCalled();
  });

  it('refuses an ACP agent provider, which has tools of its own', async () => {
    defaultsRead.mockResolvedValue({ providerId: 'claude-acp', modelId: 'default' });
    providersList.mockResolvedValue({ entries: [{ providerId: 'claude-acp', acp: true }] });
    await expect(
      answerMemoryModel({ messages: [{ role: 'user', text: 'x' }] })
    ).rejects.toThrow('No model is set up');
    expect(complete).not.toHaveBeenCalled();
  });

  it('hides the provider\'s own error, which can name the user\'s account', async () => {
    complete.mockRejectedValue(new Error('401 for account sam@example.com'));
    await expect(
      answerMemoryModel({ messages: [{ role: 'user', text: 'x' }] })
    ).rejects.toThrow(/^The model could not answer\.$/);
  });
});
