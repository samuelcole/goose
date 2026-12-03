import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { ConfiguredExtensionEntry } from '../acp/extensions';

const { addConfigExtensionMock } = vi.hoisted(() => ({
  addConfigExtensionMock: vi.fn().mockResolvedValue(undefined),
}));
const { acpUpsertConfigMock } = vi.hoisted(() => ({
  acpUpsertConfigMock: vi.fn().mockResolvedValue(undefined),
}));
const { setExtensionEnabledMock } = vi.hoisted(() => ({
  setExtensionEnabledMock: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../acp/extensions', () => ({
  addConfigExtension: addConfigExtensionMock,
}));

vi.mock('../acp/config', () => ({
  acpUpsertConfig: acpUpsertConfigMock,
}));

const configState = vi.hoisted(() => ({ extensionsList: [] as unknown[] }));

vi.mock('../components/ConfigContext', () => ({
  useConfig: () => ({
    setExtensionEnabled: setExtensionEnabledMock,
    extensionsList: configState.extensionsList,
  }),
}));

import {
  DeveloperModeProvider,
  ensureDeveloperModeInitialized,
  useDeveloperMode,
} from './developerMode';

function builtinDeveloperEntry(enabled: boolean): ConfiguredExtensionEntry {
  return {
    type: 'builtin',
    name: 'developer',
    description: '',
    enabled,
    configKey: 'developer',
  } as ConfiguredExtensionEntry;
}

function platformFallbackDeveloperEntry(): ConfiguredExtensionEntry {
  // What Rust reports for "developer" on a config with no persisted entry at
  // all: the platform-extension default_enabled fallback, not a deliberate
  // choice made before Skink existed.
  return {
    type: 'platform',
    name: 'developer',
    description: '',
    enabled: true,
    configKey: 'developer',
  } as ConfiguredExtensionEntry;
}

describe('ensureDeveloperModeInitialized', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    addConfigExtensionMock.mockResolvedValue(undefined);
    acpUpsertConfigMock.mockResolvedValue(undefined);
  });

  it('puts a fresh install into consumer mode with Developer and Analyze disabled and telemetry off', async () => {
    vi.spyOn(window.electron, 'getSetting').mockResolvedValue(undefined);
    const setSetting = vi.spyOn(window.electron, 'setSetting').mockResolvedValue(undefined);

    await ensureDeveloperModeInitialized([platformFallbackDeveloperEntry()]);

    expect(addConfigExtensionMock).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'developer', type: 'builtin' }),
      false
    );
    expect(addConfigExtensionMock).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'analyze', type: 'platform' }),
      false
    );
    expect(acpUpsertConfigMock).toHaveBeenCalledWith('GOOSE_TELEMETRY_ENABLED', false, false);
    expect(acpUpsertConfigMock).toHaveBeenCalledWith('SKINK_DEVELOPER_MODE', false, false);
    expect(setSetting).toHaveBeenCalledWith('developerMode', false);
  });

  it('puts an install that already enabled developer into Developer mode without touching extensions', async () => {
    vi.spyOn(window.electron, 'getSetting').mockResolvedValue(undefined);
    const setSetting = vi.spyOn(window.electron, 'setSetting').mockResolvedValue(undefined);

    await ensureDeveloperModeInitialized([builtinDeveloperEntry(true)]);

    expect(addConfigExtensionMock).not.toHaveBeenCalled();
    expect(acpUpsertConfigMock).toHaveBeenCalledWith('GOOSE_TELEMETRY_ENABLED', false, false);
    expect(acpUpsertConfigMock).toHaveBeenCalledWith('SKINK_DEVELOPER_MODE', true, false);
    expect(setSetting).toHaveBeenCalledWith('developerMode', true);
  });

  it('leaves an already-initialized install alone', async () => {
    vi.spyOn(window.electron, 'getSetting').mockResolvedValue(true);
    const setSetting = vi.spyOn(window.electron, 'setSetting').mockResolvedValue(undefined);

    await ensureDeveloperModeInitialized([builtinDeveloperEntry(false)]);

    expect(addConfigExtensionMock).not.toHaveBeenCalled();
    expect(acpUpsertConfigMock).not.toHaveBeenCalled();
    expect(setSetting).not.toHaveBeenCalled();
  });
});

describe('useDeveloperMode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setExtensionEnabledMock.mockResolvedValue(undefined);
  });

  it('flips both extensions on when turned on', async () => {
    vi.spyOn(window.electron, 'getSetting').mockResolvedValue(false);
    vi.spyOn(window.electron, 'setSetting').mockResolvedValue(undefined);

    const { result } = renderHook(() => useDeveloperMode(), { wrapper: DeveloperModeProvider });
    await waitFor(() => expect(result.current.enabled).toBe(false));

    await act(async () => {
      await result.current.setEnabled(true);
    });

    expect(setExtensionEnabledMock).toHaveBeenCalledWith('developer', true);
    expect(setExtensionEnabledMock).toHaveBeenCalledWith('analyze', true);
    expect(window.electron.setSetting).toHaveBeenCalledWith('developerMode', true);
    expect(acpUpsertConfigMock).toHaveBeenCalledWith('SKINK_DEVELOPER_MODE', true, false);
    expect(result.current.enabled).toBe(true);
  });

  it('flips both extensions off when turned off', async () => {
    vi.spyOn(window.electron, 'getSetting').mockResolvedValue(true);
    vi.spyOn(window.electron, 'setSetting').mockResolvedValue(undefined);

    const { result } = renderHook(() => useDeveloperMode(), { wrapper: DeveloperModeProvider });
    await waitFor(() => expect(result.current.enabled).toBe(true));

    await act(async () => {
      await result.current.setEnabled(false);
    });

    expect(setExtensionEnabledMock).toHaveBeenCalledWith('developer', false);
    expect(setExtensionEnabledMock).toHaveBeenCalledWith('analyze', false);
    expect(window.electron.setSetting).toHaveBeenCalledWith('developerMode', false);
    expect(acpUpsertConfigMock).toHaveBeenCalledWith('SKINK_DEVELOPER_MODE', false, false);
    expect(result.current.enabled).toBe(false);
  });

  it('throws when used outside the provider', () => {
    expect(() => renderHook(() => useDeveloperMode())).toThrow(
      /must be used within a DeveloperModeProvider/
    );
  });
});

describe('DeveloperModeProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setExtensionEnabledMock.mockResolvedValue(undefined);
  });

  function Toggle() {
    const { enabled, setEnabled } = useDeveloperMode();
    return (
      <button onClick={() => setEnabled(!enabled)}>{enabled ? 'enabled' : 'disabled'}</button>
    );
  }

  function Display() {
    const { enabled } = useDeveloperMode();
    return <div>display:{enabled ? 'enabled' : 'disabled'}</div>;
  }

  it('shares state between every consumer under one provider', async () => {
    vi.spyOn(window.electron, 'getSetting').mockResolvedValue(false);
    vi.spyOn(window.electron, 'setSetting').mockResolvedValue(undefined);

    render(
      <DeveloperModeProvider>
        <Toggle />
        <Display />
      </DeveloperModeProvider>
    );

    await waitFor(() => expect(screen.getByText('display:disabled')).toBeInTheDocument());

    await act(async () => {
      screen.getByRole('button').click();
    });

    await waitFor(() => expect(screen.getByText('display:enabled')).toBeInTheDocument());
  });

  it('picks up the mode that first-run setup writes after the provider mounted', async () => {
    let stored: boolean | undefined = undefined;
    vi.spyOn(window.electron, 'getSetting').mockImplementation(async () => stored as never);
    configState.extensionsList = [];

    function Probe() {
      const { enabled } = useDeveloperMode();
      return <span>{enabled ? 'on' : 'off'}</span>;
    }

    const view = render(
      <DeveloperModeProvider>
        <Probe />
      </DeveloperModeProvider>
    );
    await waitFor(() => expect(screen.getByText('off')).toBeInTheDocument());

    stored = true;
    configState.extensionsList = [builtinDeveloperEntry(true)];
    view.rerender(
      <DeveloperModeProvider>
        <Probe />
      </DeveloperModeProvider>
    );

    await waitFor(() => expect(screen.getByText('on')).toBeInTheDocument());
  });
});
