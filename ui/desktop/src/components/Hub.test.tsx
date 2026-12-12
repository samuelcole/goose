/**
 * @vitest-environment jsdom
 */
import { act, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Ref } from 'react';
import type { IpcRendererEvent } from 'electron';
import { MemoryRouter } from 'react-router';
import Hub from './Hub';
import { IntlTestWrapper } from '../i18n/test-utils';
import { createSession } from '../sessions';
import type { Message, UserInput } from '../types/message';
import { acpGetLiveVoiceAvailability } from '../acp/liveVoice';
import { subscribeToAcpRecovery } from '../acp/acpConnection';
import { openBlankWebPane } from '../acp/webPane';
import { fireEvent, screen } from '@testing-library/react';
import type { LiveVoiceController } from '../liveVoice/useLiveVoice';
import { resetMemoryBridgeForTests } from '../skink/memory/memoryBridge';
import {
  resetTurnMemoryForTests,
  retainAfterSuccessfulTurn,
  takeTurnRecallBlocks,
} from '../skink/memory/turnMemory';

type ChatInputCapture = {
  draftRef?: { current: string };
  inputRef?: Ref<HTMLTextAreaElement>;
  handleSubmit: (input: UserInput) => void;
  workingDir: string;
  onWorkingDirChange: (dir: string) => void;
  liveVoice?: {
    availability: { status: string; message: string } | null;
    start: () => Promise<void>;
  };
  onNextChatExtensionDraftChange?: (draft: { selectedNames: Set<string> }) => void;
};

type Session = Awaited<ReturnType<typeof createSession>>;

const liveVoice: LiveVoiceController = {
  activeSessionId: null,
  liveVoiceSessionId: null,
  phase: 'idle',
  muted: false,
  start: vi.fn(),
  stop: vi.fn(),
  toggleMute: vi.fn(),
};

const captured = vi.hoisted(() => ({ chatInput: null as ChatInputCapture | null }));

vi.mock('./ChatInput', () => ({
  default: (props: ChatInputCapture) => {
    captured.chatInput = props;
    return <textarea data-testid="chat-input" ref={props.inputRef} />;
  },
}));

vi.mock('./LoadingGoose', () => ({ default: () => <div /> }));

vi.mock('./ConfigContext', () => ({
  useConfig: () => ({ extensionsList: [] }),
}));

vi.mock('../sessions', () => ({ createSession: vi.fn() }));

vi.mock('../utils/workingDir', () => ({
  getInitialWorkingDir: () => '/tmp/goose',
  getEffectiveWorkingDir: (inheritedWorkingDir?: string) =>
    Promise.resolve(inheritedWorkingDir ?? '/tmp/goose'),
}));

vi.mock('../utils/nextChatExtensions', () => ({
  createNextChatExtensionDraft: () => ({}),
  selectNextChatExtensions: () => [],
}));

vi.mock('../acp/errors', () => ({ formatAcpError: (error: unknown) => String(error) }));

vi.mock('../toasts', () => ({ toastError: vi.fn() }));

vi.mock('../acp/liveVoice', () => ({ acpGetLiveVoiceAvailability: vi.fn() }));

vi.mock('../acp/acpConnection', () => ({ subscribeToAcpRecovery: vi.fn() }));

vi.mock('../acp/webPane', () => ({
  openBlankWebPane: vi.fn(),
  getWebPane: () => undefined,
  subscribeToWebPanes: () => () => {},
}));

const DRAFT = 'a half-written thought';
const TYPED_WHILE_STARTING = 'and one more thought';

/** Holds session creation open, so the test can edit the draft while it is pending. */
function pendingSession() {
  const settle: { started?: () => void; failed?: () => void } = {};
  vi.mocked(createSession).mockImplementation(
    () =>
      new Promise<Session>((resolve, reject) => {
        settle.started = () => resolve({ id: 'session-1' } as Session);
        settle.failed = () => reject(new Error('no agent'));
      })
  );
  return settle;
}

function renderHub(draftRef: { current: string }, setView = vi.fn(), initialWorkingDir?: string) {
  return render(
    <IntlTestWrapper>
      <MemoryRouter initialEntries={[{ pathname: '/', state: { workingDir: initialWorkingDir } }]}>
        <Hub setView={setView} draftRef={draftRef} liveVoice={liveVoice} />
      </MemoryRouter>
    </IntlTestWrapper>
  );
}

async function submit() {
  await act(async () => {
    captured.chatInput?.handleSubmit({ msg: DRAFT, images: [] });
  });
}

describe('Hub', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    liveVoice.activeSessionId = null;
    liveVoice.liveVoiceSessionId = null;
    liveVoice.phase = 'idle';
    captured.chatInput = null;
    vi.mocked(acpGetLiveVoiceAvailability).mockRejectedValue(new Error('ACP unavailable'));
    vi.mocked(subscribeToAcpRecovery).mockReturnValue(() => undefined);
    resetTurnMemoryForTests();
    resetMemoryBridgeForTests();
  });

  afterEach(() => {
    resetTurnMemoryForTests();
    resetMemoryBridgeForTests();
  });

  // The hub screen's input is the first typed message of every new chat
  // (BaseChat's useAutoSubmit then sends it with the exact same text), so
  // it must be markable as a typed turn just like BaseChat's own ChatInput
  // submit, or that first turn can never recall or retain memory.
  it('marks the submitted text as a typed turn, so the auto-submitted first message of a chat can recall and retain', async () => {
    vi.mocked(createSession).mockResolvedValue({ id: 'session-1' } as Session);
    const recallForTurn = vi.fn().mockResolvedValue([
      {
        content: 'a stored fact',
        provenance: {
          source: 'user_turn',
          chat_id: 'chat-0',
          at: '2026-01-01T00:00:00Z',
          site: null,
          fragment: null,
        },
      },
    ]);
    const retainUserTurn = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window, 'electron', {
      writable: true,
      value: {
        ...window.electron,
        memory: {
          getSettings: vi.fn().mockResolvedValue({ backend: 'milamem', mode: 'turn' }),
          recallForTurn,
          retainUserTurn,
        },
      },
    });

    renderHub({ current: '' });
    await submit();

    // What BaseChat's useAutoSubmit (Scenario 1) does next with this exact
    // session id and text; this is the boundary Hub's own fix feeds.
    const message: Message = {
      id: 'auto-submitted-message',
      role: 'user',
      created: 1,
      content: [{ type: 'text', text: DRAFT }],
      metadata: { userVisible: true, agentVisible: true },
    };
    const blocks = await takeTurnRecallBlocks('session-1', message);
    expect(recallForTurn).toHaveBeenCalledWith('session-1', DRAFT);
    expect(blocks.length).toBeGreaterThan(0);

    retainAfterSuccessfulTurn('session-1', message);
    await vi.waitFor(() => expect(retainUserTurn).toHaveBeenCalledWith('session-1', DRAFT));
  });

  it('starts a chat from a Try these prompt as a typed turn, so it can recall and retain', async () => {
    vi.mocked(createSession).mockResolvedValue({ id: 'session-1' } as Session);
    const recallForTurn = vi.fn().mockResolvedValue([]);
    const retainUserTurn = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window, 'electron', {
      writable: true,
      value: {
        ...window.electron,
        memory: {
          getSettings: vi.fn().mockResolvedValue({ backend: 'milamem', mode: 'turn' }),
          recallForTurn,
          retainUserTurn,
        },
      },
    });
    const setView = vi.fn();
    renderHub({ current: '' }, setView);

    const tale = screen.getByRole('button', { name: /tale\.fyi/ });
    const prompt = tale.textContent ?? '';
    await act(async () => fireEvent.click(tale));

    await waitFor(() =>
      expect(setView).toHaveBeenCalledWith('pair', {
        disableAnimation: true,
        resumeSessionId: 'session-1',
        initialMessage: { msg: prompt, images: [] },
      })
    );
    const message: Message = {
      id: 'suggested-message',
      role: 'user',
      created: 1,
      content: [{ type: 'text', text: prompt }],
      metadata: { userVisible: true, agentVisible: true },
    };
    await takeTurnRecallBlocks('session-1', message);
    expect(recallForTurn).toHaveBeenCalledWith('session-1', prompt);

    retainAfterSuccessfulTurn('session-1', message);
    await vi.waitFor(() => expect(retainUserTurn).toHaveBeenCalledWith('session-1', prompt));
  });

  it.each([undefined, '/projects/payments'])(
    'starts in the inherited folder unless another folder is selected (%s)',
    async (selectedDir) => {
      vi.mocked(createSession).mockResolvedValue({ id: 'session-1' } as Session);
      renderHub({ current: '' }, vi.fn(), '/projects/website');

      await waitFor(() => expect(captured.chatInput?.workingDir).toBe('/projects/website'));
      if (selectedDir) {
        await act(async () => captured.chatInput?.onWorkingDirChange(selectedDir));
      }
      await submit();
      expect(createSession).toHaveBeenCalledWith(selectedDir ?? '/projects/website', {
        allExtensions: [],
      });
    }
  );

  it('requests Live voice availability again after ACP recovers', async () => {
    let recoveryChanged: ((recovering: boolean) => void) | undefined;
    const available = { status: 'ready' as const, message: 'Start Live voice' };
    vi.mocked(acpGetLiveVoiceAvailability)
      .mockRejectedValueOnce(new Error('ACP disconnected'))
      .mockResolvedValueOnce(available);
    vi.mocked(subscribeToAcpRecovery).mockImplementation((listener) => {
      recoveryChanged = listener;
      return () => undefined;
    });

    renderHub({ current: '' });
    await waitFor(() => expect(acpGetLiveVoiceAvailability).toHaveBeenCalledTimes(1));

    act(() => recoveryChanged?.(true));
    act(() => recoveryChanged?.(false));

    await waitFor(() => {
      expect(acpGetLiveVoiceAvailability).toHaveBeenCalledTimes(2);
      expect(captured.chatInput?.liveVoice?.availability).toEqual(available);
    });
  });

  it('returns to the session with the active Live voice interaction', async () => {
    const setView = vi.fn();
    liveVoice.activeSessionId = 'session-with-live-voice';
    renderHub({ current: '' }, setView);

    await act(async () => captured.chatInput?.liveVoice?.start?.());

    expect(setView).toHaveBeenCalledWith('pair', {
      resumeSessionId: 'session-with-live-voice',
    });
    expect(createSession).not.toHaveBeenCalled();
  });

  it('starts a chat with no extensions when the user cleared the picker', async () => {
    vi.mocked(createSession).mockResolvedValue({ id: 'session-1' } as Session);
    renderHub({ current: '' });

    // Touching the picker is what turns "not specified" into a real choice, and
    // clearing it is the case the composer already promises in a toast.
    await act(async () => {
      captured.chatInput?.onNextChatExtensionDraftChange?.({ selectedNames: new Set() });
    });
    await submit();

    expect(createSession).toHaveBeenCalledWith('/tmp/goose', { extensionConfigs: [] });
  });

  it('leaves the set unspecified when the picker was never touched', async () => {
    vi.mocked(createSession).mockResolvedValue({ id: 'session-1' } as Session);
    renderHub({ current: '' });

    await submit();

    expect(createSession).toHaveBeenCalledWith('/tmp/goose', { allExtensions: [] });
  });

  it('hands the draft to the input', () => {
    const draftRef = { current: DRAFT };
    renderHub(draftRef);

    expect(captured.chatInput?.draftRef).toBe(draftRef);
  });

  it('focuses the message box on New Chat (Cmd-T) while already on the Hub, keeping the draft', async () => {
    const draftRef = { current: DRAFT };
    renderHub(draftRef);
    const input = screen.getByTestId('chat-input');
    await waitFor(() => expect(document.activeElement).toBe(input));
    input.blur();
    expect(document.activeElement).not.toBe(input);

    const newChat = vi
      .mocked(window.electron.on)
      .mock.calls.find(([channel]) => channel === 'new-chat')?.[1];
    expect(newChat).toBeDefined();
    act(() => newChat?.({} as IpcRendererEvent));

    expect(document.activeElement).toBe(input);
    expect(draftRef.current).toBe(DRAFT);
  });

  it('drops the draft once the chat starts', async () => {
    const session = pendingSession();
    const draftRef = { current: DRAFT };
    renderHub(draftRef);

    await submit();
    await act(async () => session.started?.());

    expect(draftRef.current).toBe('');
  });

  it('keeps the draft when the chat fails to start', async () => {
    const session = pendingSession();
    const draftRef = { current: DRAFT };
    renderHub(draftRef);

    await submit();
    await act(async () => session.failed?.());

    expect(draftRef.current).toBe(DRAFT);
  });

  // The input stays editable while the session is being created, so what is in the
  // draft when creation ends is not necessarily what was submitted.
  it('keeps text typed while the chat was starting', async () => {
    const session = pendingSession();
    const draftRef = { current: DRAFT };
    renderHub(draftRef);

    await submit();
    draftRef.current = TYPED_WHILE_STARTING;
    await act(async () => session.started?.());

    expect(draftRef.current).toBe(TYPED_WHILE_STARTING);
  });

  it('keeps text typed while a failing chat was starting', async () => {
    const session = pendingSession();
    const draftRef = { current: DRAFT };
    renderHub(draftRef);

    await submit();
    draftRef.current = TYPED_WHILE_STARTING;
    await act(async () => session.failed?.());

    expect(draftRef.current).toBe(TYPED_WHILE_STARTING);
  });

  it('leaves the draft empty when the input was cleared while the chat was starting', async () => {
    const session = pendingSession();
    const draftRef = { current: DRAFT };
    renderHub(draftRef);

    await submit();
    draftRef.current = '';
    await act(async () => session.failed?.());

    expect(draftRef.current).toBe('');
  });

  it('starts a chat with its web pane open and empty, so the user can browse without a prompt', async () => {
    const setView = vi.fn();
    vi.mocked(createSession).mockResolvedValue({ id: 'session-1' } as Session);
    const added = vi.fn();
    window.addEventListener('add-active-session', added);
    renderHub({ current: '' }, setView);

    await act(async () => fireEvent.click(screen.getByTestId('web-pane-open')));

    expect(openBlankWebPane).toHaveBeenCalledWith('session-1');
    expect(added).toHaveBeenCalled();
    expect(setView).toHaveBeenCalledWith('pair', {
      disableAnimation: true,
      resumeSessionId: 'session-1',
    });
    window.removeEventListener('add-active-session', added);
  });
});
