/** A run of words on a drawn page. */
export type RunBox = Pick<DOMRect, "left" | "right" | "top" | "bottom">;

/** Nearer the page's left edge than this share of its width, a line is in the page's first column. */
const FIRST_COLUMN = 0.3;
/** Lines that start level make a column; a title set in the middle of the page starts level with none. */
const COLUMN_LINES = 3;
const LEVEL = 3;

const middle = (run: RunBox) => (run.top + run.bottom) / 2;

/**
 * The left edge of the column `line` stands in, when it isn't its page's first; null otherwise.
 * A page's runs are loose text, so a column is what lines share: where they start.
 */
export function columnLeft(line: RunBox, runs: readonly RunBox[], page: RunBox): number | null {
  const height = line.bottom - line.top;
  let start = line.left;
  const onLine = runs
    .filter((run) => run.top < middle(line) && run.bottom > middle(line) && run.left < start)
    .sort((a, b) => b.left - a.left);
  for (const run of onLine) {
    if (start - run.right > height) break;
    start = run.left;
  }
  const isLevel = (left: number) =>
    new Set(
      runs
        .filter((run) => Math.abs(run.left - left) <= LEVEL)
        .map((run) => Math.round(middle(run))),
    ).size >= COLUMN_LINES;
  const edges = runs
    .map(({ left }) => left)
    .filter((left) => left <= start + LEVEL && left >= start - 3 * height && isLevel(left));
  if (edges.length === 0) return null;
  const left = Math.min(...edges);
  return left - page.left >= (page.right - page.left) * FIRST_COLUMN ? left : null;
}
