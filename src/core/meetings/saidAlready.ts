import { SPEAKER_ME } from "../../shared/speakers";
import type { Cue } from "../documents/formats/vtt";
import { isEcho, repeats, wordsOf } from "./echoLines";

/** Whether `line` has the words of `part`, one after the other: the end of a line read once more. */
function holds(line: string, part: string): boolean {
  const all = wordsOf(line);
  const own = wordsOf(part);
  return own.length > 0 && all.some((_, at) => own.every((word, n) => word === all[at + n]));
}

/** A line read again may run this much past the lines it was first: a word more is a new one. */
const PAST_MS = 1000;

/**
 * A stretch caught up after Stop can overlap what a cloud service or an engine before a restart
 * already gave text for, up to where it stopped: the same side's same words at the same time are
 * kept once, in however many lines they came. A word on its own is mostly the quiet read with it,
 * so the shorter line counts. The other side's are left to echo removal.
 */
export function alreadySaid(cues: readonly Cue[], cue: Cue): boolean {
  const sameTime = cues.filter((each) => {
    const length = Math.min(cue.endMs - cue.startMs, each.endMs - each.startMs);
    const shared = Math.min(each.endMs, cue.endMs) - Math.max(each.startMs, cue.startMs);
    return (each.speaker === SPEAKER_ME) === (cue.speaker === SPEAKER_ME) && shared > length / 2;
  });
  const length = cue.endMs - cue.startMs;
  const says = (text: string) => holds(text, cue.text) || repeats(cue.text, [text]);
  const isSaid = (each: Cue) => {
    const shared = Math.min(each.endMs, cue.endMs) - Math.max(each.startMs, cue.startMs);
    const past = length - (each.endMs - each.startMs);
    return (
      holds(each.text, cue.text) || (says(each.text) && (past < PAST_MS || shared > length / 2))
    );
  };
  if (sameTime.some(isSaid)) return true;
  const said = sameTime.reduce((sum, each) => sum + each.endMs - each.startMs, 0);
  return (
    sameTime.length > 1 &&
    length - said < PAST_MS &&
    says(sameTime.map((each) => each.text).join(" "))
  );
}

/**
 * The lines that are a piece of `cue`, a stretch read again that starts before they do: a reading
 * that began in the middle of a sentence has only the end of it. An echo takes no line's place.
 */
export function piecesOf(cue: Cue, cues: readonly Cue[]): Cue[] {
  if (isEcho(cue, cues)) return [];
  return cues.filter((each) => {
    const shared = Math.min(each.endMs, cue.endMs) - Math.max(each.startMs, cue.startMs);
    return (
      (each.speaker === SPEAKER_ME) === (cue.speaker === SPEAKER_ME) &&
      shared > (each.endMs - each.startMs) / 2 &&
      holds(cue.text, each.text)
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
