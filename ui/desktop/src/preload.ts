import Electron, { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { AcpConnectionInfo } from './gooseServeLeaseRegistry';
import { Recipe } from './recipe';
import type { GooseApp } from './types/apps';
import type { StartRecipePayload } from './types/recipeDeepLink';
import type {
  WebPageReading,
  AgentReply,
  WebPaneEvent,
  WebPaneToolResult,
  PassageResult,
  WebPaneSnapshot,
  ActRequest,
  ActResult,
  DescribedTarget,
} from './webPaneMain';
import type { GateAnswer, GateRequest, RelayToolInfo } from './siteRelay';
import type { SiteToolOutcome, SiteToolRunRequest } from './siteToolsMain';
import type { SiteRequestRecord } from './siteToolsNet';
import type { PagesIpcResult, PagesIpcTool } from './acp/pagesIpc';
import type { Settings, SettingKey } from './utils/settings';
import { defaultSettings } from './utils/settings';
import type { OpenExternalUrlResult } from './utils/urlSecurity';
import type {
  ConversationReference,
  MapChangeSource,
  MemoryBridge,
  MemoryModelRequest,
  SiteToolRecord,
} from './skink/memory/types';
import type { DisclosureIpcBridge } from './skink/memory/disclosureGuard';
import type { OtariIpcBridge } from './skink/otari/otariMain';
import type { WebSearchIpcBridge } from './skink/search/searchMain';
import type { WebSearchRequest } from './skink/search/otariSearch';
import type { LocalModelsMachineInfo } from './skink/localModels/localModelsMain';

// Mapping from settings keys to their old localStorage keys for lazy migration
const localStorageKeyMap: Partial<Record<SettingKey, string>> = {
  theme: 'theme',
  useSystemTheme: 'use_system_theme',
  responseStyle: 'response_style',
  showPricing: 'show_pricing',
  seenAnnouncementIds: 'seenAnnouncementIds',
};

// Parse localStorage value based on the setting key
function parseLocalStorageValue<K extends SettingKey>(
  key: K,
  rawValue: string
): Settings[K] | null {
  try {
    switch (key) {
      case 'theme':
        return (rawValue === 'dark' || rawValue === 'light' ? rawValue : null) as Settings[K];
      case 'useSystemTheme':
        return (rawValue === 'true') as unknown as Settings[K];
      case 'responseStyle':
        return rawValue as Settings[K];
      case 'showPricing':
        return (rawValue === 'true') as unknown as Settings[K];
      case 'seenAnnouncementIds':
        return JSON.parse(rawValue) as Settings[K];
      default:
        return null;
    }
  } catch {
    return null;
  }
}

interface NotificationData {
  title: string;
  body: string;
}

interface MessageBoxOptions {
  type?: 'none' | 'info' | 'error' | 'question' | 'warning';
  buttons?: string[];
  defaultId?: number;
  title?: string;
  message: string;
  detail?: string;
}

interface MessageBoxResponse {
  response: number;
  checkboxChecked?: boolean;
}

interface SaveDialogOptions {
  title?: string;
  defaultPath?: string;
  buttonLabel?: string;
  filters?: Array<{ name: string; extensions: string[] }>;
  message?: string;
  nameFieldLabel?: string;
  showsTagField?: boolean;
}

interface SaveDialogResponse {
  canceled: boolean;
  filePath?: string;
}

interface FileResponse {
  file: string;
  filePath: string;
  error: string | null;
  found: boolean;
}

const config = JSON.parse(process.argv.find((arg) => arg.startsWith('{')) || '{}');

interface UpdaterEvent {
  event: string;
  data?: unknown;
}

export interface CreateChatWindowOptions {
  query?: string;
  dir?: string;
  version?: string;
  resumeSessionId?: string;
  viewType?: string;
  recipeId?: string;
}

// Define the API types in a single place
type ElectronAPI = {
  platform: string;
  arch: string;
  reactReady: () => void;
  getConfig: () => Record<string, unknown>;
  hideWindow: () => void;
  directoryChooser: () => Promise<Electron.OpenDialogReturnValue>;
  createChatWindow: (options?: CreateChatWindowOptions) => void;
  logInfo: (txt: string) => void;
  showNotification: (data: NotificationData) => void;
  showMessageBox: (options: MessageBoxOptions) => Promise<MessageBoxResponse>;
  showSaveDialog: (options: SaveDialogOptions) => Promise<SaveDialogResponse>;
  reloadApp: () => void;
  checkForOllama: () => Promise<boolean>;
  selectFileOrDirectory: (defaultPath?: string) => Promise<string | null>;
  selectImportSessionFile: () => Promise<{
    filePath: string;
    contents: string;
    error?: string;
  } | null>;
  getBinaryPath: (binaryName: string) => Promise<string>;
  selectRecipeFile: () => Promise<FileResponse | null>;
  readGoosehints: () => Promise<FileResponse>;
  writeGoosehints: (content: string) => Promise<boolean>;
  writeFile: (directory: string, content: string) => Promise<boolean>;
  ensureDirectory: (dirPath: string) => Promise<boolean>;
  listFiles: (dirPath: string, extension?: string) => Promise<string[]>;
  getAllowedExtensions: () => Promise<string[] | null>;
  getPathForFile: (file: File) => string;
  setMenuBarIcon: (show: boolean) => Promise<boolean>;
  getMenuBarIconState: () => Promise<boolean>;
  setDockIcon: (show: boolean) => Promise<boolean>;
  getDockIconState: () => Promise<boolean>;
  getSetting: <K extends SettingKey>(key: K) => Promise<Settings[K]>;
  setSetting: <K extends SettingKey>(key: K, value: Settings[K]) => Promise<void>;
  getSecretKey: () => Promise<string | null>;
  getAcpUrl: () => Promise<string | null>;
  getAcpConnectionInfo: () => Promise<AcpConnectionInfo | null>;
  setWakelock: (enable: boolean) => Promise<boolean>;
  getWakelockState: () => Promise<boolean>;
  setSpellcheck: (enable: boolean) => Promise<boolean>;
  getSpellcheckState: () => Promise<boolean>;
  openNotificationsSettings: () => Promise<boolean>;
  isAnyWindowFocused: () => Promise<boolean>;
  getIsFullScreen: () => Promise<boolean>;
  on: (
    channel: string,
    callback: (event: Electron.IpcRendererEvent, ...args: unknown[]) => void
  ) => () => void;
  emit: (channel: string, ...args: unknown[]) => void;
  broadcastThemeChange: (themeData: {
    mode: string;
    useSystemTheme: boolean;
    theme: string;
    tokensUpdated?: boolean;
  }) => void;
  openExternal: (url: string) => Promise<OpenExternalUrlResult>;
  webPane: {
    open: (
      sessionId: string,
      guestId: number,
      url: string,
      options?: { by: 'app' }
    ) => Promise<{ url: string; title: string; status?: number; shown?: false }>;
    go: (
      sessionId: string,
      guestId: number,
      url: string
    ) => Promise<{ url: string; title: string; status?: number }>;
    close: (sessionId: string) => Promise<void>;
    read: (sessionId: string, limit: number) => Promise<WebPageReading | null>;
    snapshot: (sessionId: string, limit: number) => Promise<WebPaneSnapshot | null>;
    navigation: (sessionId: string) => Promise<{ url: string; text: string } | null>;
    signedIn: (origin: string) => Promise<boolean>;
    point: (
      sessionId: string,
      target: { ref: string } | { text: string },
      origin: string
    ) => Promise<PassageResult | null>;
    targets: (sessionId: string, refs: string[]) => Promise<Array<DescribedTarget | null> | null>;
    act: (sessionId: string, origin: string, request: ActRequest) => Promise<ActResult | null>;
    navigate: (sessionId: string, action: 'back' | 'forward' | 'reload') => Promise<void>;
    callTool: (
      sessionId: string,
      documentId: string,
      callId: string,
      name: string,
      args: Record<string, unknown>
    ) => Promise<WebPaneToolResult>;
    cancelTool: (sessionId: string, callId: string) => Promise<void>;
    // The chat's answer to a page's window.agent request (see webPaneMain.ts).
    agentAnswer: (sessionId: string, requestId: string, answer: AgentReply) => Promise<void>;
    onEvent: (callback: (event: WebPaneEvent) => void) => () => void;
  };
  // A site's own guide for agents, fetched by main (src/agentGuideMain.ts).
  agentMaps: {
    fetchGuide: (origin: string) => Promise<string | null>;
    fetchLlmsTxt: (origin: string) => Promise<string | null>;
    fetchGuidePage: (origin: string, url: string) => Promise<string | null>;
  };
  // The agent's own site tools, run by main (src/siteToolsMain.ts).
  siteTools: {
    run: (
      sessionId: string,
      callId: string,
      request: SiteToolRunRequest
    ) => Promise<SiteToolOutcome>;
    cancel: (sessionId: string, callId: string) => Promise<void>;
    onRequest: (
      callback: (sessionId: string, callId: string, entry: SiteRequestRecord) => void
    ) => () => void;
  };
  // goose reaches a site's own MCP server only through this relay, which
  // forwards without goose's session context (see src/siteRelay.ts).
  siteRelay: {
    open: (
      sessionId: string,
      url: string,
      tools?: string[] | null
    ) => Promise<{ url: string; token: string }>;
    close: (sessionId: string) => Promise<void>;
    // Whether a saved site server's address is a relay open in this run, in any window.
    isOpen: (url: string) => Promise<boolean>;
    // The level gate for a site server's calls (acp/siteServerGate.ts).
    onGate: (handler: (request: GateRequest) => Promise<GateAnswer>) => () => void;
    onGateWithdraw: (handler: (requestId: string) => void) => () => void;
    // A site server tool's last-remembered info, for pinning one at "Always
    // allow" outside a call (acp/permissionRequests.ts, acp/siteToolApprovals.ts).
    getToolInfo: (sessionId: string, toolName: string) => Promise<RelayToolInfo | undefined>;
  };
  // The "pages" MCP server goose attaches to a session (see src/pagesMcpServer.ts):
  // the renderer is the source of truth for a session's tool list and runs its
  // calls; main only hosts the MCP transport and forwards by name.
  pages: {
    attach: (sessionId: string) => Promise<{ url: string; token: string }>;
    setTools: (sessionId: string, tools: PagesIpcTool[]) => Promise<void>;
    onCall: (
      handler: (
        sessionId: string,
        callId: string,
        name: string,
        args: Record<string, unknown>,
        binding: string
      ) => Promise<PagesIpcResult>
    ) => () => void;
    onCancel: (handler: (sessionId: string, callId: string) => void) => () => void;
  };
  // Skink's memory bridge (distro/memory/CONTRACT.md, src/skink/memory/memoryHost.ts):
  // main hosts the memory server and builds provenance; the renderer only
  // ever passes a session ID and plain text. Widened with DisclosureIpcBridge
  // (disclosureGuard.ts) for the "recall never goes to a page" receipt flag,
  // which never needs recalled text to reach the renderer at all.
  memory: MemoryBridge & DisclosureIpcBridge;
  // The agent's own memory endpoint (src/skink/memory/memoryAgentServer.ts):
  // main hosts this session's recall-only MCP server and hands back its URL
  // and bearer token; the renderer can only ever ask for its own session's.
  memoryAgent: {
    attach: (sessionId: string) => Promise<{ url: string; token: string }>;
  };
  // Connecting to an Otari gateway (src/skink/otari/otariMain.ts).
  otari: OtariIpcBridge;
  // The agent's web search, through the saved Otari (src/skink/search/).
  search: WebSearchIpcBridge;
  // Machine info and an Ollama check for onboarding's local model
  // suggestion (src/skink/localModels/localModelsMain.ts).
  localModels: {
    machineInfo: () => Promise<LocalModelsMachineInfo>;
    ollamaModels: () => Promise<string[]>;
  };
  // A local model's reply for background work on what Skink noticed
  // (src/skink/ambient/ambientMain.ts): '' means silence.
  ambient: {
    complete: (task: 'judge' | 'reflect' | 'summarize', prompt: string) => Promise<string>;
  };
  // Update-related functions
  getVersion: () => string;
  checkForUpdates: () => Promise<{ updateInfo: unknown; error: string | null }>;
  downloadUpdate: () => Promise<{ success: boolean; error: string | null }>;
  installUpdate: () => Promise<{ success: boolean; error: string | null }>;
  restartApp: () => void;
  onUpdaterEvent: (callback: (event: UpdaterEvent) => void) => void;
  getUpdateState: () => Promise<{ updateAvailable: boolean; latestVersion?: string } | null>;
  isUsingGitHubFallback: () => Promise<boolean>;
  getAutoDownloadDisabled: () => Promise<boolean>;
  // Recipe warning functions
  onStartRecipe: (callback: (payload: StartRecipePayload) => void) => () => void;
  onOpenWebLink: (callback: (url: string) => void) => () => void;
  defaultBrowser: {
    get: () => Promise<{ isDefault: boolean; canBeDefault: boolean }>;
    set: () => Promise<void>;
  };
  closeWindow: () => void;
  hasAcceptedRecipeBefore: (recipe: Recipe) => Promise<boolean>;
  recordRecipeHash: (recipe: Recipe) => Promise<boolean>;
  openDirectoryInExplorer: (directoryPath: string) => Promise<boolean>;
  launchApp: (app: GooseApp) => Promise<void>;
  refreshApp: (app: GooseApp) => Promise<void>;
  closeApp: (appName: string) => Promise<void>;
  addRecentDir: (dir: string) => Promise<boolean>;
  listRecentDirs: () => Promise<string[]>;
  listGitWorktreeDirs: (dir: string) => Promise<string[]>;
  getGitBranchInfo: (dir: string) => Promise<{ branch: string } | null>;
  listGitBranches: (dir: string) => Promise<string[]>;
  switchGitBranch: (dir: string, branch: string) => Promise<{ success: boolean; error?: string }>;
};

type AppConfigAPI = {
  get: (key: string) => unknown;
  getAll: () => Record<string, unknown>;
};

const electronAPI: ElectronAPI = {
  platform: process.platform,
  arch: process.arch,
  reactReady: () => ipcRenderer.send('react-ready'),
  getConfig: () => {
    if (!config || Object.keys(config).length === 0) {
      console.warn(
        'No config provided by main process. This may indicate an initialization issue.'
      );
    }
    return config;
  },
  hideWindow: () => ipcRenderer.send('hide-window'),
  directoryChooser: () => ipcRenderer.invoke('directory-chooser'),
  createChatWindow: (options?: CreateChatWindowOptions) =>
    ipcRenderer.send('create-chat-window', options || {}),
  logInfo: (txt: string) => ipcRenderer.send('logInfo', txt),
  showNotification: (data: NotificationData) => ipcRenderer.send('notify', data),
  showMessageBox: (options: MessageBoxOptions) => ipcRenderer.invoke('show-message-box', options),
  showSaveDialog: (options: SaveDialogOptions) => ipcRenderer.invoke('show-save-dialog', options),
  reloadApp: () => ipcRenderer.send('reload-app'),
  checkForOllama: () => ipcRenderer.invoke('check-ollama'),

  selectFileOrDirectory: (defaultPath?: string) =>
    ipcRenderer.invoke('select-file-or-directory', defaultPath),
  selectImportSessionFile: () => ipcRenderer.invoke('select-import-session-file'),
  getBinaryPath: (binaryName: string) => ipcRenderer.invoke('get-binary-path', binaryName),
  selectRecipeFile: () => ipcRenderer.invoke('select-recipe-file'),
  readGoosehints: () => ipcRenderer.invoke('read-goosehints'),
  writeGoosehints: (content: string) => ipcRenderer.invoke('write-goosehints', content),
  writeFile: (filePath: string, content: string) =>
    ipcRenderer.invoke('write-file', filePath, content),
  ensureDirectory: (dirPath: string) => ipcRenderer.invoke('ensure-directory', dirPath),
  listFiles: (dirPath: string, extension?: string) =>
    ipcRenderer.invoke('list-files', dirPath, extension),
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  getAllowedExtensions: () => ipcRenderer.invoke('get-allowed-extensions'),
  setMenuBarIcon: (show: boolean) => ipcRenderer.invoke('set-menu-bar-icon', show),
  getMenuBarIconState: () => ipcRenderer.invoke('get-menu-bar-icon-state'),
  setDockIcon: (show: boolean) => ipcRenderer.invoke('set-dock-icon', show),
  getDockIconState: () => ipcRenderer.invoke('get-dock-icon-state'),
  getSetting: async <K extends SettingKey>(key: K): Promise<Settings[K]> => {
    try {
      // Check for localStorage value first (lazy migration)
      const localStorageKey = localStorageKeyMap[key];
      if (localStorageKey) {
        const rawValue = localStorage.getItem(localStorageKey);
        if (rawValue !== null) {
          const parsed = parseLocalStorageValue(key, rawValue);
          if (parsed !== null) {
            return parsed;
          }
        }
      }
      return await ipcRenderer.invoke('get-setting', key);
    } catch (error) {
      console.error(`Failed to get setting '${key}', using default`, error);
      return defaultSettings[key];
    }
  },
  setSetting: async <K extends SettingKey>(key: K, value: Settings[K]): Promise<void> => {
    // Clear any localStorage version when writing
    const localStorageKey = localStorageKeyMap[key];
    if (localStorageKey) {
      localStorage.removeItem(localStorageKey);
    }
    return ipcRenderer.invoke('set-setting', key, value);
  },
  getSecretKey: () => ipcRenderer.invoke('get-secret-key'),
  getAcpUrl: () => ipcRenderer.invoke('get-acp-url'),
  getAcpConnectionInfo: () => ipcRenderer.invoke('get-acp-connection-info'),
  setWakelock: (enable: boolean) => ipcRenderer.invoke('set-wakelock', enable),
  getWakelockState: () => ipcRenderer.invoke('get-wakelock-state'),
  setSpellcheck: (enable: boolean) => ipcRenderer.invoke('set-spellcheck', enable),
  getSpellcheckState: () => ipcRenderer.invoke('get-spellcheck-state'),
  openNotificationsSettings: () => ipcRenderer.invoke('open-notifications-settings'),
  isAnyWindowFocused: () => ipcRenderer.invoke('is-any-window-focused'),
  getIsFullScreen: () => ipcRenderer.invoke('get-is-fullscreen'),
  on: (
    channel: string,
    callback: (event: Electron.IpcRendererEvent, ...args: unknown[]) => void
  ) => {
    const listener: typeof callback = (event, ...args) => callback(event, ...args);
    ipcRenderer.on(channel, listener);
    return () => {
      ipcRenderer.removeListener(channel, listener);
    };
  },
  emit: (channel: string, ...args: unknown[]) => {
    ipcRenderer.emit(channel, ...args);
  },
  broadcastThemeChange: (themeData: {
    mode: string;
    useSystemTheme: boolean;
    theme: string;
    tokensUpdated?: boolean;
  }) => {
    ipcRenderer.send('broadcast-theme-change', themeData);
  },
  openExternal: (url: string): Promise<OpenExternalUrlResult> => {
    return ipcRenderer.invoke('open-external', url);
  },
  webPane: {
    open: (sessionId, guestId, url, options) =>
      ipcRenderer.invoke('web-pane:open', sessionId, guestId, url, options),
    go: (sessionId, guestId, url) => ipcRenderer.invoke('web-pane:go', sessionId, guestId, url),
    close: (sessionId) => ipcRenderer.invoke('web-pane:close', sessionId),
    read: (sessionId, limit) => ipcRenderer.invoke('web-pane:read', sessionId, limit),
    snapshot: (sessionId, limit) => ipcRenderer.invoke('web-pane:snapshot', sessionId, limit),
    navigation: (sessionId) => ipcRenderer.invoke('web-pane:navigation', sessionId),
    signedIn: (origin) => ipcRenderer.invoke('web-pane:signed-in', origin),
    point: (sessionId, target, origin) =>
      ipcRenderer.invoke('web-pane:point', sessionId, target, origin),
    targets: (sessionId, refs) => ipcRenderer.invoke('web-pane:targets', sessionId, refs),
    act: (sessionId, origin, request) =>
      ipcRenderer.invoke('web-pane:act', sessionId, origin, request),
    navigate: (sessionId, action) => ipcRenderer.invoke('web-pane:navigate', sessionId, action),
    callTool: (sessionId, documentId, callId, name, args) =>
      ipcRenderer.invoke('web-pane:call-tool', sessionId, documentId, callId, name, args),
    cancelTool: (sessionId, callId) =>
      ipcRenderer.invoke('web-pane:cancel-tool', sessionId, callId),
    agentAnswer: (sessionId, requestId, answer) =>
      ipcRenderer.invoke('web-pane:agent-answer', sessionId, requestId, answer),
    onEvent: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, data: WebPaneEvent) => callback(data);
      ipcRenderer.on('web-pane:event', listener);
      return () => {
        ipcRenderer.removeListener('web-pane:event', listener);
      };
    },
  },
  agentMaps: {
    fetchGuide: (origin) => ipcRenderer.invoke('agent-maps:fetch-guide', origin),
    fetchLlmsTxt: (origin) => ipcRenderer.invoke('agent-maps:fetch-llms-txt', origin),
    fetchGuidePage: (origin, url) => ipcRenderer.invoke('agent-maps:fetch-guide-page', origin, url),
  },
  siteTools: {
    run: (sessionId, callId, request) =>
      ipcRenderer.invoke('site-tools:run', sessionId, callId, request),
    cancel: (sessionId, callId) => ipcRenderer.invoke('site-tools:cancel', sessionId, callId),
    onRequest: (callback) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        sessionId: string,
        callId: string,
        entry: SiteRequestRecord
      ) => callback(sessionId, callId, entry);
      ipcRenderer.on('site-tools:request', listener);
      return () => {
        ipcRenderer.removeListener('site-tools:request', listener);
      };
    },
  },
  siteRelay: {
    open: (sessionId, url, tools) =>
      ipcRenderer.invoke('site-relay:open', sessionId, url, tools ?? null),
    close: (sessionId) => ipcRenderer.invoke('site-relay:close', sessionId),
    isOpen: (url) => ipcRenderer.invoke('site-relay:is-open', url),
    onGate: (handler) => {
      const listener = (_event: Electron.IpcRendererEvent, request: GateRequest) => {
        void handler(request).then((answer) =>
          ipcRenderer.send('site-relay:gate-answer', request.requestId, answer)
        );
      };
      ipcRenderer.on('site-relay:gate', listener);
      return () => {
        ipcRenderer.removeListener('site-relay:gate', listener);
      };
    },
    onGateWithdraw: (handler) => {
      const listener = (_event: Electron.IpcRendererEvent, requestId: string) => handler(requestId);
      ipcRenderer.on('site-relay:gate-withdraw', listener);
      return () => {
        ipcRenderer.removeListener('site-relay:gate-withdraw', listener);
      };
    },
    getToolInfo: (sessionId, toolName) =>
      ipcRenderer.invoke('site-relay:tool-info', sessionId, toolName),
  },
  pages: {
    attach: (sessionId) => ipcRenderer.invoke('pages:attach', sessionId),
    setTools: (sessionId, tools) => ipcRenderer.invoke('pages:set-tools', sessionId, tools),
    onCall: (handler) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: {
          sessionId: string;
          callId: string;
          name: string;
          args: Record<string, unknown>;
          binding: string;
        }
      ) => {
        void handler(
          payload.sessionId,
          payload.callId,
          payload.name,
          payload.args,
          payload.binding
        ).then((result) =>
          ipcRenderer.send('pages:call-result', payload.sessionId, payload.callId, result)
        );
      };
      ipcRenderer.on('pages:call', listener);
      return () => {
        ipcRenderer.removeListener('pages:call', listener);
      };
    },
    onCancel: (handler) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: { sessionId: string; callId: string }
      ) => handler(payload.sessionId, payload.callId);
      ipcRenderer.on('pages:cancel', listener);
      return () => {
        ipcRenderer.removeListener('pages:cancel', listener);
      };
    },
  },
  memory: {
    getSettings: () => ipcRenderer.invoke('skink-memory:get-settings'),
    getState: () => ipcRenderer.invoke('skink-memory:get-state'),
    retryInstall: () => ipcRenderer.invoke('skink-memory:retry-install'),
    recallForTurn: (sessionId: string, text: string) =>
      ipcRenderer.invoke('skink-memory:recall-for-turn', sessionId, text),
    retainUserTurn: (sessionId: string, text: string) =>
      ipcRenderer.invoke('skink-memory:retain-user-turn', sessionId, text),
    retainObserved: (sessionId: string, site: string, text: string) =>
      ipcRenderer.invoke('skink-memory:retain-observed', sessionId, site, text),
    retainInferred: (sessionId: string, site: string, text: string) =>
      ipcRenderer.invoke('skink-memory:retain-inferred', sessionId, site, text),
    retainConversation: (at: string, conversation: ConversationReference, text: string) =>
      ipcRenderer.invoke('skink-memory:retain-conversation', at, conversation, text),
    containsRecalled: (sessionId: string, text: string) =>
      ipcRenderer.invoke('skink-memory:contains-recalled', sessionId, text),
    noteTyped: (sessionId: string, text: string) =>
      ipcRenderer.invoke('skink-memory:note-typed', sessionId, text),
    listMaps: () => ipcRenderer.invoke('skink-memory:list-maps'),
    putMap: (sessionId: string, origin: string, body: unknown, source: MapChangeSource) =>
      ipcRenderer.invoke('skink-memory:put-map', sessionId, origin, body, source),
    deleteMap: (origin: string) => ipcRenderer.invoke('skink-memory:delete-map', origin),
    getSiteTool: (origin: string, name: string) =>
      ipcRenderer.invoke('skink-memory:get-site-tool', origin, name),
    putSiteTool: (sessionId: string, origin: string, name: string, body: SiteToolRecord) =>
      ipcRenderer.invoke('skink-memory:put-site-tool', sessionId, origin, name, body),
    deleteSiteTool: (origin: string, name: string) =>
      ipcRenderer.invoke('skink-memory:delete-site-tool', origin, name),
    onModelRequest: (handler) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: { id: string; request: MemoryModelRequest }
      ) => {
        handler(payload.request).then(
          (text) => ipcRenderer.send('skink-memory:model-result', payload.id, { text }),
          (error: unknown) =>
            ipcRenderer.send('skink-memory:model-result', payload.id, {
              error: error instanceof Error ? error.message : 'The model could not answer.',
            })
        );
      };
      ipcRenderer.on('skink-memory:model-request', listener);
      return () => {
        ipcRenderer.removeListener('skink-memory:model-request', listener);
      };
    },
  },
  memoryAgent: {
    attach: (sessionId: string) => ipcRenderer.invoke('memory-agent:attach', sessionId),
  },
  otari: {
    check: (address: string, clientId: string) =>
      ipcRenderer.invoke('skink-otari:check', address, clientId),
    connect: (address: string, clientId: string) =>
      ipcRenderer.invoke('skink-otari:connect', address, clientId),
    cancelConnect: () => ipcRenderer.invoke('skink-otari:cancel-connect'),
    listModels: (address: string, key: string) =>
      ipcRenderer.invoke('skink-otari:list-models', address, key),
    probeTools: (address: string, key: string, model: string) =>
      ipcRenderer.invoke('skink-otari:probe-tools', address, key, model),
    saved: (address: string, key: string, provider: string) =>
      ipcRenderer.invoke('skink-otari:saved', address, key, provider),
    keyInfo: (address: string) => ipcRenderer.invoke('skink-otari:key-info', address),
    openManage: (address: string) => ipcRenderer.invoke('skink-otari:open-manage', address),
    disconnect: (address: string) => ipcRenderer.invoke('skink-otari:disconnect', address),
  },
  search: {
    web: (request: WebSearchRequest) => ipcRenderer.invoke('skink-search:web', request),
  },
  localModels: {
    machineInfo: () => ipcRenderer.invoke('skink-local-models:machine-info'),
    ollamaModels: () => ipcRenderer.invoke('skink-local-models:ollama-models'),
  },
  ambient: {
    complete: (task: 'judge' | 'reflect' | 'summarize', prompt: string) =>
      ipcRenderer.invoke('skink-ambient:complete', task, prompt),
  },
  getVersion: (): string => {
    return config.GOOSE_VERSION || ipcRenderer.sendSync('get-app-version') || '';
  },
  checkForUpdates: (): Promise<{ updateInfo: unknown; error: string | null }> => {
    return ipcRenderer.invoke('check-for-updates');
  },
  downloadUpdate: (): Promise<{ success: boolean; error: string | null }> => {
    return ipcRenderer.invoke('download-update');
  },
  installUpdate: (): Promise<{ success: boolean; error: string | null }> => {
    return ipcRenderer.invoke('install-update');
  },
  restartApp: (): void => {
    ipcRenderer.send('restart-app');
  },
  onUpdaterEvent: (callback: (event: UpdaterEvent) => void): void => {
    ipcRenderer.on('updater-event', (_event, data) => callback(data));
  },
  getUpdateState: (): Promise<{ updateAvailable: boolean; latestVersion?: string } | null> => {
    return ipcRenderer.invoke('get-update-state');
  },
  isUsingGitHubFallback: (): Promise<boolean> => {
    return ipcRenderer.invoke('is-using-github-fallback');
  },
  getAutoDownloadDisabled: (): Promise<boolean> => {
    return ipcRenderer.invoke('get-auto-download-disabled');
  },
  onOpenWebLink: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, url: string) => callback(url);
    ipcRenderer.on('open-web-link', listener);
    return () => {
      ipcRenderer.off('open-web-link', listener);
    };
  },
  defaultBrowser: {
    get: () => ipcRenderer.invoke('default-browser:get'),
    set: () => ipcRenderer.invoke('default-browser:set'),
  },
  onStartRecipe: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: StartRecipePayload) => {
      callback(payload);
    };
    ipcRenderer.on('start-recipe', listener);
    return () => {
      ipcRenderer.off('start-recipe', listener);
    };
  },
  closeWindow: () => ipcRenderer.send('close-window'),
  hasAcceptedRecipeBefore: (recipe: Recipe) =>
    ipcRenderer.invoke('has-accepted-recipe-before', recipe),
  recordRecipeHash: (recipe: Recipe) => ipcRenderer.invoke('record-recipe-hash', recipe),
  openDirectoryInExplorer: (directoryPath: string) =>
    ipcRenderer.invoke('open-directory-in-explorer', directoryPath),
  launchApp: (app: GooseApp) => ipcRenderer.invoke('launch-app', app),
  refreshApp: (app: GooseApp) => ipcRenderer.invoke('refresh-app', app),
  closeApp: (appName: string) => ipcRenderer.invoke('close-app', appName),
  addRecentDir: (dir: string) => ipcRenderer.invoke('add-recent-dir', dir),
  listRecentDirs: () => ipcRenderer.invoke('list-recent-dirs'),
  listGitWorktreeDirs: (dir: string) => ipcRenderer.invoke('list-git-worktree-dirs', dir),
  getGitBranchInfo: (dir: string) => ipcRenderer.invoke('get-git-branch-info', dir),
  listGitBranches: (dir: string) => ipcRenderer.invoke('list-git-branches', dir),
  switchGitBranch: (dir: string, branch: string) =>
    ipcRenderer.invoke('switch-git-branch', dir, branch),
};

function getAppLocale(): unknown {
  try {
    return ipcRenderer.sendSync('get-app-locale') ?? config.GOOSE_LOCALE;
  } catch {
    return config.GOOSE_LOCALE;
  }
}

const appConfigAPI: AppConfigAPI = {
  get: (key: string) => (key === 'GOOSE_LOCALE' ? getAppLocale() : config[key]),
  getAll: () => ({ ...config, GOOSE_LOCALE: getAppLocale() }),
};

// Expose the APIs
contextBridge.exposeInMainWorld('electron', electronAPI);
contextBridge.exposeInMainWorld('appConfig', appConfigAPI);

// Type declaration for TypeScript
declare global {
  interface Window {
    electron: ElectronAPI;
    appConfig: AppConfigAPI;
  }
}
