import { diffSteps, plainWordsOf } from "../proposals/diff";

export interface OutputSentence {
  readonly ownerAt: number | null;
  readonly words: readonly string[];
  readonly used: boolean[];
}

export function matchSentenceRun(
  oldWords: readonly string[],
  out: OutputSentence,
): { score: number; matchedOutIndices: number[] } | null {
  if (oldWords.length === 0) return null;
  const availWords: string[] = [];
  const availOrig: number[] = [];
  for (let i = 0; i < out.words.length; i++) {
    if (!out.used[i]) {
      availWords.push(out.words[i] as string);
      availOrig.push(i);
    }
  }
  if (availWords.length === 0) return null;
  const steps = diffSteps(oldWords, availWords);
  let oldIdx = 0;
  let newIdx = 0;
  let equal = 0;
  let curRun = 0;
  let maxRun = 0;
  let prevOld = -2;
  let prevOrig = -2;
  const matchedOutIndices: number[] = [];
  for (const step of steps) {
    if (step === "equal") {
      const orig = availOrig[newIdx] as number;
      matchedOutIndices.push(orig);
      equal += 1;
      curRun = oldIdx === prevOld + 1 && orig === prevOrig + 1 ? curRun + 1 : 1;
      if (curRun > maxRun) maxRun = curRun;
      prevOld = oldIdx;
      prevOrig = orig;
      oldIdx += 1;
      newIdx += 1;
    } else if (step === "delete") {
      oldIdx += 1;
    } else {
      newIdx += 1;
    }
  }
  const ok =
    oldWords.length <= 2 ? equal === oldWords.length : equal * 2 >= oldWords.length && maxRun >= 2;
  if (!ok) return null;
  return {
    score: equal / oldWords.length + maxRun / (oldWords.length * 10),
    matchedOutIndices,
  };
}

const MAX_PAIRWISE_CELLS = 25_000;
const MAX_FALLBACK_CANDIDATES = 40;

/**
 * Matches `pieces` 1-to-1 against `outputSentences` by contiguous word runs, consuming matched
 * tokens in `outputSentences`. Returns unmatched sentence display strings, skipping pure
 * translations (zero matched sentences across different languages).
 */
export function findDroppedPieces(
  pieces: readonly { display: string }[],
  outputSentences: readonly OutputSentence[],
  ownerAt: number,
  differentLanguage: boolean,
): string[] {
  const oldEntries = pieces
    .map((piece) => ({ piece, words: plainWordsOf(piece.display) }))
    .filter((entry) => entry.words.length > 0);
  const matchedOld = new Set<number>();

  // O(N) exact-match fast path so large blocks of identical sentences never build an N*M matrix.
  const exactOwn = new Map<string, number[]>();
  const exactOther = new Map<string, number[]>();
  for (let outIdx = 0; outIdx < outputSentences.length; outIdx++) {
    const out = outputSentences[outIdx];
    if (!out || out.words.length === 0 || out.used.some(Boolean)) continue;
    const key = out.words.join("\u0000");
    const bucket = out.ownerAt === ownerAt ? exactOwn : exactOther;
    const list = bucket.get(key);
    if (list) list.push(outIdx);
    else bucket.set(key, [outIdx]);
  }
  const exactCursors = new Map<number[], number>();
  const takeExact = (bucket: Map<string, number[]>, key: string): number | null => {
    const list = bucket.get(key);
    if (!list) return null;
    const at = exactCursors.get(list) ?? 0;
    if (at >= list.length) return null;
    exactCursors.set(list, at + 1);
    return list[at] ?? null;
  };
  for (let oldIdx = 0; oldIdx < oldEntries.length; oldIdx++) {
    const entry = oldEntries[oldIdx];
    if (!entry) continue;
    const key = entry.words.join("\u0000");
    const outIdx = takeExact(exactOwn, key) ?? takeExact(exactOther, key);
    if (outIdx === null) continue;
    const out = outputSentences[outIdx];
    if (!out) continue;
    matchedOld.add(oldIdx);
    out.used.fill(true);
  }

  const remOld: number[] = [];
  for (let oldIdx = 0; oldIdx < oldEntries.length; oldIdx++) {
    if (!matchedOld.has(oldIdx)) remOld.push(oldIdx);
  }
  const remOut: number[] = [];
  for (let outIdx = 0; outIdx < outputSentences.length; outIdx++) {
    const out = outputSentences[outIdx];
    if (out?.used.some((u) => !u)) remOut.push(outIdx);
  }

  if (remOld.length > 0 && remOut.length > 0) {
    if (remOld.length * remOut.length <= MAX_PAIRWISE_CELLS) {
      const pairs: { oldIdx: number; outIdx: number; score: number; sameOwner: boolean }[] = [];
      for (const oldIdx of remOld) {
        const entry = oldEntries[oldIdx];
        if (!entry) continue;
        for (const outIdx of remOut) {
          const out = outputSentences[outIdx];
          if (!out) continue;
          const m = matchSentenceRun(entry.words, out);
          if (m) pairs.push({ oldIdx, outIdx, score: m.score, sameOwner: out.ownerAt === ownerAt });
        }
      }
      pairs.sort(
        (a, b) =>
          b.score - a.score ||
          Number(b.sameOwner) - Number(a.sameOwner) ||
          a.oldIdx - b.oldIdx ||
          a.outIdx - b.outIdx,
      );
      for (const pair of pairs) {
        if (matchedOld.has(pair.oldIdx)) continue;
        const entry = oldEntries[pair.oldIdx];
        const out = outputSentences[pair.outIdx];
        if (!entry || !out) continue;
        const fresh = matchSentenceRun(entry.words, out);
        if (!fresh) continue;
        matchedOld.add(pair.oldIdx);
        for (const idx of fresh.matchedOutIndices) out.used[idx] = true;
      }
    } else {
      const byWord = new Map<string, number[]>();
      for (const outIdx of remOut) {
        const out = outputSentences[outIdx];
        if (!out) continue;
        const seenWords = new Set<string>();
        for (let i = 0; i < out.words.length; i++) {
          if (out.used[i]) continue;
          const w = out.words[i] as string;
          if (seenWords.has(w)) continue;
          seenWords.add(w);
          const list = byWord.get(w);
          if (list) {
            if (list.length < MAX_FALLBACK_CANDIDATES) list.push(outIdx);
          } else {
            byWord.set(w, [outIdx]);
          }
        }
      }
      for (const oldIdx of remOld) {
        const entry = oldEntries[oldIdx];
        if (!entry) continue;
        const candidates = new Set<number>();
        for (const w of entry.words) {
          for (const outIdx of byWord.get(w) ?? []) {
            candidates.add(outIdx);
            if (candidates.size >= MAX_FALLBACK_CANDIDATES) break;
          }
          if (candidates.size >= MAX_FALLBACK_CANDIDATES) break;
        }
        let best: { outIdx: number; score: number; sameOwner: boolean; indices: number[] } | null =
          null;
        for (const outIdx of candidates) {
          const out = outputSentences[outIdx];
          if (!out) continue;
          const m = matchSentenceRun(entry.words, out);
          if (!m) continue;
          const sameOwner = out.ownerAt === ownerAt;
          if (
            !best ||
            m.score > best.score ||
            (m.score === best.score && Number(sameOwner) > Number(best.sameOwner))
          ) {
            best = { outIdx, score: m.score, sameOwner, indices: m.matchedOutIndices };
          }
        }
        if (best) {
          const out = outputSentences[best.outIdx];
          if (out) {
            matchedOld.add(oldIdx);
            for (const idx of best.indices) out.used[idx] = true;
          }
        }
      }
    }
  }
  if (matchedOld.size === 0 && differentLanguage) return [];
  const missing: string[] = [];
  for (let oldIdx = 0; oldIdx < oldEntries.length; oldIdx++) {
    if (matchedOld.has(oldIdx)) continue;
    const entry = oldEntries[oldIdx];
    if (entry) missing.push(entry.piece.display);
  }
  return missing;
}
