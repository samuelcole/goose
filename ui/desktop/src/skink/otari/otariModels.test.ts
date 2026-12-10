import { describe, expect, it } from 'vitest';
import { PREFERRED_OTARI_MODELS, pickOtariModel } from './otariModels';

describe('pickOtariModel', () => {
  it('takes the first preferred model the key offers', () => {
    expect(pickOtariModel(['a/other', 'mistralai/mistral-small-4', 'z-ai/glm-5.3'])).toBe(
      'z-ai/glm-5.3'
    );
    expect(pickOtariModel([...PREFERRED_OTARI_MODELS].reverse())).toBe(PREFERRED_OTARI_MODELS[0]);
  });

  it('falls back to the first model when none is preferred', () => {
    expect(pickOtariModel(['ollama:qwen3', 'ollama:gemma'])).toBe('ollama:qwen3');
  });
});
