// Asked only in a packaged app, where turning memory on starts an install
// (ui/desktop/src/skink/memory/memoryRuntime.ts). Run from the repo there's
// nothing to install, so getState().install is null and this renders nothing.
import { useEffect, useState } from 'react';
import { defineMessages, useIntl } from '../../i18n';
import { getMemoryBridge } from '../../skink/memory/memoryBridge';
import type { MemorySettings, MemoryState } from '../../skink/memory/types';

const i18n = defineMessages({
  question: {
    id: 'onboarding.memory.question',
    defaultMessage: 'Should Skink remember things across chats?',
  },
  yes: {
    id: 'onboarding.memory.yes',
    defaultMessage: 'Yes, remember (downloads about 1.3 GB)',
  },
  notNow: { id: 'onboarding.memory.notNow', defaultMessage: 'Not now' },
  note: {
    id: 'onboarding.memory.note',
    defaultMessage: 'Memories are kept on this Mac. You can change this in Settings.',
  },
});

async function setMemoryBackend(enabled: boolean): Promise<void> {
  const bridge = getMemoryBridge();
  if (!bridge) return;
  const settings: MemorySettings = await bridge.getSettings();
  await window.electron.setSetting('skinkMemory', {
    ...settings,
    backend: enabled ? 'milamem' : 'off',
  });
}

/** Whether onboarding has a memory question to ask; null until known. */
export function useMemoryQuestionNeeded(): boolean | null {
  const [needed, setNeeded] = useState<boolean | null>(null);
  useEffect(() => {
    const bridge = getMemoryBridge();
    if (!bridge) {
      setNeeded(false);
      return;
    }
    let cancelled = false;
    bridge.getState().then(
      (state) => {
        if (!cancelled) setNeeded(state.install !== null);
      },
      () => {
        if (!cancelled) setNeeded(false);
      }
    );
    return () => {
      cancelled = true;
    };
  }, []);
  return needed;
}

export default function MemoryQuestion() {
  const intl = useIntl();
  const [state, setState] = useState<MemoryState | null>(null);
  const [wantsMemory, setWantsMemory] = useState(false);

  useEffect(() => {
    const bridge = getMemoryBridge();
    if (!bridge) return;
    let cancelled = false;
    bridge.getState().then((next) => {
      if (!cancelled) setState(next);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!state || state.install === null) {
    return null;
  }

  const handleChange = async (next: boolean) => {
    setWantsMemory(next);
    await setMemoryBackend(next);
  };

  return (
    <fieldset className="mb-6 text-left" data-testid="onboarding-memory">
      <legend className="mb-2 text-sm text-text-default">
        {intl.formatMessage(i18n.question)}
      </legend>
      <div className="space-y-1">
        <label className="flex items-center gap-2 text-sm text-text-default">
          <input
            type="radio"
            name="memory-choice"
            checked={wantsMemory}
            onChange={() => handleChange(true)}
          />
          {intl.formatMessage(i18n.yes)}
        </label>
        <label className="flex items-center gap-2 text-sm text-text-default">
          <input
            type="radio"
            name="memory-choice"
            checked={!wantsMemory}
            onChange={() => handleChange(false)}
          />
          {intl.formatMessage(i18n.notNow)}
        </label>
      </div>
      <p className="mt-2 text-xs text-text-muted">{intl.formatMessage(i18n.note)}</p>
    </fieldset>
  );
}
