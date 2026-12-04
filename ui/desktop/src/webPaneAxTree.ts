// Turns Chromium's accessibility tree (CDP Accessibility.getFullAXTree) into
// the short outline the agent reads with webpane_snapshot: roles and names the
// way a screen reader hears the page, with a ref on each element it might
// point at or, later, act on. Pure, so it's tested without Electron.

export interface AxValue {
  type: string;
  value?: unknown;
}

export interface AxNode {
  nodeId: string;
  ignored?: boolean;
  role?: AxValue;
  name?: AxValue;
  value?: AxValue;
  properties?: Array<{ name: string; value: AxValue }>;
  childIds?: string[];
  backendDOMNodeId?: number;
}

export interface AxRef {
  backendId: number;
  role: string;
  name: string;
  // The nearest heading above it, so the user can tell which of several
  // same-named buttons an action means.
  under?: string;
}

export interface AxOutline {
  text: string;
  refs: Map<string, AxRef>;
  truncated: boolean;
}

const MAX_NAME_CHARS = 200;
// Deeper than any real page; a page that nests further is cut off there
// rather than overflowing the stack.
const MAX_NESTING = 400;
// Wrappers that only group other things: their children are shown in their place.
const FLATTENED_ROLES = new Set(['generic', 'none', 'presentation', 'GenericContainer', 'Section']);
const SKIPPED_ROLES = new Set(['InlineTextBox', 'LineBreak']);
const TEXT_ROLES = new Set(['StaticText', 'text']);
const SHOWN_PROPERTIES = [
  'level',
  'checked',
  'pressed',
  'selected',
  'expanded',
  'disabled',
  'required',
  'invalid',
];

function quote(text: string): string {
  const clipped = text.length > MAX_NAME_CHARS ? `${text.slice(0, MAX_NAME_CHARS)}…` : text;
  return JSON.stringify(clipped.replace(/\s+/g, ' ').trim());
}

function stringOf(value: AxValue | undefined): string {
  return value && (typeof value.value === 'string' || typeof value.value === 'number')
    ? String(value.value)
    : '';
}

function states(node: AxNode): string {
  const shown: string[] = [];
  for (const key of SHOWN_PROPERTIES) {
    const property = node.properties?.find((p) => p.name === key);
    if (!property) continue;
    const value = property.value.value;
    if (value === true) shown.push(`[${key}]`);
    else if (value === false || value === 'false') {
      if (key === 'checked' || key === 'pressed' || key === 'expanded')
        shown.push(`[${key}=false]`);
    } else if (value !== undefined && value !== '') shown.push(`[${key}=${String(value)}]`);
  }
  return shown.map((s) => ` ${s}`).join('');
}

// Refs continue from firstRef so a ref from an earlier snapshot never names
// an element in a later one.
export function formatAxTree(nodes: AxNode[], limit: number, firstRef = 1): AxOutline {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const childIds = new Set(nodes.flatMap((node) => node.childIds ?? []));
  const roots = nodes.filter((node) => !childIds.has(node.nodeId));
  const lines: string[] = [];
  const refs = new Map<string, AxRef>();
  let length = 0;
  let truncated = false;
  let lastHeading: string | undefined;

  const emit = (
    line: string,
    target?: Omit<AxRef, 'backendId'> & { backendId?: number }
  ): boolean => {
    let full = line;
    let ref: string | undefined;
    const backendId = target?.backendId;
    if (backendId !== undefined) {
      ref = `e${firstRef + refs.size}`;
      full = `${line} [ref=${ref}]`;
    }
    const added = (lines.length > 0 ? 1 : 0) + full.length;
    if (length + added > limit) {
      truncated = true;
      return false;
    }
    lines.push(full);
    length += added;
    if (ref && target && backendId !== undefined) refs.set(ref, { ...target, backendId });
    return true;
  };

  const visit = (node: AxNode, depth: number, parentName: string, nesting = 0): boolean => {
    if (nesting > MAX_NESTING) {
      truncated = true;
      return false;
    }
    const role = stringOf(node.role);
    if (SKIPPED_ROLES.has(role)) return true;
    const name = stringOf(node.name);
    const children = (node.childIds ?? [])
      .map((childId) => byId.get(childId))
      .filter((child): child is AxNode => child !== undefined);
    const visitChildren = (childDepth: number, inherited: string) => {
      for (const child of children) {
        if (!visit(child, childDepth, inherited, nesting + 1)) return false;
      }
      return true;
    };

    if (node.ignored || (FLATTENED_ROLES.has(role) && !name)) {
      return visitChildren(depth, parentName);
    }
    const indent = '  '.repeat(depth);
    if (TEXT_ROLES.has(role)) {
      if (!name || name.trim() === parentName.trim()) return true;
      return emit(`${indent}- text ${quote(name)}`);
    }
    const isRoot = role === 'RootWebArea' || role === 'WebArea';
    const value = stringOf(node.value);
    const line =
      `${indent}- ${isRoot ? 'document' : role}` +
      (name ? ` ${quote(name)}` : '') +
      (value && value !== name ? ` value=${quote(value)}` : '') +
      states(node);
    const target = isRoot
      ? undefined
      : {
          backendId: node.backendDOMNodeId,
          role,
          name,
          ...(lastHeading ? { under: lastHeading } : {}),
        };
    if (!emit(line, target)) return false;
    if (role === 'heading' && name) lastHeading = name;
    return visitChildren(depth + 1, name);
  };

  for (const root of roots) {
    if (!visit(root, 0, '')) break;
  }
  return { text: lines.join('\n'), refs, truncated };
}
