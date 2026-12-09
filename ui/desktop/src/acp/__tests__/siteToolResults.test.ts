import { describe, expect, it } from 'vitest';
import { MAX_RESULT_PART_CHARS, splitResult } from '../siteToolResults';

const fits = (parts: ReturnType<typeof splitResult>) =>
  parts.every((p) => (JSON.stringify(p.value) ?? 'null').length <= MAX_RESULT_PART_CHARS);

describe('splitting a long tool result', () => {
  it('splits one long text along its headings, and the parts join back to the whole text', () => {
    const body = Array.from(
      { length: 40 },
      (_, i) => `## Chapter ${i}\n${'word '.repeat(300)}`
    ).join('\n\n');
    const parts = splitResult({ title: 'Book', body });
    expect(fits(parts)).toBe(true);
    const text = parts.filter((p) => p.path === 'body').map((p) => p.value as string);
    expect(text.join('\n').replace(/\s+/g, ' ')).toBe(body.replace(/\s+/g, ' ').trim());
    expect(parts.find((p) => p.path === 'title')?.value).toBe('Book');
    expect(parts.some((p) => /body text, part 2 of \d+: Chapter/.test(p.holds))).toBe(true);
  });

  it('splits an item too big for a part on its own, by its path, and keeps the small ones together', () => {
    const items = [
      { id: 1, name: 'small' },
      {
        id: 2,
        reviews: Array.from({ length: 200 }, (_, i) => ({ n: i, text: 'fine '.repeat(20) })),
      },
      { id: 3, name: 'small too' },
    ];
    const parts = splitResult({ items });
    expect(fits(parts)).toBe(true);
    expect(parts[0]).toMatchObject({ path: 'items[0]', value: items[0] });
    expect(parts.some((p) => p.path === 'items[1].id' && p.value === 2)).toBe(true);
    const reviews = parts
      .filter((p) => p.path.startsWith('items[1].reviews'))
      .flatMap((p) => (Array.isArray(p.value) ? p.value : [p.value])) as Array<{ n: number }>;
    expect(reviews.map((r) => r.n)).toEqual(items[1].reviews!.map((r) => r.n));
    expect(parts.at(-1)).toMatchObject({ path: 'items[2]', value: items[2] });
  });

  it("describes a run of an object's small keys by name", () => {
    const value = Object.fromEntries(
      Array.from({ length: 30 }, (_, i) => [`key${i}`, 'v'.repeat(500)])
    );
    const parts = splitResult(value);
    expect(fits(parts)).toBe(true);
    expect(parts[0].holds).toMatch(/^result keys key0, key1/);
    expect(Object.assign({}, ...parts.map((p) => p.value as object))).toEqual(value);
  });
});
