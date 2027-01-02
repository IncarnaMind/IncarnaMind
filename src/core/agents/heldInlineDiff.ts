/**
 * Two-pass inline-node alignment and anchored diffing: when a plain word diff matches surrounding
 * prose instead of a moved inline piece (Word field, equation, picture, chip), pairs matching
 * inline labels in order (preferring pairs already matched by the plain diff on duplicate ties)
 * and diffs the words before, between, and after the held pairs.
 */
import { diffSteps, type KeepsLater, type Step } from "../proposals/diff";

export interface HeldPair {
  oldIdx: number;
  newIdx: number;
}

const MAX_DP_CELLS = 10_000;

function pushAll(target: Step[], source: readonly Step[]): void {
  for (const step of source) target.push(step);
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
      pushAll(steps, diffSteps(oldSlice, newSlice, undefined, sliceKeeps));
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
    pushAll(steps, diffSteps(tailOld, tailNew, undefined, sliceKeeps));
  }
  return steps;
}

function alignInlinesPreferPlain(
  oldInlines: readonly { idx: number; canon: string }[],
  newInlines: readonly { idx: number; canon: string }[],
  plainMatches: readonly HeldPair[],
): HeldPair[] {
  const m = oldInlines.length;
  const n = newInlines.length;
  if (m === 0 || n === 0) return [];
  if (m * n > MAX_DP_CELLS) {
    const inlineSteps = diffSteps(
      oldInlines.map((each) => each.canon),
      newInlines.map((each) => each.canon),
    );
    const out: HeldPair[] = [];
    let oi = 0;
    let ni = 0;
    for (const step of inlineSteps) {
      if (step === "equal") {
        const o = oldInlines[oi];
        const nw = newInlines[ni];
        if (o && nw) out.push({ oldIdx: o.idx, newIdx: nw.idx });
        oi += 1;
        ni += 1;
      } else if (step === "delete") {
        oi += 1;
      } else {
        ni += 1;
      }
    }
    return out;
  }

  const plainSet = new Set(plainMatches.map((pair) => `${pair.oldIdx}:${pair.newIdx}`));
  const base = m + 1;
  const cols = n + 1;
  const dp = new Int32Array((m + 1) * cols);

  for (let i = m - 1; i >= 0; i--) {
    const o = oldInlines[i];
    if (!o) continue;
    for (let j = n - 1; j >= 0; j--) {
      const nw = newInlines[j];
      if (!nw) continue;
      let best = Math.max(dp[(i + 1) * cols + j] ?? 0, dp[i * cols + j + 1] ?? 0);
      if (o.canon === nw.canon) {
        const hit = plainSet.has(`${o.idx}:${nw.idx}`) ? 1 : 0;
        const take = (dp[(i + 1) * cols + j + 1] ?? 0) + base + hit;
        if (take > best) best = take;
      }
      dp[i * cols + j] = best;
    }
  }

  const out: HeldPair[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    const o = oldInlines[i];
    const nw = newInlines[j];
    if (o && nw && o.canon === nw.canon) {
      const hit = plainSet.has(`${o.idx}:${nw.idx}`) ? 1 : 0;
      if ((dp[i * cols + j] ?? 0) === (dp[(i + 1) * cols + j + 1] ?? 0) + base + hit) {
        out.push({ oldIdx: o.idx, newIdx: nw.idx });
        i += 1;
        j += 1;
        continue;
      }
    }
    if ((dp[(i + 1) * cols + j] ?? 0) >= (dp[i * cols + j + 1] ?? 0)) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return out;
}

/**
 * Runs the plain word diff between `oldKeys` and `collapsedKeys`. Only if an old inline piece is
 * left unmatched AND the same canonical label stands unmatched in `collapsedKeys`, pairs matching
 * inline labels in order (monotonic, preferring plain-diff matches on duplicate ties) and returns
 * `held: true`.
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

  const heldMatches = alignInlinesPreferPlain(oldInlines, newInlines, plainMatches);
  return { matches: heldMatches, held: heldMatches.length > 0 };
}
