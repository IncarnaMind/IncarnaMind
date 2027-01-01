import type { AudioSource } from "../api";
import type { Cue } from "../documents/formats/vtt";

/** A stretch of a Meeting's audio, in its time, of one source or of both. */
export interface Range {
  fromMs: number;
  toMs: number;
  source?: AudioSource;
}

/** Adds a stretch to a list of stretches, merging those it touches. */
export function addRange(ranges: Range[], range: Range): Range[] {
  if (range.toMs <= range.fromMs) return ranges;
  const all = [...ranges.filter((each) => each.source === range.source), range].sort(
    (a, b) => a.fromMs - b.fromMs,
  );
  const merged: Range[] = [];
  for (const each of all) {
    const last = merged.at(-1);
    if (last && each.fromMs <= last.toMs) last.toMs = Math.max(last.toMs, each.toMs);
    else merged.push({ ...each });
  }
  return [...merged, ...ranges.filter((each) => each.source !== range.source)].sort(
    (a, b) => a.fromMs - b.fromMs,
  );
}

/** The parts of a stretch's audio: the computer's alone for its own stretch, both sources for the rest. */
export const partsIn = <P extends { source: AudioSource; offsetMs: number; durationMs: number }>(
  parts: readonly P[],
  range: Range,
): P[] =>
  parts.filter(
    (part) =>
      (range.source !== "system" || part.source === "system") &&
      part.offsetMs < range.toMs &&
      part.offsetMs + part.durationMs > range.fromMs,
  );

/**
 * The stretches of the lines a Transcript's file doesn't hold, as one a full disk refused (#5195):
 * read from the recording again if the app stops before they are written.
 */
export const notInFile = ({ cues, inFile }: { cues: readonly Cue[]; inFile: readonly Cue[] }) => {
  const written = new Set(inFile);
  return cues
    .filter((cue) => !written.has(cue))
    .map(({ startMs, endMs }) => ({ fromMs: startMs, toMs: endMs }));
};
