/**
 * Bounded O(log N) boundary search for height-only resizes of the editor (#1741, #3943).
 *
 * When `editor.view.dom` changes height without changing width (an untouched ResizeObserver height
 * callback, or a block insertion/removal), marks strictly above the change keep their previous
 * positions and marks strictly below shift rigidly by `deltaY`. Binary-searching the sorted marks
 * finds the split in O(log N) box reads instead of wiping `boxes` and rereading every span.
 */

export interface HeightShiftEntry {
  readonly lineTop: number;
  readonly lineBottom: number;
  readonly startLeft: number;
}

export interface HeightShiftBox {
  readonly top: number;
  readonly bottom: number;
  readonly at: number;
}

export interface HeightShiftPlan {
  /** Indices `<= unchangedThrough` stayed at their previous line box (shift = 0). */
  readonly unchangedThrough: number;
  /** Indices `>= shiftedFrom` shifted rigidly by `deltaY`. */
  readonly shiftedFrom: number;
  /** Boxes already read during the search, keyed by entry index, so callers never read them twice. */
  readonly read: ReadonlyMap<number, HeightShiftBox>;
  /** Indices adjacent to the height change whose containing block's cached box should refresh. */
  readonly boundaryIndices: readonly number[];
}

type Classification = "same" | "shifted" | "changed" | "invalid";

const DEFAULT_MAX_BOUNDARY = 24;

export function planHeightShift(
  entries: readonly HeightShiftEntry[],
  deltaY: number,
  readBox: (index: number) => HeightShiftBox | null,
  samePx: (a: number, b: number) => boolean,
  maxBoundary = DEFAULT_MAX_BOUNDARY,
): HeightShiftPlan | null {
  if (entries.length === 0) {
    return { unchangedThrough: -1, shiftedFrom: 0, read: new Map(), boundaryIndices: [] };
  }

  const cache = new Map<number, HeightShiftBox | null>();
  const getBox = (index: number): HeightShiftBox | null => {
    if (cache.has(index)) return cache.get(index) ?? null;
    const box = readBox(index);
    cache.set(index, box);
    return box;
  };

  const classify = (index: number): Classification => {
    const entry = entries[index];
    if (!entry) return "invalid";
    const box = getBox(index);
    if (!box) return "invalid";
    if (!samePx(box.at, entry.startLeft)) return "changed";
    if (samePx(box.top, entry.lineTop) && samePx(box.bottom, entry.lineBottom)) return "same";
    if (samePx(box.top, entry.lineTop + deltaY) && samePx(box.bottom, entry.lineBottom + deltaY)) {
      return "shifted";
    }
    return "changed";
  };

  const validReads = (): ReadonlyMap<number, HeightShiftBox> => {
    const out = new Map<number, HeightShiftBox>();
    for (const [idx, box] of cache) {
      if (box) out.set(idx, box);
    }
    return out;
  };

  const lastIdx = entries.length - 1;
  const lastKind = classify(lastIdx);
  if (lastKind === "invalid") return null;

  if (lastKind === "same") {
    if (lastIdx > 0 && classify(0) !== "same") return null;
    return {
      unchangedThrough: lastIdx,
      shiftedFrom: entries.length,
      read: validReads(),
      boundaryIndices: [lastIdx],
    };
  }

  if (lastKind === "changed") {
    if (lastIdx === 0) {
      return {
        unchangedThrough: -1,
        shiftedFrom: 1,
        read: validReads(),
        boundaryIndices: [0],
      };
    }
    if (classify(0) !== "same") return null;
    let lo = 0;
    let hi = lastIdx;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      const k = classify(mid);
      if (k === "invalid") return null;
      if (k === "same") lo = mid;
      else hi = mid;
    }
    if (lastIdx - lo > maxBoundary) return null;
    return {
      unchangedThrough: lo,
      shiftedFrom: entries.length,
      read: validReads(),
      boundaryIndices: [lo, lo + 1],
    };
  }

  // `lastKind === "shifted"`
  const firstKind = classify(0);
  if (firstKind === "invalid") return null;

  if (firstKind === "shifted") {
    return {
      unchangedThrough: -1,
      shiftedFrom: 0,
      read: validReads(),
      boundaryIndices: [0],
    };
  }

  if (firstKind === "changed") {
    let lo = 0;
    let hi = lastIdx;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      const k = classify(mid);
      if (k === "invalid") return null;
      if (k === "shifted") hi = mid;
      else lo = mid;
    }
    if (hi > maxBoundary) return null;
    return {
      unchangedThrough: -1,
      shiftedFrom: hi,
      read: validReads(),
      boundaryIndices: [0, hi],
    };
  }

  // `firstKind === "same"` and `lastKind === "shifted"`
  let lo = 0;
  let hi = lastIdx;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    const k = classify(mid);
    if (k === "invalid") return null;
    if (k === "same") {
      lo = mid;
    } else if (k === "shifted") {
      hi = mid;
    } else {
      let rightOfSame = mid;
      while (rightOfSame - lo > 1) {
        const m = (lo + rightOfSame) >> 1;
        const mk = classify(m);
        if (mk === "invalid") return null;
        if (mk === "same") lo = m;
        else rightOfSame = m;
      }
      let leftOfShifted = mid;
      while (hi - leftOfShifted > 1) {
        const m = (leftOfShifted + hi) >> 1;
        const mk = classify(m);
        if (mk === "invalid") return null;
        if (mk === "shifted") hi = m;
        else leftOfShifted = m;
      }
      break;
    }
  }

  if (hi - lo - 1 > maxBoundary) return null;
  return {
    unchangedThrough: lo,
    shiftedFrom: hi,
    read: validReads(),
    boundaryIndices: [lo, hi],
  };
}

export interface ShiftAnchorClaim {
  readonly key: string;
  readonly from: number;
  readonly blockId: string | undefined;
}

export interface PriorMeasuredMark {
  readonly lineTop: number;
  readonly lineBottom: number;
  readonly startLeft: number;
  readonly blockId: string | undefined;
  readonly spanEl?: HTMLElement | null;
}

export interface LiveBoxRead {
  readonly box: HeightShiftBox;
  readonly spanEl: HTMLElement | null;
}

export function verifySingleDeltaShift<C extends ShiftAnchorClaim, M extends PriorMeasuredMark>(
  claims: readonly C[],
  afterPos: number,
  deltaY: number,
  last: ReadonlyMap<string, M>,
  readLive: (claim: C, before: M) => LiveBoxRead | null,
  samePx: (a: number, b: number) => boolean,
): boolean {
  let firstAnchor: { claim: C; before: M } | null = null;
  let lastAnchor: { claim: C; before: M } | null = null;
  for (const claim of claims) {
    if (claim.from < afterPos) continue;
    const was = last.get(claim.key);
    if (!was || was.blockId !== claim.blockId) continue;
    if (!firstAnchor) firstAnchor = { claim, before: was };
    lastAnchor = { claim, before: was };
  }
  const verifyAnchor = (anchor: { claim: C; before: M }): boolean => {
    const live = readLive(anchor.claim, anchor.before);
    return (
      live !== null &&
      samePx(live.box.top, anchor.before.lineTop + deltaY) &&
      samePx(live.box.bottom, anchor.before.lineBottom + deltaY) &&
      samePx(live.box.at, anchor.before.startLeft)
    );
  };
  return (
    !firstAnchor ||
    (verifyAnchor(firstAnchor) &&
      (!lastAnchor || lastAnchor === firstAnchor || verifyAnchor(lastAnchor)))
  );
}

export interface ResolvedHeightShift {
  readonly shiftByKey: ReadonlyMap<string, number>;
  readonly readByKey: ReadonlyMap<string, LiveBoxRead>;
  readonly boundaryFroms: readonly number[];
}

export function resolveHeightShift<C extends ShiftAnchorClaim, M extends PriorMeasuredMark>(
  claims: readonly C[],
  excludedRanges: readonly { from: number; to: number | null }[],
  last: ReadonlyMap<string, M>,
  deltaY: number,
  readLive: (claim: C, before: M) => LiveBoxRead | null,
  samePx: (a: number, b: number) => boolean,
): ResolvedHeightShift | null {
  const ordered: {
    key: string;
    from: number;
    lineTop: number;
    lineBottom: number;
    startLeft: number;
    claim: C;
    before: M;
  }[] = [];
  for (const claim of claims) {
    if (excludedRanges.some(({ from, to }) => to !== null && claim.from >= from && claim.from < to))
      continue;
    const was = last.get(claim.key);
    if (!was || was.blockId !== claim.blockId) continue;
    ordered.push({
      key: claim.key,
      from: claim.from,
      lineTop: was.lineTop,
      lineBottom: was.lineBottom,
      startLeft: was.startLeft,
      claim,
      before: was,
    });
  }
  const spans = new Map<number, HTMLElement | null>();
  const plan = planHeightShift(
    ordered,
    deltaY,
    (idx) => {
      const entry = ordered[idx];
      if (!entry) return null;
      const read = readLive(entry.claim, entry.before);
      if (!read) return null;
      spans.set(idx, read.spanEl);
      return read.box;
    },
    samePx,
  );
  if (!plan) return null;
  const shiftByKey = new Map<string, number>();
  const readByKey = new Map<string, LiveBoxRead>();
  for (let i = 0; i < ordered.length; i++) {
    const entry = ordered[i];
    if (!entry) continue;
    if (i <= plan.unchangedThrough) shiftByKey.set(entry.key, 0);
    else if (i >= plan.shiftedFrom) shiftByKey.set(entry.key, deltaY);
    else {
      const box = plan.read.get(i);
      if (box) readByKey.set(entry.key, { box, spanEl: spans.get(i) ?? null });
    }
  }
  const boundaryFroms: number[] = [];
  for (const idx of plan.boundaryIndices) {
    const entry = ordered[idx];
    if (entry) boundaryFroms.push(entry.from);
  }
  return { shiftByKey, readByKey, boundaryFroms };
}
