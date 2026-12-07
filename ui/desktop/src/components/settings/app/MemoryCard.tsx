// Memory on/off and its install progress (SKK-73 U3). See
// distro/memory/CONTRACT.md and ui/desktop/src/skink/memory/memoryRuntime.ts
// for the install this card reports on.
import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { defineMessages, useIntl } from '../../../i18n';
import { Button } from '../../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../ui/card';
import { Switch } from '../../ui/switch';
import { getMemoryBridge } from '../../../skink/memory/memoryBridge';
import type { MemoryInstallStep, MemorySettings, MemoryState } from '../../../skink/memory/types';

const POLL_INTERVAL_MS = 1000;

const i18n = defineMessages({
  title: { id: 'settings.memory.title', defaultMessage: 'Memory' },
  switchLabel: {
    id: 'settings.memory.switchLabel',
    defaultMessage: 'Remember things across chats',
  },
  description: {
    id: 'settings.memory.description',
    defaultMessage:
      "Skink remembers what you tell it and learns from what you do on the web, so you don't have to repeat yourself. Memories are kept on this Mac.",
  },
  installing: {
    id: 'settings.memory.installing',
    defaultMessage:
      'Downloading memory (about 1.3 GB). You can keep using Skink; memory turns on when this finishes.',
  },
  step: { id: 'settings.memory.step', defaultMessage: 'Step {number} of 3: {step}' },
  stepPython: { id: 'settings.memory.stepPython', defaultMessage: 'Getting Python' },
  stepPackages: { id: 'settings.memory.stepPackages', defaultMessage: 'Downloading packages' },
  stepModel: {
    id: 'settings.memory.stepModel',
    defaultMessage: 'Downloading the language model',
  },
  failed: {
    id: 'settings.memory.failed',
    defaultMessage: "Memory couldn't be downloaded. Check your internet connection and try again.",
  },
  retry: { id: 'settings.memory.retry', defaultMessage: 'Retry' },
  starting: { id: 'settings.memory.starting', defaultMessage: 'Starting memory…' },
  ready: { id: 'settings.memory.ready', defaultMessage: 'Memory is on.' },
  unavailable: {
    id: 'settings.memory.unavailable',
    defaultMessage: "Memory couldn't start. Restart Skink to try again.",
  },
});

const STEP_NUMBERS: Record<MemoryInstallStep, number> = { python: 1, packages: 2, model: 3 };

async function setMemoryBackend(enabled: boolean): Promise<void> {
  const bridge = getMemoryBridge();
  if (!bridge) return;
  const settings: MemorySettings = await bridge.getSettings();
  await window.electron.setSetting('skinkMemory', {
    ...settings,
    backend: enabled ? 'milamem' : 'off',
  });
}

export default function MemoryCard() {
  const intl = useIntl();
  const [state, setState] = useState<MemoryState | null>(null);

  useEffect(() => {
    const bridge = getMemoryBridge();
    if (!bridge) return;
    let cancelled = false;
    const poll = () => {
      bridge.getState().then((next) => {
        if (!cancelled) setState(next);
      });
    };
    poll();
    const interval = setInterval(poll, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  const enabled = state?.enabled ?? false;

  const handleToggle = async (checked: boolean) => {
    setState((prev) => (prev ? { ...prev, enabled: checked } : prev));
    await setMemoryBackend(checked);
  };

  const stepLabel = (step: MemoryInstallStep) => {
    switch (step) {
      case 'python':
        return intl.formatMessage(i18n.stepPython);
      case 'packages':
        return intl.formatMessage(i18n.stepPackages);
      case 'model':
        return intl.formatMessage(i18n.stepModel);
    }
  };

  const renderStatus = () => {
    if (!state || !enabled) return null;
    const install = state.install;

    if (install && (install.state === 'not-installed' || install.state === 'installing')) {
      const step: MemoryInstallStep = install.state === 'installing' ? install.step : 'python';
      return (
        <div data-testid="memory-status" className="space-y-2">
          <p className="text-sm text-text-primary">{intl.formatMessage(i18n.installing)}</p>
          <p className="text-xs text-text-muted">
            {intl.formatMessage(i18n.step, {
              number: STEP_NUMBERS[step],
              step: stepLabel(step),
            })}
          </p>
          <Loader2 className="h-4 w-4 animate-spin text-text-muted" aria-hidden="true" />
        </div>
      );
    }

    if (install && install.state === 'failed') {
      return (
        <div data-testid="memory-status" className="space-y-2">
          <p className="text-sm text-text-primary">{intl.formatMessage(i18n.failed)}</p>
          <Button size="sm" variant="secondary" onClick={() => getMemoryBridge()?.retryInstall()}>
            {intl.formatMessage(i18n.retry)}
          </Button>
        </div>
      );
    }

    if (state.server === 'ready') {
      return (
        <p data-testid="memory-status" className="text-sm text-text-muted">
          {intl.formatMessage(i18n.ready)}
        </p>
      );
    }

    if (state.server === 'unavailable') {
      return (
        <p data-testid="memory-status" className="text-sm text-text-muted">
          {intl.formatMessage(i18n.unavailable)}
        </p>
      );
    }

    return (
      <p data-testid="memory-status" className="text-sm text-text-muted">
        {intl.formatMessage(i18n.starting)}
      </p>
    );
  };

  return (
    <Card className="rounded-lg" data-testid="memory-card">
      <CardHeader className="pb-0">
        <CardTitle className="mb-1">{intl.formatMessage(i18n.title)}</CardTitle>
        <CardDescription>{intl.formatMessage(i18n.description)}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 px-4 pt-4">
        <div className="flex items-center justify-between gap-2">
          <div className="text-sm text-text-primary">{intl.formatMessage(i18n.switchLabel)}</div>
          <Switch
            checked={enabled}
            onCheckedChange={handleToggle}
            variant="mono"
            aria-label={intl.formatMessage(i18n.switchLabel)}
          />
        </div>
        {renderStatus()}
      </CardContent>
    </Card>
  );
}
