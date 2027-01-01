/**
 * Two-pass inline-node alignment and anchored diffing: when a plain word diff matches surrounding
 * prose instead of a moved inline piece (Word field, equation, picture, chip), pairs matching
 * inline labels in order and diffs the words before, between, and after the held pairs.
 */
import { diffSteps, type KeepsLater, type Step } from "../proposals/diff";

export interface HeldPair {
  oldIdx: number;
  newIdx: number;
}

/**
 * Diffs `oldKeys` against `newKeys`, holding each `(oldIdx, newIdx)` pair in `heldPairs` fixed as
 * `"equal"` and diffing only the stretches before, between, and after them. When `heldPairs` is
 * empty, runs plain `diffSteps` unchanged.
 */
export function diffWithHeldPairs(
  oldKeys: readonly string[],
  newKeys: readonly string[],
  heldPairs: readonly HeldPair[],
  keepsLater?: KeepsLater,
): Step[] {
  if (heldPairs.length === 0) return diffSteps(oldKeys, newKeys, undefined, keepsLater);
  const steps: Step[] = [];
  let prevOld = 0;
  let prevNew = 0;
  for (const pair of heldPairs) {
    const oldSlice = oldKeys.slice(prevOld, pair.oldIdx);
    const newSlice = newKeys.slice(prevNew, pair.newIdx);
    if (oldSlice.length > 0 || newSlice.length > 0) {
      const base = prevOld;
      const sliceKeeps = keepsLater
        ? (early: number, late: number) => keepsLater(base + early, base + late)
        : undefined;
      steps.push(...diffSteps(oldSlice, newSlice, undefined, sliceKeeps));
    }
    steps.push("equal");
    prevOld = pair.oldIdx + 1;
    prevNew = pair.newIdx + 1;
  }
  const tailOld = oldKeys.slice(prevOld);
  const tailNew = newKeys.slice(prevNew);
  if (tailOld.length > 0 || tailNew.length > 0) {
    const base = prevOld;
    const sliceKeeps = keepsLater
      ? (early: number, late: number) => keepsLater(base + early, base + late)
      : undefined;
    steps.push(...diffSteps(tailOld, tailNew, undefined, sliceKeeps));
  }
  return steps;
}

/**
 * Runs the plain word diff between `oldKeys` and `collapsedKeys`. Only if an old inline piece is
 * left unmatched AND the same canonical label stands unmatched in `collapsedKeys`, pairs matching
 * inline labels in order (monotonic, so swapped references hold at most one) and returns `held: true`.
 */
export function resolveInlineMatches(
  oldKeys: readonly string[],
  oldIsInline: readonly boolean[],
  collapsedKeys: readonly string[],
  collapsedIsInline: readonly boolean[],
): { matches: HeldPair[]; held: boolean } {
  const steps = diffSteps(oldKeys, collapsedKeys);
  const plainMatches: HeldPair[] = [];
  const unmatchedOld = new Set<string>();
  const unmatchedNew = new Set<string>();
  let oldAt = 0;
  let newAt = 0;
  for (const step of steps) {
    if (step === "equal") {
      if (oldIsInline[oldAt] && collapsedIsInline[newAt]) {
        plainMatches.push({ oldIdx: oldAt, newIdx: newAt });
      }
      oldAt += 1;
      newAt += 1;
    } else if (step === "delete") {
      if (oldIsInline[oldAt]) {
        const key = oldKeys[oldAt];
        if (key !== undefined) unmatchedOld.add(key);
      }
      oldAt += 1;
    } else {
      if (collapsedIsInline[newAt]) {
        const key = collapsedKeys[newAt];
        if (key !== undefined) unmatchedNew.add(key);
      }
      newAt += 1;
    }
  }

  let hasUnmatchedOverlap = false;
  for (const canon of unmatchedOld) {
    if (unmatchedNew.has(canon)) {
      hasUnmatchedOverlap = true;
      break;
    }
  }
  if (!hasUnmatchedOverlap) return { matches: plainMatches, held: false };

  const oldInlines: { idx: number; canon: string }[] = [];
  for (let i = 0; i < oldKeys.length; i++) {
    const canon = oldKeys[i];
    if (oldIsInline[i] && canon !== undefined) oldInlines.push({ idx: i, canon });
  }
  const newInlines: { idx: number; canon: string }[] = [];
  for (let i = 0; i < collapsedKeys.length; i++) {
    const canon = collapsedKeys[i];
    if (collapsedIsInline[i] && canon !== undefined) newInlines.push({ idx: i, canon });
  }

  const inlineSteps = diffSteps(
    oldInlines.map((each) => each.canon),
    newInlines.map((each) => each.canon),
  );
  const heldMatches: HeldPair[] = [];
  let oi = 0;
  let ni = 0;
  for (const step of inlineSteps) {
    if (step === "equal") {
      const o = oldInlines[oi];
      const n = newInlines[ni];
      if (o && n) heldMatches.push({ oldIdx: o.idx, newIdx: n.idx });
      oi += 1;
      ni += 1;
    } else if (step === "delete") {
      oi += 1;
    } else {
      ni += 1;
    }
  }
  return { matches: heldMatches, held: heldMatches.length > 0 };
}
