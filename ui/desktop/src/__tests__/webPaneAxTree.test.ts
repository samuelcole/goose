import { describe, expect, it } from 'vitest';
import { formatAxTree, type AxNode } from '../webPaneAxTree';

let id = 0;
type TreeNode = AxNode & { children: TreeNode[] };

function node(
  role: string,
  name = '',
  children: TreeNode[] = [],
  extra: Partial<AxNode> & { props?: Record<string, unknown> } = {}
): TreeNode {
  const { props, ...rest } = extra;
  return {
    nodeId: String(++id),
    role: { type: 'role', value: role },
    name: name ? { type: 'computedString', value: name } : undefined,
    properties: Object.entries(props ?? {}).map(([key, value]) => ({
      name: key,
      value: { type: 'value', value },
    })),
    backendDOMNodeId: 100 + id,
    ...rest,
    childIds: children.map((child) => child.nodeId),
    children,
  };
}

function flatten(root: TreeNode): AxNode[] {
  const nodes: AxNode[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const { children, ...self } = stack.pop()!;
    nodes.push(self);
    stack.push(...children.slice().reverse());
  }
  return nodes;
}

describe('formatAxTree', () => {
  it('outlines roles, names and states, with refs for things worth pointing at', () => {
    id = 0;
    const tree = node('RootWebArea', 'Ghost Squad', [
      node('heading', 'Ghost Squad', [node('StaticText', 'Ghost Squad')], { props: { level: 1 } }),
      node('generic', '', [
        node('paragraph', '', [node('StaticText', 'A ghost story for ages 8 to 12.')]),
        node('link', 'Hold for pickup', [node('StaticText', 'Hold for pickup')]),
        node('checkbox', 'Gift wrap', [], { props: { checked: 'false', disabled: true } }),
      ]),
      node('button', 'Sold out', [], { ignored: true }),
    ]);
    const { text, refs, truncated } = formatAxTree(flatten(tree), 10_000);
    expect(text).toBe(
      [
        '- document "Ghost Squad"',
        '  - heading "Ghost Squad" [level=1] [ref=e1]',
        '  - paragraph [ref=e2]',
        '    - text "A ghost story for ages 8 to 12."',
        '  - link "Hold for pickup" [ref=e3]',
        '  - checkbox "Gift wrap" [checked=false] [disabled] [ref=e4]',
      ].join('\n')
    );
    expect(refs.get('e3')).toEqual({
      backendId: tree.children[1].children[1].backendDOMNodeId,
      role: 'link',
      name: 'Hold for pickup',
      under: 'Ghost Squad',
    });
    expect(truncated).toBe(false);
  });

  it('cuts a long outline at a line and says so', () => {
    id = 0;
    const items = Array.from({ length: 200 }, (_, i) => node('link', `Book ${i}`));
    const { text, truncated, refs } = formatAxTree(
      flatten(node('RootWebArea', 'Shelf', items)),
      500
    );
    expect(truncated).toBe(true);
    expect(text.length).toBeLessThanOrEqual(500);
    expect(text.endsWith('"')).toBe(false);
    expect(text.split('\n').every((line) => line.startsWith(' ') || line.startsWith('-'))).toBe(
      true
    );
    expect([...refs.keys()].length).toBe(text.split('\n').length - 1);
  });

  it('clips very long names', () => {
    id = 0;
    const { text } = formatAxTree(flatten(node('RootWebArea', 'x'.repeat(1000))), 10_000);
    expect(text.length).toBeLessThan(260);
  });
  it('numbers refs from where the last snapshot stopped', () => {
    id = 0;
    const { text, refs } = formatAxTree(
      flatten(node('RootWebArea', 'x', [node('link', 'A')])),
      1000,
      8
    );
    expect(text).toContain('[ref=e8]');
    expect([...refs.keys()]).toEqual(['e8']);
  });

  it('survives absurdly deep nesting', () => {
    id = 0;
    let inner = node('link', 'Deep');
    for (let i = 0; i < 20_000; i++) inner = node('generic', '', [inner]);
    const { truncated } = formatAxTree(flatten(node('RootWebArea', 'x', [inner])), 10_000);
    expect(truncated).toBe(true);
  });

  it('notes the heading each element sits under, so two "Delete post" buttons can be told apart', () => {
    id = 0;
    const tree = node('RootWebArea', 'Board', [
      node('heading', 'Lost cat', [], { props: { level: 2 } }),
      node('button', 'Delete post'),
      node('heading', 'BUY CHEAP WATCHES', [], { props: { level: 2 } }),
      node('button', 'Delete post'),
    ]);
    const { refs } = formatAxTree(flatten(tree), 10_000);
    expect(refs.get('e2')?.under).toBe('Lost cat');
    expect(refs.get('e4')?.under).toBe('BUY CHEAP WATCHES');
    expect(refs.get('e1')?.under).toBeUndefined();
  });
});
