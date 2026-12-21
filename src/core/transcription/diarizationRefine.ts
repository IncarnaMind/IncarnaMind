import type { VoiceTurn } from "../adapters";

/** Minimum voiceprint cosine similarity required to attribute a short or stray stretch (#3708). */
export const MIN_PROFILE_MATCH = 0.3;

/** Matches speakerPass's MIN_COVERED so span refinement never masks a broken separation. */
const MIN_REFINE_COVERED = 0.5;
const SLIDE_WINDOW_MS = 1500;
const SLIDE_HOP_MS = 500;
const VITERBI_SWITCH_PENALTY = 0.15;
const MAX_SHORT_HANDOFF_MS = 4500;

export interface TimeSpan {
  startMs: number;
  endMs: number;
}

export function normalizeVector(vector: Float32Array): Float32Array {
  let sum = 0;
  for (const value of vector) sum += value * value;
  if (sum === 0) return new Float32Array(vector.length);
  const scale = 1 / Math.sqrt(sum);
  return vector.map((value) => value * scale);
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    aa += x * x;
    bb += y * y;
  }
  return aa === 0 || bb === 0 ? 0 : dot / Math.sqrt(aa * bb);
}

function bestSimilarity(
  embedding: Float32Array,
  prints: ReadonlyMap<number, Float32Array>,
): number {
  let best = -Infinity;
  for (const print of prints.values()) {
    const similarity = cosineSimilarity(embedding, print);
    if (similarity > best) best = similarity;
  }
  return best;
}

function mergeTimeSpans(spans: readonly TimeSpan[]): TimeSpan[] {
  const merged: TimeSpan[] = [];
  for (const span of [...spans].sort((a, b) => a.startMs - b.startMs)) {
    const last = merged.at(-1);
    if (last && span.startMs <= last.endMs) last.endMs = Math.max(last.endMs, span.endMs);
    else merged.push({ startMs: span.startMs, endMs: span.endMs });
  }
  return merged;
}

function hasCleanHandoff(overlapping: readonly VoiceTurn[]): boolean {
  const voices = new Set(overlapping.map((turn) => turn.voice));
  if (voices.size < 2) return false;
  for (const [at, a] of overlapping.entries()) {
    for (const b of overlapping.slice(at + 1)) {
      if (a.voice !== b.voice && Math.min(a.endMs, b.endMs) > Math.max(a.startMs, b.startMs)) {
        return false;
      }
    }
  }
  return true;
}

interface WindowEmbedding {
  startMs: number;
  endMs: number;
  spanIndex: number;
  embedding: Float32Array;
}

function viterbiDecode(
  windows: readonly WindowEmbedding[],
  prints: ReadonlyMap<number, Float32Array>,
): number[] {
  const voiceIds = [...prints.keys()];
  const voicePrints = voiceIds.map((id) => prints.get(id) as Float32Array);
  const labels = new Array<number>(windows.length);
  const voiceCount = voiceIds.length;

  for (let start = 0; start < windows.length; ) {
    let end = start + 1;
    while (end < windows.length && windows[end]?.spanIndex === windows[start]?.spanIndex) end++;
    const length = end - start;
    const dp: number[][] = Array.from({ length }, () => new Array<number>(voiceCount).fill(0));
    const back: number[][] = Array.from({ length }, () => new Array<number>(voiceCount).fill(0));
    const first = windows[start] as WindowEmbedding;
    for (let k = 0; k < voiceCount; k++) {
      (dp[0] as number[])[k] = cosineSimilarity(first.embedding, voicePrints[k] as Float32Array);
    }
    for (let t = 1; t < length; t++) {
      const current = windows[start + t] as WindowEmbedding;
      const previousRow = dp[t - 1] as number[];
      const currentRow = dp[t] as number[];
      const backRow = back[t] as number[];
      for (let k = 0; k < voiceCount; k++) {
        const emission = cosineSimilarity(current.embedding, voicePrints[k] as Float32Array);
        let bestValue = -Infinity;
        let bestPrevious = 0;
        for (let p = 0; p < voiceCount; p++) {
          const score = (previousRow[p] ?? -Infinity) - (p === k ? 0 : VITERBI_SWITCH_PENALTY);
          if (score > bestValue) {
            bestValue = score;
            bestPrevious = p;
          }
        }
        currentRow[k] = bestValue + emission;
        backRow[k] = bestPrevious;
      }
    }
    let chosen = 0;
    const lastRow = dp[length - 1] as number[];
    for (let k = 1; k < voiceCount; k++) {
      if ((lastRow[k] ?? -Infinity) > (lastRow[chosen] ?? -Infinity)) chosen = k;
    }
    for (let t = length - 1; t >= 0; t--) {
      labels[start + t] = voiceIds[chosen] as number;
      chosen = (back[t] as number[])[chosen] ?? 0;
    }
    start = end;
  }
  return labels;
}

function clipTurnsOutside(turns: readonly VoiceTurn[], ranges: readonly TimeSpan[]): VoiceTurn[] {
  const clipped: VoiceTurn[] = [];
  for (const turn of turns) {
    let cursor = turn.startMs;
    for (const range of ranges) {
      if (range.endMs <= cursor) continue;
      if (range.startMs >= turn.endMs) break;
      if (range.startMs > cursor) {
        clipped.push({ startMs: cursor, endMs: range.startMs, voice: turn.voice });
      }
      cursor = Math.max(cursor, range.endMs);
      if (cursor >= turn.endMs) break;
    }
    if (cursor < turn.endMs) {
      clipped.push({ startMs: cursor, endMs: turn.endMs, voice: turn.voice });
    }
  }
  return clipped;
}

function mergeAdjacentTurns(turns: readonly VoiceTurn[]): VoiceTurn[] {
  const merged: VoiceTurn[] = [];
  for (const turn of [...turns].sort((a, b) => a.startMs - b.startMs)) {
    const last = merged.at(-1);
    if (last && last.voice === turn.voice && Math.abs(last.endMs - turn.startMs) < 10) {
      last.endMs = Math.max(last.endMs, turn.endMs);
    } else {
      merged.push({ ...turn });
    }
  }
  return merged;
}

/**
 * Slides CAM++ across each Transcript span against the kept solo voiceprints and Viterbi-decodes
 * clean non-overlapping turns per span. Preserves short clean consecutive handoffs, never adds
 * voices beyond the kept voiceprints, and skips refinement when base turns cover less than half
 * of `spans` or fewer than two voices were found.
 */
export function refineTurnsWithSpans(
  baseTurns: readonly VoiceTurn[],
  prints: ReadonlyMap<number, Float32Array>,
  spans: readonly TimeSpan[],
  embed: (startMs: number, endMs: number) => Float32Array | null,
): VoiceTurn[] {
  if (prints.size < 2 || spans.length === 0) return [...baseTurns];
  const covered = mergeTimeSpans(baseTurns);
  let totalMs = 0;
  let coveredMs = 0;
  for (const span of spans) {
    totalMs += Math.max(0, span.endMs - span.startMs);
    for (const range of covered) {
      const shared = Math.min(span.endMs, range.endMs) - Math.max(span.startMs, range.startMs);
      if (shared > 0) coveredMs += shared;
    }
  }
  if (totalMs === 0 || coveredMs / totalMs < MIN_REFINE_COVERED) return [...baseTurns];

  const preservedHandoff = new Set<number>();
  const windows: WindowEmbedding[] = [];
  for (const [spanIndex, span] of spans.entries()) {
    const duration = span.endMs - span.startMs;
    if (duration <= 0) continue;
    const overlapping = baseTurns.filter(
      (turn) => Math.min(turn.endMs, span.endMs) > Math.max(turn.startMs, span.startMs),
    );
    if (duration <= MAX_SHORT_HANDOFF_MS && hasCleanHandoff(overlapping)) {
      preservedHandoff.add(spanIndex);
      continue;
    }
    if (duration <= SLIDE_WINDOW_MS) {
      const embedding = embed(span.startMs, span.endMs);
      if (embedding && bestSimilarity(embedding, prints) >= MIN_PROFILE_MATCH) {
        windows.push({
          startMs: span.startMs,
          endMs: span.endMs,
          spanIndex,
          embedding,
        });
      }
      continue;
    }
    for (let t = span.startMs; t < span.endMs; t += SLIDE_HOP_MS) {
      const segEnd = Math.min(span.endMs, t + SLIDE_HOP_MS);
      const mid = (t + segEnd) / 2;
      const fromMs = Math.max(span.startMs, mid - SLIDE_WINDOW_MS / 2);
      const toMs = Math.min(span.endMs, mid + SLIDE_WINDOW_MS / 2);
      const embedding = embed(fromMs, toMs);
      if (!embedding) continue;
      windows.push({
        startMs: t,
        endMs: segEnd,
        spanIndex,
        embedding,
      });
    }
  }
  if (windows.length === 0) return [...baseTurns];

  const labels = viterbiDecode(windows, prints);
  const refinedSpanIndices = new Set(windows.map((window) => window.spanIndex));
  const replacedSpans = mergeTimeSpans(
    [...refinedSpanIndices]
      .filter((index) => !preservedHandoff.has(index))
      .map((index) => spans[index] as TimeSpan),
  );
  const decodedTurns: VoiceTurn[] = windows.map((window, index) => ({
    startMs: window.startMs,
    endMs: window.endMs,
    voice: labels[index] as number,
  }));
  const keptBase = clipTurnsOutside(baseTurns, replacedSpans);
  return mergeAdjacentTurns([...keptBase, ...decodedTurns]);
}
