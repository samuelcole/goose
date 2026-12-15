// Not everything the mic and the computer hear is a conversation (SKK-264).
// Dictating to a voice tool, or a video playing, should leave nothing behind.
// What can be told apart from where each line came from:
// - a call: the user and the call taking turns, back and forth;
// - people in a room: only the mic, but a few minutes of it.
// One person dictating for minutes on end, or a voice tool that talks back
// at length, still counts; telling those apart needs more than the source.

import type { SpokenLine } from '../ambient/types';
import { SPEAKER } from './speakers';

const TURNS = 2;
const ROOM_MS = 2 * 60_000;
const ROOM_LINES = 8;

export function soundsLikeConversation(lines: SpokenLine[]): boolean {
  const fromCall = (line: SpokenLine) => line.speaker === SPEAKER.call;
  let turns = 0;
  for (let i = 1; i < lines.length; i++) if (fromCall(lines[i]) !== fromCall(lines[i - 1])) turns++;
  if (turns >= TURNS) return true;
  const mic = lines.filter((line) => !fromCall(line));
  if (mic.length < ROOM_LINES) return false;
  return Date.parse(mic[mic.length - 1].at) - Date.parse(mic[0].at) >= ROOM_MS;
}
