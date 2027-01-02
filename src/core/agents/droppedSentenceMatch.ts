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
  const pairs: { oldIdx: number; outIdx: number; score: number; sameOwner: boolean }[] = [];
  for (let oldIdx = 0; oldIdx < oldEntries.length; oldIdx++) {
    const entry = oldEntries[oldIdx];
    if (!entry) continue;
    for (let outIdx = 0; outIdx < outputSentences.length; outIdx++) {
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
  if (matchedOld.size === 0 && differentLanguage) return [];
  const missing: string[] = [];
  for (let oldIdx = 0; oldIdx < oldEntries.length; oldIdx++) {
    if (matchedOld.has(oldIdx)) continue;
    const entry = oldEntries[oldIdx];
    if (entry) missing.push(entry.piece.display);
  }
  return missing;
}
