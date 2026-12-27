import { median } from "./tableCells";

export interface Span {
  left: number;
  right: number;
}

export interface GroupFragment {
  text: string;
  left: number;
  right: number;
  size: number;
}

const overlapping = (fragment: Span, spans: readonly Span[]) =>
  spans.flatMap((span, index) =>
    fragment.left < span.right && span.left < fragment.right ? [index] : [],
  );

/** Whether data columns (`1 .. spans.length - 1`) align on their right edges rather than their left. */
export function isRightAligned(
  bodyRows: readonly (readonly Span[])[],
  spans: readonly Span[],
): boolean {
  let leftSpread = 0;
  let rightSpread = 0;
  for (let col = 1; col < spans.length; col++) {
    const span = spans[col];
    if (!span) continue;
    const cells = bodyRows.flatMap((row) =>
      row.filter(
        (f) => f.left < span.right && span.left < f.right && overlapping(f, spans).length === 1,
      ),
    );
    if (cells.length < 2) continue;
    const ls = cells.map((c) => c.left);
    const rs = cells.map((c) => c.right);
    leftSpread += Math.max(...ls) - Math.min(...ls);
    rightSpread += Math.max(...rs) - Math.min(...rs);
  }
  return leftSpread > rightSpread + 0.5;
}

function rangeBounds(spans: readonly Span[], alignedRight = false) {
  const n = spans.length;
  const diffs = (edge: "left" | "right") =>
    Array.from(
      { length: Math.max(0, n - 2) },
      (_, i) => (spans[i + 2]?.[edge] ?? 0) - (spans[i + 1]?.[edge] ?? 0),
    );
  const leftDiffs = diffs("left");
  const rightDiffs = diffs("right");
  const leftPitch = median(leftDiffs) ?? 0;
  const rightPitch = median(rightDiffs) ?? 0;
  const spread = (xs: readonly number[]) => (xs.length > 0 ? Math.max(...xs) - Math.min(...xs) : 0);
  const rightAligned =
    alignedRight || (rightDiffs.length >= 2 && spread(rightDiffs) < spread(leftDiffs));
  const centerRange = (from: number, to: number): [number, number] => {
    const ink = ((spans[from]?.left ?? 0) + (spans[to]?.right ?? 0)) / 2;
    if (!rightAligned) {
      const rightEdge =
        to < n - 1 ? (spans[to + 1]?.left ?? 0) : (spans[to]?.left ?? 0) + leftPitch;
      const leftBox = ((spans[from]?.left ?? 0) + rightEdge) / 2;
      return [Math.min(ink, leftBox), Math.max(ink, leftBox)];
    }
    const leftEdge =
      from > 1 ? (spans[from - 1]?.right ?? 0) : (spans[from]?.right ?? 0) - rightPitch;
    const rightBox = (leftEdge + (spans[to]?.right ?? 0)) / 2;
    const gapL = ((spans[from - 1]?.right ?? 0) + (spans[from]?.left ?? 0)) / 2;
    const gapR =
      to === n - 1
        ? (spans[to]?.right ?? 0)
        : ((spans[to]?.right ?? 0) + (spans[to + 1]?.left ?? 0)) / 2;
    const gap = (gapL + gapR) / 2;
    return [Math.min(rightBox, gap), Math.max(rightBox, gap)];
  };
  return { leftPitch, rightPitch, rightAligned, centerRange };
}

/** Whether a single upper heading is centred over every data column (`1 .. spans.length - 1`). */
export function spansAllDataColumns(
  fragment: GroupFragment,
  spans: readonly Span[],
  alignedRight = false,
): boolean {
  const n = spans.length;
  const first = spans[1];
  const last = spans[n - 1];
  if (n < 3 || !first || !last) return false;
  if (
    overlapping(fragment, spans).length < n - 1 &&
    (fragment.left >= last.left || fragment.right <= first.right)
  ) {
    return false;
  }
  const { leftPitch, rightPitch, rightAligned, centerRange } = rangeBounds(spans, alignedRight);
  const minLeft = rightAligned
    ? Math.min(first.left - fragment.size, Math.max(spans[0]?.right ?? 0, first.right - rightPitch))
    : first.left - fragment.size;
  const maxRight =
    (rightAligned ? last.right : Math.max(last.right, last.left + leftPitch)) + fragment.size;
  if (fragment.left < minLeft || fragment.right > maxRight) return false;
  const [lo, hi] = centerRange(1, n - 1);
  const mid = (fragment.left + fragment.right) / 2;
  return mid >= lo - fragment.size && mid <= hi + fragment.size;
}

/** Assigns each upper group heading to the contiguous column range `[from, to]` its positions prove, or `null`. */
export function provedGroupSpans(
  groupings: readonly GroupFragment[],
  spans: readonly Span[],
  alignedRight = false,
): [number, number][] | null {
  const n = spans.length;
  const k = groupings.length;
  if (k === 0 || n < 2) return [];
  if (n === 2) return k === 1 ? [[1, 1]] : null;

  if (k >= 2) {
    const starts = groupings.map((g) =>
      spans.findIndex((s, c) => c >= 1 && Math.abs(g.left - s.left) <= g.size && g.left < s.right),
    );
    if (
      starts.every((s, i) => s >= 1 && (i === 0 || s > (starts[i - 1] ?? 0))) &&
      starts.every(
        (_, i) =>
          starts[i + 1] === undefined ||
          (groupings[i]?.right ?? 0) <= (spans[starts[i + 1] ?? 0]?.left ?? 0),
      )
    ) {
      return starts.map((from, i) => [from, (starts[i + 1] ?? n) - 1]);
    }
  }

  const { leftPitch, rightPitch, rightAligned, centerRange } = rangeBounds(spans, alignedRight);
  const fits = (g: GroupFragment, from: number, to: number): boolean => {
    const leftSpan = spans[from];
    const rightSpan = spans[to];
    if (!leftSpan || !rightSpan) return false;
    const minLeft =
      from === 1
        ? rightAligned
          ? Math.min(
              leftSpan.left - g.size,
              Math.max(spans[0]?.right ?? 0, leftSpan.right - rightPitch),
            )
          : leftSpan.left - g.size
        : (spans[from - 1]?.right ?? 0);
    const maxRight =
      to < n - 1
        ? (spans[to + 1]?.left ?? Number.POSITIVE_INFINITY)
        : (rightAligned ? rightSpan.right : Math.max(rightSpan.right, rightSpan.left + leftPitch)) +
          g.size;
    if (g.left < minLeft || g.right > maxRight) return false;
    const over = overlapping(g, spans);
    if (over.length > 0 && over[0] === from && over.at(-1) === to) return true;
    if (from === to) return g.left >= leftSpan.left - g.size && g.right <= rightSpan.right + g.size;
    if (g.left >= rightSpan.left || g.right <= leftSpan.right) return false;
    const [lo, hi] = centerRange(from, to);
    const mid = (g.left + g.right) / 2;
    return mid >= lo - g.size * 1.5 && mid <= hi + g.size * 1.5;
  };

  let found: [number, number][] | null = null;
  let count = 0;
  const search = (gi: number, col: number, acc: [number, number][]): void => {
    if (count > 1) return;
    if (gi === k) {
      if (col === n) {
        found = [...acc];
        count++;
      }
      return;
    }
    const g = groupings[gi];
    if (!g) return;
    for (let end = col; end <= n - (k - gi); end++) {
      if (!fits(g, col, end)) continue;
      acc.push([col, end]);
      search(gi + 1, end + 1, acc);
      acc.pop();
    }
  };
  search(0, 1, []);
  return count === 1 ? found : null;
}
