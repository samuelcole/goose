// When Skink's own dictation records, the user is talking to Skink, not in a
// conversation, so listening leaves those words out (SKK-264).

const KEEP_MS = 10 * 60_000;
let times: { from: number; to: number | null }[] = [];

export function noteDictation(recording: boolean, at = Date.now()) {
  const last = times[times.length - 1];
  if (recording) {
    if (!last || last.to !== null) times.push({ from: at, to: null });
  } else if (last && last.to === null) {
    last.to = at;
  }
  times = times.filter((t) => t.to === null || at - t.to < KEEP_MS);
}

/** Whether Skink's dictation was recording at any time from `from` to `to`. */
export function wasDictating(from: number, to: number): boolean {
  return times.some((t) => t.from <= to && (t.to === null || t.to >= from));
}

export function forgetDictation() {
  times = [];
}
