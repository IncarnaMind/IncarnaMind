import type { AudioSource } from "../api";
import { MIN_GAP_MS, type TranscriptGap } from "../documents/formats/vtt";
import { addRange, type Range } from "./ranges";

/** Adds a gap, merging one that overlaps a gap of its reason: a stall both sources saw is one gap. */
export function withGap(gaps: readonly TranscriptGap[], gap: TranscriptGap): TranscriptGap[] {
  const overlapping = gaps.filter(
    (each) => each.reason === gap.reason && each.fromMs <= gap.toMs && gap.fromMs <= each.toMs,
  );
  return [
    ...gaps.filter((each) => !overlapping.includes(each)),
    {
      fromMs: Math.min(gap.fromMs, ...overlapping.map((each) => each.fromMs)),
      toMs: Math.max(gap.toMs, ...overlapping.map((each) => each.toMs)),
      reason: gap.reason,
    },
  ];
}

/** Two devices' clocks part by up to this: after hours, one side's sound ends seconds before the other's. */
const CLOCKS_APART = 3e-4;

type Part = { source: AudioSource; offsetMs: number; durationMs: number };

/**
 * Where a stretch has no audio, or one of `sides` that was recorded before has none, as when its
 * part couldn't be saved; but for what the Transcript's own gaps already explain.
 */
export function withoutAudio(
  range: Range,
  parts: readonly Part[],
  gaps: readonly TranscriptGap[],
  sides: readonly AudioSource[],
): Range[] {
  const missing = uncovered(
    range,
    range.source ? parts.filter((part) => part.source === range.source) : parts,
    gaps,
  );
  for (const side of sides) {
    if (range.source && range.source !== side) continue;
    const own = parts.filter((part) => part.source === side);
    const fromMs = Math.max(range.fromMs, Math.min(...own.map((part) => part.offsetMs)));
    missing.push(...uncovered({ fromMs, toMs: range.toMs }, own, gaps));
  }
  return missing;
}

function uncovered(range: Range, parts: readonly Part[], gaps: readonly TranscriptGap[]): Range[] {
  let covered: Range[] = [];
  for (const part of parts) {
    covered = addRange(covered, { fromMs: part.offsetMs, toMs: part.offsetMs + part.durationMs });
  }
  for (const gap of gaps) {
    if (gap.reason === "muted" || gap.reason === "permission" || gap.reason === "stalled") {
      covered = addRange(covered, { fromMs: gap.fromMs, toMs: gap.toMs });
    }
  }
  const without: Range[] = [];
  let at = range.fromMs;
  const endMs = Math.max(...parts.map((part) => part.offsetMs + part.durationMs));
  const apart = range.toMs - endMs < MIN_GAP_MS + range.toMs * CLOCKS_APART;
  const end = apart ? Math.min(endMs, range.toMs) : range.toMs;
  for (const each of [...covered, { fromMs: end, toMs: end }]) {
    const toMs = Math.min(each.fromMs, end);
    if (toMs - at >= MIN_GAP_MS) without.push({ fromMs: at, toMs });
    at = Math.max(at, each.toMs);
  }
  return without;
}
