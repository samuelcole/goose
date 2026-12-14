import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import OnboardingSuccess from './OnboardingSuccess';
import { IntlTestWrapper } from '../../i18n/test-utils';
import { getActingPrefs, setOverallPrefs } from '../../acp/siteLevels';
import type { MemoryBridge, MemoryState } from '../../skink/memory/types';

function installMemory(state: MemoryState) {
  const bridge: Partial<MemoryBridge> = {
    getState: vi.fn().mockResolvedValue(state),
    getSettings: vi.fn().mockResolvedValue({ backend: 'off', mode: 'turn' }),
  };
  (window as unknown as { electron: { memory?: Partial<MemoryBridge> } }).electron.memory = bridge;
}

function renderSuccess(
  props: Partial<{ providerName: string; providerId: string; modelId: string | null }> = {}
) {
  const onFinish = vi.fn();
  render(
    <OnboardingSuccess
      providerName={props.providerName ?? 'Ollama'}
      providerId={props.providerId ?? 'ollama'}
      modelId={props.modelId ?? null}
      onFinish={onFinish}
    />,
    { wrapper: IntlTestWrapper }
  );
  return { onFinish, user: userEvent.setup() };
}

describe('OnboardingSuccess', () => {
  beforeEach(() => {
    vi.spyOn(window.electron, 'setSetting').mockResolvedValue(undefined);
    setOverallPrefs({ ceiling: 3 });
  });

  afterEach(() => {
    delete (window as unknown as { electron: { memory?: unknown } }).electron.memory;
    vi.restoreAllMocks();
  });

  it('finishes with telemetry off and never offers to share usage data', async () => {
    const { onFinish, user } = renderSuccess();

    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByText(/goose/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Get Started' }));
    expect(onFinish).toHaveBeenCalledWith(false);
  });

  it('names a downloaded local model plainly, not the engine or its ID', () => {
    renderSuccess({
      providerName: 'Local Inference',
      providerId: 'local',
      modelId: 'unsloth/gemma-4-E4B-it-GGUF:Q4_K_M',
    });

    expect(screen.getByRole('heading', { name: 'Gemma 4 on this computer' })).toBeInTheDocument();
    expect(screen.queryByText(/Local Inference/)).not.toBeInTheDocument();
    expect(screen.queryByText(/unsloth/)).not.toBeInTheDocument();
  });

  it("names Ollama's copy of a suggested model plainly, without saying Ollama", () => {
    renderSuccess({ providerName: 'Ollama', providerId: 'ollama', modelId: 'gemma4:e4b' });

    expect(screen.getByRole('heading', { name: 'Gemma 4 on this computer' })).toBeInTheDocument();
    expect(screen.queryByText(/Ollama/)).not.toBeInTheDocument();
  });

  it('names a provider the user connected', () => {
    renderSuccess({ providerName: 'ChatGPT Codex', providerId: 'chatgpt_codex', modelId: 'gpt-5' });

    expect(screen.getByRole('heading', { name: 'Connected to ChatGPT Codex' })).toBeInTheDocument();
  });

  it('asks how far the agent acts with a slider over the three levels, without small print', async () => {
    const { user } = renderSuccess();

    const slider = screen.getByRole('slider');
    expect(slider).toHaveAttribute('aria-valuemin', '1');
    expect(slider).toHaveAttribute('aria-valuemax', '3');
    expect(slider).toHaveAttribute('aria-valuenow', '2');
    expect(slider).toHaveAttribute('aria-valuetext', 'Act with my OK');
    expect(screen.getByText('Shows me how')).toBeInTheDocument();
    expect(screen.getByText('Does it for me')).toBeInTheDocument();
    expect(screen.queryByText(/always ask/)).not.toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();

    slider.focus();
    await user.keyboard('{ArrowRight}');
    expect(getActingPrefs().ceiling).toBe(4);
    expect(slider).toHaveAttribute('aria-valuenow', '3');
    expect(slider).toHaveAttribute('aria-valuetext', 'Just do it');
    await user.keyboard('{ArrowLeft}{ArrowLeft}');
    expect(getActingPrefs().ceiling).toBe(1);
    expect(slider).toHaveAttribute('aria-valuetext', 'Only guide me');
    await user.keyboard('{ArrowRight}');
    expect(getActingPrefs().ceiling).toBe(3);
  });

  it('moves the slider to the nearest level where it is clicked or dragged', () => {
    renderSuccess();
    const slider = screen.getByRole('slider');
    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      width: 300,
      top: 0,
      right: 400,
      bottom: 24,
      height: 24,
      x: 100,
      y: 0,
      toJSON: () => ({}),
    });
    slider.setPointerCapture = vi.fn();

    fireEvent.pointerDown(slider, { clientX: 110, pointerId: 1 });
    expect(getActingPrefs().ceiling).toBe(1);

    fireEvent.pointerMove(slider, { clientX: 200, pointerId: 1, buttons: 1 });
    expect(getActingPrefs().ceiling).toBe(3);
    fireEvent.pointerMove(slider, { clientX: 290, pointerId: 1, buttons: 1 });
    expect(getActingPrefs().ceiling).toBe(3);

    fireEvent.pointerUp(slider, { clientX: 290, pointerId: 1 });
    fireEvent.pointerMove(slider, { clientX: 400, pointerId: 1, buttons: 0 });
    expect(getActingPrefs().ceiling).toBe(3);
  });

  it('asks about memory on its own step, after the first, when the app can install it', async () => {
    installMemory({ enabled: false, server: 'disabled', install: { state: 'not-installed' } });
    const { onFinish, user } = renderSuccess();

    await waitFor(() => expect(window.electron.memory!.getState).toHaveBeenCalled());
    expect(screen.queryByTestId('onboarding-memory')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Get Started' }));
    expect(onFinish).not.toHaveBeenCalled();
    expect(await screen.findByTestId('onboarding-memory')).toBeVisible();
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Get Started' }));
    expect(onFinish).toHaveBeenCalledWith(false);
  });

  it('shows the memory question as soon as its step opens, so a quick click cannot skip it', async () => {
    const state: MemoryState = {
      enabled: false,
      server: 'disabled',
      install: { state: 'not-installed' },
    };
    (window as unknown as { electron: { memory?: Partial<MemoryBridge> } }).electron.memory = {
      getState: vi
        .fn()
        .mockResolvedValueOnce(state)
        .mockImplementation(() => new Promise(() => {})),
      getSettings: vi.fn().mockResolvedValue({ backend: 'off', mode: 'turn' }),
    };
    const { onFinish, user } = renderSuccess();
    const getStarted = screen.getByRole('button', { name: 'Get Started' });
    await waitFor(() => expect(getStarted).toBeEnabled());

    await user.click(getStarted);
    expect(screen.getByTestId('onboarding-memory')).toBeVisible();
    expect(onFinish).not.toHaveBeenCalled();
  });

  it('skips the memory step when there is nothing to install', async () => {
    installMemory({ enabled: true, server: 'ready', install: null });
    const { onFinish, user } = renderSuccess();

    await waitFor(() => expect(window.electron.memory!.getState).toHaveBeenCalled());
    await user.click(screen.getByRole('button', { name: 'Get Started' }));
    expect(onFinish).toHaveBeenCalledWith(false);
  });
});
