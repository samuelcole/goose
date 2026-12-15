import { describe, expect, it } from 'vitest';
import { createPhraseCutter, type Phrase } from './phrases';

const RATE = 16_000;
const CHUNK_MS = 100;
const CHUNK = (RATE * CHUNK_MS) / 1000;

const loud = () => new Float32Array(CHUNK).fill(0.2);
const quiet = () => new Float32Array(CHUNK);

function run(pattern: string, options: Partial<Parameters<typeof createPhraseCutter>[0]> = {}) {
  const phrases: Phrase[] = [];
  const cutter = createPhraseCutter({
    sampleRate: RATE,
    onPhrase: (p) => phrases.push(p),
    ...options,
  });
  let at = 1_000;
  for (const c of pattern) {
    cutter.push(c === 'x' ? loud() : quiet(), at);
    at += CHUNK_MS;
  }
  return { phrases, cutter, at };
}

describe('createPhraseCutter', () => {
  it('ends a phrase after a pause, with the time it started and ended', () => {
    const { phrases } = run('..xxxxx.........');
    expect(phrases).toHaveLength(1);
    expect(phrases[0].startedAt).toBe(1_200);
    expect(phrases[0].endedAt).toBe(1_700);
  });

  it('keeps a little audio from before the first loud chunk, so the first word is not clipped', () => {
    const { phrases } = run('..xxxxx.........', { preRollMs: 200 });
    expect(phrases[0].samples.length).toBeGreaterThanOrEqual((5 + 2) * CHUNK);
  });

  it('keeps short pauses inside one phrase', () => {
    const { phrases } = run('xxx...xxx.........');
    expect(phrases).toHaveLength(1);
  });

  it('drops a click too short to be speech', () => {
    const { phrases } = run('..x.........');
    expect(phrases).toHaveLength(0);
  });

  it('cuts a long stretch of speech into phrases no longer than the maximum', () => {
    const { phrases } = run('x'.repeat(130) + '.'.repeat(10), { maxMs: 6_000 });
    expect(phrases.length).toBe(3);
    for (const p of phrases) expect(p.endedAt - p.startedAt).toBeLessThanOrEqual(6_000);
  });

  it('hands over speech still in progress when flushed', () => {
    const { phrases, cutter, at } = run('..xxxx');
    cutter.flush(at);
    expect(phrases).toHaveLength(1);
  });

  it('hands over nothing for silence', () => {
    const { phrases, cutter, at } = run('..........');
    cutter.flush(at);
    expect(phrases).toHaveLength(0);
  });
});
