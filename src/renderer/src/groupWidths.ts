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
