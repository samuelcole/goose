/**
 * @vitest-environment jsdom
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { IntlTestWrapper } from '../i18n/test-utils';
import ChatInput from './ChatInput';
import { suggestChatDraft } from '../acp/siteFrames';
import { ChatState } from '../types/chatState';

// Radix Tooltip positioning (floating-ui) needs ResizeObserver, which jsdom lacks,
// and ChatInput observes its own bottom-bar width with one too.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

const developerModeState = vi.hoisted(() => ({ enabled: false }));

vi.mock('../skink/developerMode', () => ({
  useDeveloperMode: () => ({ enabled: developerModeState.enabled, setEnabled: vi.fn() }),
}));

vi.mock('./bottom_menu/DirSwitcher', () => ({
  DirSwitcher: () => <div data-testid="dir-switcher" />,
}));

vi.mock('./GitBranchIndicator', () => ({
  GitBranchIndicator: () => <div data-testid="git-branch-indicator" />,
}));

vi.mock('./bottom_menu/CostTracker', () => ({
  CostTracker: () => <div data-testid="cost-tracker" />,
}));

vi.mock('./bottom_menu/BottomMenuExtensionSelection', () => ({
  BottomMenuExtensionSelection: () => <div data-testid="extension-selection" />,
}));

vi.mock('./bottom_menu/ContextWindowIndicator', () => ({
  ContextWindowIndicator: () => <div data-testid="context-window-indicator" />,
}));

vi.mock('./settings/models/bottom_bar/ModelsBottomBar', () => ({
  default: () => <div data-testid="models-bottom-bar" />,
}));

vi.mock('./MentionPopover', () => ({
  default: () => null,
}));

vi.mock('./LiveVoiceButton', () => ({
  LiveVoiceButton: () => <div data-testid="live-voice-button" />,
}));

vi.mock('./ui/Diagnostics', () => ({
  DiagnosticsModal: () => null,
}));

vi.mock('./context_xray/ContextXrayDialog', () => ({
  ContextXrayDialog: () => null,
}));

vi.mock('./ModelAndProviderContext', () => ({
  useModelAndProvider: () => ({
    currentModel: 'gpt-4',
    currentProvider: 'openai',
    getCurrentModelAndProvider: vi.fn().mockResolvedValue({ provider: 'openai', model: 'gpt-4' }),
  }),
}));

vi.mock('../acp/providers', () => ({
  acpGetProviderDetails: vi.fn().mockResolvedValue(null),
}));

vi.mock('../utils/canonical', () => ({
  fetchCanonicalModelInfo: vi.fn().mockResolvedValue(null),
}));

vi.mock('./settings/models/predefinedModelsUtils', () => ({
  getPredefinedModelsFromEnv: () => [],
}));

vi.mock('../hooks/useAudioRecorder', () => ({
  useAudioRecorder: () => ({
    isEnabled: false,
    dictationProvider: null,
    isRecording: false,
    isTranscribing: false,
    startRecording: vi.fn(),
    stopRecording: vi.fn(),
  }),
}));

vi.mock('../utils/analytics', () => ({
  trackFileAttached: vi.fn(),
  trackVoiceDictation: vi.fn(),
  trackDiagnosticsOpened: vi.fn(),
}));

vi.mock('../toasts', () => ({ toastError: vi.fn() }));

function renderChatInput() {
  return render(
    <ChatInput
      sessionId={null}
      handleSubmit={vi.fn()}
      chatState={ChatState.Idle}
      hasActiveRun={false}
      setView={vi.fn()}
      onWorkingDirChange={vi.fn()}
      workingDir="/projects/website"
    />,
    { wrapper: IntlTestWrapper }
  );
}

describe('ChatInput bottom bar', () => {
  beforeEach(() => {
    developerModeState.enabled = false;
  });

  it('hides the working directory, git branch, cost tracker and extension menu when Developer mode is off', () => {
    developerModeState.enabled = false;
    renderChatInput();

    expect(screen.queryByTestId('dir-switcher')).not.toBeInTheDocument();
    expect(screen.queryByTestId('git-branch-indicator')).not.toBeInTheDocument();
    expect(screen.queryByTestId('cost-tracker')).not.toBeInTheDocument();
    expect(screen.queryByTestId('extension-selection')).not.toBeInTheDocument();
  });

  it('shows the working directory, git branch, cost tracker and extension menu when Developer mode is on', () => {
    developerModeState.enabled = true;
    renderChatInput();

    expect(screen.getByTestId('dir-switcher')).toBeInTheDocument();
    expect(screen.getByTestId('git-branch-indicator')).toBeInTheDocument();
    expect(screen.getByTestId('cost-tracker')).toBeInTheDocument();
    expect(screen.getByTestId('extension-selection')).toBeInTheDocument();
  });

  it('invites a request instead of showing a keyboard hint when Developer mode is off', () => {
    developerModeState.enabled = false;
    renderChatInput();

    expect(screen.getByTestId('chat-input')).toHaveAttribute(
      'placeholder',
      'What would you like to do?'
    );
  });

  it('keeps the keyboard hint when Developer mode is on', () => {
    developerModeState.enabled = true;
    renderChatInput();

    expect(screen.getByTestId('chat-input').getAttribute('placeholder')).toMatch(
      /to navigate messages/
    );
  });
});

describe('ChatInput stop', () => {
  it('a stop from outside the input (the web pane) pauses queued messages instead of sending them', () => {
    const handleSubmit = vi.fn();
    const onStop = vi.fn();
    const stopRef: { current: (() => void) | null } = { current: null };
    const props = {
      sessionId: 's1',
      handleSubmit,
      onStop,
      pauseQueueOnStop: true,
      stopRef,
      setView: vi.fn(),
      onWorkingDirChange: vi.fn(),
      workingDir: '/projects/website',
    };
    const { rerender } = render(
      <ChatInput {...props} chatState={ChatState.Streaming} hasActiveRun />,
      { wrapper: IntlTestWrapper }
    );

    const input = screen.getByTestId('chat-input');
    fireEvent.change(input, { target: { value: 'and then highlight the next paragraph' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(handleSubmit).not.toHaveBeenCalled();

    act(() => stopRef.current?.());
    expect(onStop).toHaveBeenCalledTimes(1);

    rerender(<ChatInput {...props} chatState={ChatState.Idle} hasActiveRun={false} />);
    expect(handleSubmit).not.toHaveBeenCalled();
    expect(screen.getByText('and then highlight the next paragraph')).toBeInTheDocument();
  });
});

describe("ChatInput draft from a site's frame", () => {
  function renderFor(sessionId: string, handleSubmit = vi.fn()) {
    render(
      <ChatInput
        sessionId={sessionId}
        handleSubmit={handleSubmit}
        chatState={ChatState.Idle}
        hasActiveRun={false}
        setView={vi.fn()}
        onWorkingDirChange={vi.fn()}
        workingDir="/projects/website"
      />,
      { wrapper: IntlTestWrapper }
    );
    return handleSubmit;
  }

  it('puts the text in this chat box without sending it, keeping what the user typed', () => {
    const handleSubmit = renderFor('s1');
    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'my own words' } });

    act(() => suggestChatDraft('s1', 'Read chapter 2'));

    expect(input.value).toBe('my own words\n\nRead chapter 2');
    expect(handleSubmit).not.toHaveBeenCalled();
  });

  it('fills an empty chat box with just the draft', () => {
    renderFor('s1');
    act(() => suggestChatDraft('s1', 'Read chapter 2'));
    expect((screen.getByTestId('chat-input') as HTMLTextAreaElement).value).toBe('Read chapter 2');
  });

  it('ignores a draft meant for another chat', () => {
    renderFor('s1');
    act(() => suggestChatDraft('s2', 'Read chapter 2'));
    expect((screen.getByTestId('chat-input') as HTMLTextAreaElement).value).toBe('');
  });
});
