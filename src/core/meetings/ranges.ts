import type { AudioSource } from "../api";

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
