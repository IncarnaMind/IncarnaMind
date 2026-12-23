import type { Fragment } from "@tiptap/pm/model";

/**
 * The change that turns `from` into `to`, as where it starts and ends in
 * each: unchanged text before and after stays as it is, with its marks and
 * the Citations in it.
 */
export function contentDifference(from: Fragment, to: Fragment) {
  const start = from.findDiffStart(to);
  if (start === null) return null;
  const end = from.findDiffEnd(to);
  if (!end) return null;
  let { a: endFrom, b: endTo } = end;
  // Repeated text can make the two ends overlap the start: move them past it.
  const overlap = start - Math.min(endFrom, endTo);
  if (overlap > 0) {
    endFrom += overlap;
    endTo += overlap;
  }
  return { start, endFrom, endTo };
}
