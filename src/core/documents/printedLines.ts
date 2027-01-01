import { drawnApart } from "../../shared/drawnApart";
import type { PrintedLine } from "./lineWrap";
import { columnGaps } from "./printedRows";
import { shiftedDigits } from "./tableCells";
import { textItemOf } from "./tables";

/** A footnote's mark is set clearly smaller than its line, and raised above its baseline (#2474). */
const MARK_SIZE = 0.8;
const MARK_RAISE = 0.25;
const MARK_AFTER_NUMBER = /[\p{Nd})）%]$/u;
const ALL_DIGITS = /^\d+$/;

/** A page's lines as its text layer prints them, each with where it sits. */
export function printedLines(items: readonly object[]): PrintedLine[] {
  const lines: PrintedLine[] = [];
  let text = "";
  let right = 0;
  let size = 0;
  let baseline: number | null = null;
  let left = Number.POSITIVE_INFINITY;
  let levelBaseline: number | null = null;
  let pieces: { left: number; right: number }[] = [];
  let before: object | undefined;
  const end = () => {
    lines.push({
      text,
      size,
      right,
      ...(levelBaseline !== null && {
        left,
        baseline: levelBaseline,
        gaps: columnGaps(pieces, size),
      }),
    });
    text = "";
    right = 0;
    size = 0;
    baseline = null;
    left = Number.POSITIVE_INFINITY;
    levelBaseline = null;
    pieces = [];
    before = undefined;
  };
  for (const item of items) {
    // Marked-content boundaries carry no text.
    if (!("str" in item) || typeof item.str !== "string") continue;
    const read = item.str.replaceAll("\u0000", "").replace(/\r\n?/g, "\n");
    const placed = textItemOf(item);
    // Read as plain digits, a raised mark after an amount would make it 1,240.501 (#2474), the
    // way a table row's mark is a footnote's and not a digit (#448).
    const mark =
      placed !== null &&
      baseline !== null &&
      size > 0 &&
      ALL_DIGITS.test(placed.str.trim()) &&
      placed.fontSize <= size * MARK_SIZE &&
      placed.baseline - baseline >= placed.size * MARK_RAISE &&
      MARK_AFTER_NUMBER.test(text);
    if (/\S$/.test(text) && /^\S/.test(read) && drawnApart(before, item)) text += " ";
    if (read.trim() !== "") before = item;
    text += mark ? shiftedDigits(read, true) : read;
    // A line set at an angle has no edges to compare, but its size still tells a heading from the
    // text under it, so only the edges are left out.
    if (placed && placed.str.trim() !== "") {
      size = Math.max(size, placed.fontSize);
      baseline ??= placed.baseline;
      if (placed.level) {
        right = Math.max(right, placed.x + placed.width);
        left = Math.min(left, placed.x);
        pieces.push({ left: placed.x, right: placed.x + placed.width });
        levelBaseline ??= placed.baseline;
      }
    }
    if ("hasEOL" in item && item.hasEOL === true) end();
  }
  end();
  return lines;
}
