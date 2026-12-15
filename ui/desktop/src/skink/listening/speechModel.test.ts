import { describe, expect, it, vi } from 'vitest';
import { LISTENING_SPEECH_MODEL, readySpeechModel, type SpeechModelDeps } from './speechModel';

const model = (id: string, downloaded: boolean) => ({ id, downloaded });

function deps(over: Partial<SpeechModelDeps> = {}) {
  const d: SpeechModelDeps = {
    listModels: vi.fn(async () => [model('tiny', false), model(LISTENING_SPEECH_MODEL, false)]),
    readChoice: vi.fn(async () => null),
    writeChoice: vi.fn(async () => {}),
    download: vi.fn(async () => {}),
    progress: vi.fn(async () => ({ status: 'completed', progressPercent: 100 })),
    sleep: vi.fn(async () => {}),
    ...over,
  };
  return d;
}

describe('readySpeechModel', () => {
  it("keeps the speech model the user chose for dictation when it's downloaded", async () => {
    const d = deps({
      readChoice: vi.fn(async () => 'small'),
      listModels: vi.fn(async () => [model('small', true)]),
    });
    await expect(readySpeechModel(d)).resolves.toBe('small');
    expect(d.download).not.toHaveBeenCalled();
    expect(d.writeChoice).not.toHaveBeenCalled();
  });

  it('uses a downloaded listening model without downloading again, and chooses it', async () => {
    const d = deps({ listModels: vi.fn(async () => [model(LISTENING_SPEECH_MODEL, true)]) });
    await expect(readySpeechModel(d)).resolves.toBe(LISTENING_SPEECH_MODEL);
    expect(d.download).not.toHaveBeenCalled();
    expect(d.writeChoice).toHaveBeenCalledWith(LISTENING_SPEECH_MODEL);
  });

  it('downloads the listening model, reporting progress, then chooses it', async () => {
    const onProgress = vi.fn();
    const progress = vi
      .fn()
      .mockResolvedValueOnce({ status: 'downloading', progressPercent: 40 })
      .mockResolvedValueOnce({ status: 'completed', progressPercent: 100 });
    const d = deps({ progress });
    await expect(readySpeechModel(d, onProgress)).resolves.toBe(LISTENING_SPEECH_MODEL);
    expect(d.download).toHaveBeenCalledWith(LISTENING_SPEECH_MODEL);
    expect(onProgress).toHaveBeenCalledWith(40);
    expect(d.writeChoice).toHaveBeenCalledWith(LISTENING_SPEECH_MODEL);
  });

  it('fails, and chooses nothing, when the download fails', async () => {
    const d = deps({
      progress: vi.fn(async () => ({ status: 'failed', progressPercent: 3, error: 'offline' })),
    });
    await expect(readySpeechModel(d)).rejects.toThrow('offline');
    expect(d.writeChoice).not.toHaveBeenCalled();
  });

  it("downloads the user's own choice again when it's gone from disk, and keeps it", async () => {
    const d = deps({
      readChoice: vi.fn(async () => 'medium'),
      listModels: vi.fn(async () => [model('medium', false), model(LISTENING_SPEECH_MODEL, true)]),
    });
    await expect(readySpeechModel(d)).resolves.toBe('medium');
    expect(d.download).toHaveBeenCalledWith('medium');
    expect(d.writeChoice).not.toHaveBeenCalled();
  });

  it("ignores a choice that isn't one of goose's speech models", async () => {
    const d = deps({ readChoice: vi.fn(async () => 'gone-model') });
    await expect(readySpeechModel(d)).resolves.toBe(LISTENING_SPEECH_MODEL);
    expect(d.download).toHaveBeenCalledWith(LISTENING_SPEECH_MODEL);
    expect(d.writeChoice).toHaveBeenCalledWith(LISTENING_SPEECH_MODEL);
  });
});
