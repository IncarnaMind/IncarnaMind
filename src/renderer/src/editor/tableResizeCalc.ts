import { roundPx } from "../../../shared/lengthUnits";

function sumOf(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0);
}

/**
 * Distributes `targetTotal` proportionally to `weights`, guaranteeing each column `i` receives at
 * least `minWidths[i]` and the resulting array sums to `max(targetTotal, sum(minWidths))`.
 */
function distributeProportionally(
  weights: readonly number[],
  minWidths: readonly number[],
  targetTotal: number,
): number[] {
  const count = weights.length;
  if (count === 0) return [];
  const mins = minWidths.map((min) => Math.max(1, roundPx(min)));
  const minTotal = sumOf(mins);
  if (targetTotal <= minTotal) return mins;

  const result = new Array<number>(count).fill(0);
  const locked = new Array<boolean>(count).fill(false);
  let remainingTotal = targetTotal;

  for (;;) {
    let freeWeight = 0;
    for (let i = 0; i < count; i++) {
      if (!locked[i]) freeWeight += Math.max(1, weights[i] ?? 1);
    }
    if (freeWeight <= 0) break;

    let newlyLocked = false;
    for (let i = 0; i < count; i++) {
      if (locked[i]) continue;
      const share = (remainingTotal * Math.max(1, weights[i] ?? 1)) / freeWeight;
      const floor = mins[i] as number;
      if (share < floor) {
        result[i] = floor;
        locked[i] = true;
        remainingTotal -= floor;
        newlyLocked = true;
      }
    }
    if (!newlyLocked) {
      let lastFree = -1;
      let used = 0;
      for (let i = 0; i < count; i++) {
        if (locked[i]) {
          used += result[i] as number;
        } else {
          lastFree = i;
        }
      }
      for (let i = 0; i < count; i++) {
        if (locked[i]) continue;
        if (i === lastFree) {
          result[i] = Math.max(mins[i] as number, roundPx(targetTotal - used));
        } else {
          const share = roundPx((remainingTotal * Math.max(1, weights[i] ?? 1)) / freeWeight);
          result[i] = Math.max(mins[i] as number, share);
          used += result[i] as number;
        }
      }
      break;
    }
  }
  return result;
}

/**
 * Resizes column edge `colIndex` by `deltaPx`:
 * - Interior edge (`colIndex < length - 1`): trades width with `colIndex + 1`; table width stays unchanged.
 * - Outer right edge (`colIndex === length - 1`): changes last column and table width, capped at `maxTableWidth`
 *   (without shrinking an already wider imported table on an outward drag).
 */
export function resizeColumnBorder(
  widths: readonly number[],
  colIndex: number,
  deltaPx: number,
  minColWidths: readonly number[],
  maxTableWidth: number,
): number[] {
  const count = widths.length;
  if (colIndex < 0 || colIndex >= count || deltaPx === 0) return [...widths];
  const next = [...widths];
  const minLeft = Math.max(1, roundPx(minColWidths[colIndex] ?? 32));

  if (colIndex < count - 1) {
    const minRight = Math.max(1, roundPx(minColWidths[colIndex + 1] ?? 32));
    const left = widths[colIndex] as number;
    const right = widths[colIndex + 1] as number;
    const pairTotal = left + right;
    const maxLeft = Math.max(minLeft, pairTotal - minRight);
    const clampedLeft = roundPx(Math.min(maxLeft, Math.max(minLeft, left + deltaPx)));
    const clampedRight = roundPx(Math.max(minRight, pairTotal - clampedLeft));
    next[colIndex] = clampedLeft;
    next[colIndex + 1] = clampedRight;
    return next;
  }

  const others = sumOf(widths.slice(0, count - 1));
  const currentLast = widths[colIndex] as number;
  const currentTotal = others + currentLast;
  if (deltaPx > 0 && currentTotal >= maxTableWidth) return next;
  const maxLast =
    deltaPx > 0
      ? Math.max(minLeft, roundPx(maxTableWidth - others))
      : Math.max(minLeft, currentLast);
  next[colIndex] = roundPx(Math.min(maxLast, Math.max(minLeft, currentLast + deltaPx)));
  return next;
}

/**
 * Scales the whole table from its lower-right corner handle by `deltaPx`, keeping every column's
 * share and respecting `minColWidths` and `maxTableWidth`.
 */
export function resizeTableCorner(
  widths: readonly number[],
  deltaPx: number,
  minColWidths: readonly number[],
  maxTableWidth: number,
): number[] {
  if (widths.length === 0 || deltaPx === 0) return [...widths];
  const currentTotal = sumOf(widths);
  const minTotal = sumOf(minColWidths);
  if (deltaPx > 0 && currentTotal >= maxTableWidth) return [...widths];
  if (deltaPx < 0 && currentTotal <= minTotal) return [...widths];
  const targetTotal =
    deltaPx > 0
      ? Math.min(roundPx(maxTableWidth), roundPx(currentTotal + deltaPx))
      : Math.max(roundPx(minTotal), roundPx(currentTotal + deltaPx));
  return distributeProportionally(widths, minColWidths, targetTotal);
}

/**
 * Fits a single column (`colIndex`) to its measured `contentWidth` (double-click on its edge).
 * Interior edges trade width with the column to the right (and expand the table up to `maxTableWidth`
 * only if the right column hits its minimum and the page has room); the outer right edge changes
 * the last column and table width up to `maxTableWidth`.
 */
export function fitColumnToContent(
  widths: readonly number[],
  colIndex: number,
  contentWidth: number,
  minColWidths: readonly number[],
  maxTableWidth: number,
): number[] {
  const count = widths.length;
  if (colIndex < 0 || colIndex >= count) return [...widths];
  const minCol = Math.max(1, roundPx(minColWidths[colIndex] ?? 32));
  const desired = Math.max(minCol, roundPx(contentWidth));
  const current = widths[colIndex] as number;
  if (colIndex === count - 1) {
    return resizeColumnBorder(widths, colIndex, desired - current, minColWidths, maxTableWidth);
  }
  const traded = resizeColumnBorder(
    widths,
    colIndex,
    desired - current,
    minColWidths,
    maxTableWidth,
  );
  const afterTrade = traded[colIndex] as number;
  if (afterTrade >= desired) return traded;
  const total = sumOf(traded);
  const room = Math.max(0, roundPx(maxTableWidth - total));
  if (room <= 0) return traded;
  const extra = Math.min(roundPx(desired - afterTrade), room);
  traded[colIndex] = roundPx(afterTrade + extra);
  return traded;
}

/**
 * Fits every column to its content width, shrinking the table to fit or capping at `maxTableWidth`
 * by scaling excess above `minColWidths` proportionally.
 */
export function fitTableToContent(
  contentWidths: readonly number[],
  minColWidths: readonly number[],
  maxTableWidth: number,
): number[] {
  const count = contentWidths.length;
  if (count === 0) return [];
  const mins = minColWidths.map((min) => Math.max(1, roundPx(min)));
  const desired = contentWidths.map((w, i) => Math.max(mins[i] as number, roundPx(w)));
  const desiredTotal = sumOf(desired);
  if (desiredTotal <= maxTableWidth) return desired;
  return distributeProportionally(desired, mins, roundPx(maxTableWidth));
}

/** Scales columns proportionally to fill `pageWidth`, keeping their shares and respecting `minColWidths`. */
export function fitTableToPage(
  widths: readonly number[],
  minColWidths: readonly number[],
  pageWidth: number,
): number[] {
  if (widths.length === 0) return [];
  const minTotal = sumOf(minColWidths);
  return distributeProportionally(widths, minColWidths, Math.max(roundPx(pageWidth), minTotal));
}

/** Distributes the table's current width equally across all columns. */
export function equalizeColumns(
  widths: readonly number[],
  minColWidths: readonly number[],
): number[] {
  const count = widths.length;
  if (count === 0) return [];
  const total = Math.max(roundPx(sumOf(widths)), roundPx(sumOf(minColWidths)));
  return distributeProportionally(new Array<number>(count).fill(1), minColWidths, total);
}

/**
 * Sets one column (`colIndex`) to an exact typed width. Leaves other columns untouched when the
 * table fits within `maxTableWidth`; if it would overflow, takes excess from neighbouring columns
 * down to their minimum widths and clamps to the maximum room available.
 */
export function setColumnWidthExact(
  widths: readonly number[],
  colIndex: number,
  desiredWidth: number,
  minColWidths: readonly number[],
  maxTableWidth: number,
): number[] {
  const count = widths.length;
  if (colIndex < 0 || colIndex >= count) return [...widths];
  const mins = minColWidths.map((min) => Math.max(1, roundPx(min)));
  const otherMins = sumOf(mins) - (mins[colIndex] as number);
  const maxForCol = Math.max(mins[colIndex] as number, roundPx(maxTableWidth - otherMins));
  const target = roundPx(Math.min(maxForCol, Math.max(mins[colIndex] as number, desiredWidth)));
  const next = [...widths];
  next[colIndex] = target;
  const total = sumOf(next);
  if (total <= maxTableWidth) return next;

  let excess = roundPx(total - maxTableWidth);
  // First take slack from columns to the right, then to the left.
  const order = [
    ...Array.from({ length: count - colIndex - 1 }, (_, k) => colIndex + 1 + k),
    ...Array.from({ length: colIndex }, (_, k) => colIndex - 1 - k),
  ];
  for (const idx of order) {
    if (excess <= 0) break;
    const slack = Math.max(0, roundPx((next[idx] as number) - (mins[idx] as number)));
    const take = Math.min(slack, excess);
    next[idx] = roundPx((next[idx] as number) - take);
    excess = roundPx(excess - take);
  }
  return next;
}

/** Sets the whole table to an exact typed width, keeping column shares. */
export function setTableWidthExact(
  widths: readonly number[],
  desiredTotal: number,
  minColWidths: readonly number[],
  maxTableWidth: number,
): number[] {
  if (widths.length === 0) return [];
  const minTotal = sumOf(minColWidths);
  const target = Math.min(
    roundPx(maxTableWidth),
    Math.max(roundPx(minTotal), roundPx(desiredTotal)),
  );
  return distributeProportionally(widths, minColWidths, target);
}

/** Clamps a row's minimum height to at least `minRowHeight`. */
export function clampRowHeight(heightPx: number, minRowHeight: number): number {
  return Math.max(roundPx(minRowHeight), roundPx(heightPx));
}

/**
 * Computes column widths when a new column is inserted at `insertAt` in a hand-sized table:
 * takes the neighbour's width (or average of both neighbours) and scales down to `maxTableWidth`
 * if adding it would exceed the page's text width.
 */
export function widthsAfterColumnInsert(
  widths: readonly number[],
  insertAt: number,
  maxTableWidth: number,
  minColWidth: number,
): number[] {
  if (widths.length === 0) return [];
  const left = insertAt > 0 ? widths[insertAt - 1] : undefined;
  const right = insertAt < widths.length ? widths[insertAt] : undefined;
  const added =
    left !== undefined && right !== undefined
      ? roundPx((left + right) / 2)
      : roundPx(left ?? right ?? minColWidth);
  const next = [
    ...widths.slice(0, insertAt),
    Math.max(minColWidth, added),
    ...widths.slice(insertAt),
  ];
  const total = sumOf(next);
  if (total <= maxTableWidth) return next;
  const mins = new Array<number>(next.length).fill(minColWidth);
  return distributeProportionally(next, mins, Math.max(roundPx(maxTableWidth), sumOf(mins)));
}
