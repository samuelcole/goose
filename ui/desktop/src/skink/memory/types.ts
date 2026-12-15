// The desktop app's side of the memory contract in distro/memory/CONTRACT.md.

// Exactly one memory system is active for a new chat. 'milamem' is Skink's
// memory (distro/memory); 'goose' is goose's built-in text-file memory
// extension, kept as the baseline to compare against.
export type MemoryBackend = 'milamem' | 'goose' | 'off';

export const DEFAULT_MEMORY_BACKEND: MemoryBackend = 'milamem';

// How Skink's memory reaches the agent when the backend is 'milamem'.
export type MemoryMode = 'turn' | 'tools' | 'both';

export const DEFAULT_MEMORY_MODE: MemoryMode = 'turn';

// 'import' marks memories loaded with the `skink-memory import` command.
// 'observed' and 'inferred' (SKK-57) are what the app learned from the
// user's own actions in the web pane, and the agent's own best guess about
// what that says about the user; both are app-set only, like 'user_turn'.
// 'conversation' (SKK-165) is what Skink heard in a conversation the user let
// it observe, naming the conversation and the transcript lines it came from.
/** Where in a conversation a memory was said: its transcript lines, first to last. */
export interface ConversationReference {
  id: string;
  title: string;
  lines: [number, number];
}

export interface MemoryProvenance {
  source: 'user_turn' | 'import' | 'observed' | 'inferred' | 'conversation';
  chat_id: string;
  at: string;
  site: string | null;
  fragment: null;
  conversation?: ConversationReference;
}

export interface RecalledMemory {
  content: string;
  provenance: MemoryProvenance;
  score?: number;
  // For a memory the model wrote from a message: that message, as the user
  // typed it. Present only when the agent's recall asked for it.
  source?: string;
}

export interface RecallLimits {
  timeoutMs: number;
  maxMemories: number;
  maxCharsPerMemory: number;
  maxTotalChars: number;
  // A memory scoring under this is left out. One without a score is kept.
  minScore?: number;
}

// Turn memory goes in front of every message you type, so it stays small.
export const TURN_RECALL_LIMITS = {
  timeoutMs: 2500,
  maxMemories: 5,
  maxCharsPerMemory: 1000,
  maxTotalChars: 4000,
  // Measured on facts the model wrote, with skink-memory's default embedder:
  // most messages that should recall a fact score it above 0.25, and most
  // that shouldn't have nothing that close (see memory.md).
  minScore: 0.25,
} as const satisfies RecallLimits;

// The agent's recall tool runs only when the agent asks, so it can return more.
export const AGENT_RECALL_LIMITS = {
  timeoutMs: 2500,
  defaultMemories: 5,
  maxMemories: 10,
  maxCharsPerMemory: 1000,
  maxTotalChars: 10000,
} as const satisfies RecallLimits & { defaultMemories: number };

export const RETAIN_MAX_CHARS = 4000;
export const RECALL_QUERY_MAX_CHARS = 1000;

// Who changed a site's agent map. The memory server refuses any other
// source from the app; 'import' belongs to its own import command.
export type MapChangeSource = 'app_learned' | 'agent_saved' | 'community' | 'user_edited';

export const MAP_CHANGE_SOURCES: readonly MapChangeSource[] = [
  'app_learned',
  'agent_saved',
  'community',
  'user_edited',
];

export interface MemorySettings {
  backend: MemoryBackend;
  mode: MemoryMode;
}

// Exposed on window.electron.memory by the preload script. Every call
// resolves; when memory is off, not ready or failing, recall gives [] and
// retain does nothing. Both are no-ops unless the backend is 'milamem'. The
// main process sets provenance from the session it is told about and its own
// clock.
export type MemoryServerStatus = 'idle' | 'disabled' | 'connecting' | 'ready' | 'unavailable';

// A packaged app installs its memory server when memory is first turned on
// (memoryRuntime.ts). Run from the repo, there's nothing to install.
export type MemoryInstallStep = 'python' | 'packages' | 'model';

export type MemoryInstallStatus =
  | { state: 'not-installed' }
  | { state: 'installing'; step: MemoryInstallStep }
  | { state: 'installed' }
  | { state: 'failed' };

/** One model call the memory server asks of the app (MCP sampling). */
export interface MemoryModelRequest {
  system?: string;
  messages: Array<{ role: 'user' | 'assistant'; text: string }>;
}

export interface MemoryState {
  enabled: boolean;
  server: MemoryServerStatus;
  install: MemoryInstallStatus | null;
}

export interface MemoryBridge {
  getSettings(): Promise<MemorySettings>;
  getState(): Promise<MemoryState>;
  retryInstall(): Promise<void>;
  recallForTurn(sessionId: string, text: string): Promise<RecalledMemory[]>;
  retainUserTurn(sessionId: string, text: string): Promise<void>;
  // Records text you typed, so the disclosure guard doesn't mistake it for memory.
  noteTyped(sessionId: string, text: string): Promise<void>;
  // SKK-57: what Skink observed in the web pane, and its own inferred guess
  // about what that says about the user. `site` is the episode's main
  // origin. No-op unless the backend is 'milamem', like retainUserTurn.
  retainObserved(sessionId: string, site: string, text: string): Promise<void>;
  retainInferred(sessionId: string, site: string, text: string): Promise<void>;
  // What was said in a conversation Skink heard, kept when memory is on.
  // The main process checks the conversation reference.
  retainConversation(at: string, conversation: ConversationReference, text: string): Promise<void>;
  // Agent maps, kept in the memory server beside memories. listMaps gives
  // null when there's no store to read (memory off, not ready yet, or a
  // server without map tools), so a caller never mistakes that for "no maps".
  listMaps(): Promise<Record<string, unknown> | null>;
  putMap(
    sessionId: string,
    origin: string,
    body: unknown,
    source: MapChangeSource
  ): Promise<boolean>;
  deleteMap(origin: string): Promise<boolean>;
  // The agent's own site tools: each one's code and input schema is its own
  // record, by site and name. getSiteTool gives null when there's none.
  getSiteTool(origin: string, name: string): Promise<SiteToolRecord | null>;
  putSiteTool(
    sessionId: string,
    origin: string,
    name: string,
    body: SiteToolRecord
  ): Promise<boolean>;
  deleteSiteTool(origin: string, name: string): Promise<boolean>;
  // Answers the memory server's model calls in this window (memoryModel.ts).
  onModelRequest(handler: (request: MemoryModelRequest) => Promise<string>): () => void;
}

export interface SiteToolRecord {
  code: string;
  inputSchema: Record<string, unknown>;
}
