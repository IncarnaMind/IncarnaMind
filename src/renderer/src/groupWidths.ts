/** Below this window width the groups share one strip. */
const WINDOW_MERGE_BELOW = 1000;
/** Below this card width the groups share one strip: the card a 1,000px window gives beside the sidebar. */
const CARD_MERGE_BELOW = 736;
/**
 * A group's least width: a Note's strip at rest, tight (`useTabStripFit`), its shown tab at its
 * least width. The tab with its list's 10px each side (152), "+" (24), the check's room with the
 * controls' margins (94), the ⋯ (32) and the strip's end (4), as styles.css draws them; in both
 * languages, since a tight strip shows no words but the tab's. The first group also keeps its
 * `lead` before its tabs, and the last its `trail` for Windows' window buttons (#4163).
 */
export const GROUP_MIN_WIDTH = 306;

/**
 * Whether the groups share one strip: in a narrow window, or when the card is
 * narrower than a 1,000px window gives it, or too narrow to give each of the
 * `groups` its least width, the first its `lead` and the last its `trail` too,
 * and the 1px dividers between them: they merge rather than squeeze. Before
 * the card is measured, only the window counts.
 */
export const groupsMergedAt = (
  windowWidth: number,
  cardWidth: number | null,
  groups = 1,
  lead = 0,
  trail = 0,
): boolean =>
  windowWidth < WINDOW_MERGE_BELOW ||
  (cardWidth !== null &&
    (cardWidth < CARD_MERGE_BELOW ||
      (groups > 1 && cardWidth < groups * (GROUP_MIN_WIDTH + 1) - 1 + lead + trail)));

/** The least widths two groups side by side can be dragged to; short of room for both, half each. */
export const leastOfPair = (least: number, leastAfter: number, pair: number): [number, number] => {
  const half = least + leastAfter > pair ? Math.floor(pair / 2) : pair;
  return [Math.min(least, half), Math.min(leastAfter, half)];
};

/**
 * The groups' shares of `room` px with each group at its `least` px or wider, what they lack taken
 * from the groups wider than they need, the widest giving most. The shares given back sum to 1;
 * where `room` can't hold every group's least, they are given back as they came.
 */
export function sharesWithLeast(
  shares: readonly number[],
  least: readonly number[],
  room: number,
): number[] {
  const total = shares.reduce((sum, share) => sum + share, 0);
  if (total <= 0 || least.reduce((sum, each) => sum + each, 0) > room) return [...shares];
  const widths = shares.map((share) => (share / total) * room);
  const short = widths.reduce(
    (sum, width, index) => sum + Math.max(0, (least[index] ?? 0) - width),
    0,
  );
  if (short <= 0) return [...shares];
  const spare = widths.map((width, index) => Math.max(0, width - (least[index] ?? 0)));
  const all = spare.reduce((sum, each) => sum + each, 0);
  return widths.map(
    (width, index) =>
      (Math.max(width, least[index] ?? 0) - (short * (spare[index] ?? 0)) / all) / room,
  );
}
