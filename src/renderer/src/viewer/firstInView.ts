/** Room the Find bar takes over the top of the view: a match under it is out of view. */
export const BAR_CLEARANCE = 56;
/** Up to this many matches, each one's place is looked at; past it that takes too long. */
const LOOK_AT_ALL_UP_TO = 2000;

/** Where a match is, or, not laid out, where the fold it is in opens. */
function placeOf(range: Range): DOMRect {
  const rect = range.getBoundingClientRect();
  const fold =
    rect.height === 0 && range.startContainer.parentElement?.closest("details:not([open])");
  return fold ? fold.getBoundingClientRect() : rect;
}

/** The first range at or below the top of the view, else the first; -1 when there are none. */
export function firstInView(ranges: readonly Range[], scroller: HTMLElement | null): number {
  if (ranges.length === 0) return -1;
  if (!scroller) return 0;
  const top = scroller.getBoundingClientRect().top + BAR_CLEARANCE;
  // A slide's pictures' words come after its own, wherever they stand on it (#5119).
  if (ranges.length <= LOOK_AT_ALL_UP_TO) {
    const found = ranges.findIndex((range) => placeOf(range).bottom >= top);
    return Math.max(0, found);
  }
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const rect = ranges[middle]?.getBoundingClientRect();
    // A match not laid out, as in a slide's folded notes, is where its fold opens: not above.
    if (rect && rect.height > 0 && rect.bottom < top) low = middle + 1;
    else high = middle;
  }
  return low < ranges.length ? low : 0;
}
