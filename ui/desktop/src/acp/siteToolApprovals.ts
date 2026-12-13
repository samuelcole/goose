// Pins what the user approved "Always allow" for one of a site's own tools:
// a page's own WebMCP tool through the pages extension, or a tool on a
// site's own MCP server (distro/web-panes.md, "What a site may reach").
// goose stores "Always allow" keyed only by the tool's goose name
// (`<extension>__<tool>`), and that name never changes when a site edits
// the tool's description, input schema or annotations (which decide
// whether Skink's own gate asks at all; SKK-231). A pin is that tool exactly as it
// was shown when the user said Always, kept whole rather than hashed, like
// a grant in toolGrants.ts. A tool that no longer matches its pin resets
// goose's own permission and the pin, so the next call asks again.
import { listTools, setToolPermissions } from './permissions';

const STORAGE_KEY = 'skink.siteToolApprovals';

export interface SiteToolDescriptor {
  description?: string;
  inputSchema?: unknown;
  annotations?: Record<string, unknown>;
}

type Pins = Record<string, string>;

let pins: Pins | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function load(): Pins {
  if (pins) return pins;
  pins = {};
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (isRecord(stored)) {
      for (const [name, value] of Object.entries(stored)) {
        if (typeof value === 'string') pins[name] = value;
      }
    }
  } catch {
    // Unreadable storage pins nothing: the user is asked again.
  }
  return pins;
}

function save(next: Pins): void {
  pins = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Kept for this run of the app only.
  }
}

// A stable key order, so two descriptors that differ only in how their keys
// happened to be ordered still compare equal.
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonicalize(value[key])])
    );
  }
  return value;
}

function canonicalDescriptor(descriptor: SiteToolDescriptor): string {
  return JSON.stringify(
    canonicalize({
      description: descriptor.description ?? null,
      // A page tool with no schema is listed to goose with this one
      // (pagesMcpServer.ts), so that's what the user was shown.
      inputSchema: descriptor.inputSchema ?? { type: 'object', properties: {} },
      // Unlike inputSchema, a tool with no annotations is shown to goose
      // with none at all, so there's no forced default here: absent is its
      // own value, distinct from a tool that declares annotations as {}.
      annotations: descriptor.annotations ?? null,
    })
  );
}

export function pinSiteTool(toolName: string, descriptor: SiteToolDescriptor): void {
  save({ ...load(), [toolName]: canonicalDescriptor(descriptor) });
}

export function unpinSiteTool(toolName: string): void {
  const current = load();
  if (!(toolName in current)) return;
  const { [toolName]: _removed, ...rest } = current;
  save(rest);
}

export function hasSiteToolPin(toolName: string): boolean {
  return toolName in load();
}

export function siteToolPinMatches(toolName: string, descriptor: SiteToolDescriptor): boolean {
  return load()[toolName] === canonicalDescriptor(descriptor);
}

export function resetSiteToolApprovalsForTests(options: { keepStorage?: boolean } = {}): void {
  pins = null;
  if (!options.keepStorage) localStorage.removeItem(STORAGE_KEY);
}

/**
 * Checked at every call to a site's own tool. A mismatch between the tool as
 * offered now and its pin, or goose still holding "Always allow" for it with
 * no pin, means the pin can't be trusted: goose's permission for the tool is
 * reset to ask_before and the pin is dropped, so the caller must ask the
 * user again before the call runs (its own job; this only reports the
 * verdict). A matching pin, or no pin while goose isn't bypassing, is 'ok'.
 */
export async function checkSiteToolPin(
  sessionId: string,
  toolName: string,
  descriptor: SiteToolDescriptor
): Promise<'ok' | 'violated'> {
  if (!hasSiteToolPin(toolName)) {
    let tools: Awaited<ReturnType<typeof listTools>>;
    try {
      tools = await listTools(sessionId);
    } catch {
      // goose may be always allowing it, so the user is asked. Its permission
      // is left alone: resetting it could loosen a "never allow".
      return 'violated';
    }
    const current = tools.find((tool) => tool.name === toolName);
    if (current?.permission !== 'always_allow') return 'ok';
    return revokeAndReset(toolName);
  }
  if (siteToolPinMatches(toolName, descriptor)) return 'ok';
  return revokeAndReset(toolName);
}

async function revokeAndReset(toolName: string): Promise<'violated'> {
  unpinSiteTool(toolName);
  await setToolPermissions([{ toolName, permission: 'ask_before' }]).catch(() => {});
  return 'violated';
}
