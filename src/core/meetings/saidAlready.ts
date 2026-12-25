import { SPEAKER_ME } from "../../shared/speakers";
import type { Cue } from "../documents/formats/vtt";
import { repeats, wordsOf } from "./echoLines";

/** Whether `line` has the words of `part`, one after the other: the end of a line read once more. */
function holds(line: string, part: string): boolean {
  const all = wordsOf(line);
  const own = wordsOf(part);
  return own.length > 0 && all.some((_, at) => own.every((word, n) => word === all[at + n]));
}

/**
 * A stretch caught up after Stop can overlap what a cloud service or an engine before a restart
 * already gave text for, up to where it stopped: the same side's same words at the same time are
 * kept once. A word on its own is mostly the quiet read with it, so the shorter line counts. The
 * other side's are left to echo removal.
 */
export function alreadySaid(cues: readonly Cue[], cue: Cue): boolean {
  return cues.some((each) => {
    const length = Math.min(cue.endMs - cue.startMs, each.endMs - each.startMs);
    const shared = Math.min(each.endMs, cue.endMs) - Math.max(each.startMs, cue.startMs);
    return (
      (each.speaker === SPEAKER_ME) === (cue.speaker === SPEAKER_ME) &&
      shared > length / 2 &&
      (holds(each.text, cue.text) || repeats(cue.text, [each.text]))
    );
  });
}

/** A line a cloud service sent twice. Two people may say the same words at once. */
export function sentAlready(cues: readonly Cue[], cue: Cue): boolean {
  return cues.some(
    (each) =>
      each.startMs === cue.startMs &&
      each.endMs === cue.endMs &&
      each.speaker === cue.speaker &&
      each.text === cue.text,
  );
}
