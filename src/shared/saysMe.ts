import type { TranscriptSpeakers } from "../core/api";
import { SPEAKER_ME, speakerOf, type TranscriptLine } from "./speakers";

/** Whether any line is the User's as the lines are given now: a room has none, unless they gave themselves one. */
export const saysMe = (
  speakers: TranscriptSpeakers | null | undefined,
  lines: readonly TranscriptLine[],
): boolean =>
  lines.some((line) => speakerOf(speakers, line.startMs, line.label) === SPEAKER_ME) ||
  Object.values(speakers?.lines ?? {}).includes(SPEAKER_ME);
