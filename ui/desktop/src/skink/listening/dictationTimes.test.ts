import { beforeEach, describe, expect, it } from 'vitest';
import { noteDictation, wasDictating, forgetDictation } from './dictationTimes';

beforeEach(() => forgetDictation());

describe('dictation times', () => {
  it('says a phrase overlapping a dictation was said while dictating', () => {
    noteDictation(true, 1_000);
    noteDictation(false, 5_000);
    expect(wasDictating(4_000, 6_000)).toBe(true);
    expect(wasDictating(500, 1_500)).toBe(true);
    expect(wasDictating(2_000, 3_000)).toBe(true);
  });

  it('says a phrase before or after every dictation was not', () => {
    noteDictation(true, 1_000);
    noteDictation(false, 5_000);
    expect(wasDictating(0, 900)).toBe(false);
    expect(wasDictating(5_100, 9_000)).toBe(false);
  });

  it('counts a dictation still going on, up to now', () => {
    noteDictation(true, 1_000);
    expect(wasDictating(50_000, 51_000)).toBe(true);
  });
});
