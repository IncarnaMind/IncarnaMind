/**
 * Matching many quotes against one sequence of text pieces (such as every claim of a checked
 * file against its drawn DOM) without re-normalising the document text or scanning every piece
 * for each quote.
 */
import { FOOTNOTE_MARK_CHAR } from "./figures";
import {
  findNeedle,
  needleOf,
  type PieceRange,
  type TextPiece,
  type TextRange,
  textUnits,
  type Units,
} from "./quoteMatch";

export interface PreparedPieces {
  find(quote: string, accept?: (ranges: PieceRange[]) => boolean): PieceRange[] | null;
}

/** Binary search for the first piece whose end offset is greater than `pos`. */
function firstPieceAt(
  offsets: readonly number[],
  pieces: readonly TextPiece[],
  pos: number,
): number {
  let lo = 0;
  let hi = pieces.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const end = (offsets[mid] as number) + (pieces[mid] as TextPiece).text.length;
    if (end <= pos) lo = mid + 1;
    else hi = mid - 1;
  }
  return lo;
}

/** Converts whole-text UTF-16 ranges to piece-relative ranges using binary search on `offsets`. */
function rangesToPieces(
  pieces: readonly TextPiece[],
  offsets: readonly number[],
  ranges: readonly TextRange[],
): PieceRange[] {
  const covered: PieceRange[] = [];
  for (const range of ranges) {
    for (let index = firstPieceAt(offsets, pieces, range.start); index < pieces.length; index++) {
      const offset = offsets[index] as number;
      if (offset >= range.end) break;
      const piece = pieces[index] as TextPiece;
      const start = Math.max(range.start, offset) - offset;
      const end = Math.min(range.end, offset + piece.text.length) - offset;
      if (start < end) covered.push({ piece: index, start, end });
    }
  }
  return covered;
}

/**
 * Prepares `pieces` once so many quotes can be matched against them in O(log P) piece lookup
 * and fast substring search over the normalised text.
 */
export function preparePieces(pieces: readonly TextPiece[]): PreparedPieces {
  const parts: string[] = [];
  const offsets: number[] = new Array(pieces.length);
  let length = 0;
  for (let index = 0; index < pieces.length; index++) {
    const piece = pieces[index] as TextPiece;
    offsets[index] = length;
    parts.push(piece.text);
    length += piece.text.length;
    if (piece.breakAfter) {
      parts.push("\n");
      length += 1;
    }
  }
  const text = parts.join("");
  const units: Units = textUnits(text);

  let hasOptional = false;
  let liveCount = 0;
  for (let index = 0; index < units.length; index++) {
    const unit = units[index];
    if (!unit) continue;
    if (unit.optional) hasOptional = true;
    if (!unit.removed) liveCount += 1;
  }

  let liveChars: string | null = null;
  let liveUnitIdx: Int32Array | null = null;
  if (!hasOptional) {
    const chars: string[] = new Array(liveCount);
    const indices = new Int32Array(liveCount);
    let cursor = 0;
    for (let index = 0; index < units.length; index++) {
      const unit = units[index];
      if (!unit || unit.removed) continue;
      chars[cursor] = unit.char;
      indices[cursor] = index;
      cursor += 1;
    }
    liveChars = chars.join("");
    liveUnitIdx = indices;
  }

  return {
    find(quote: string, accept?: (ranges: PieceRange[]) => boolean): PieceRange[] | null {
      const needle = needleOf(quote);
      if (!needle) return null;
      if (liveChars !== null && liveUnitIdx !== null && !needle.includes(FOOTNOTE_MARK_CHAR)) {
        let from = 0;
        let firstMatch: PieceRange[] | null = null;
        while (from <= liveChars.length - needle.length) {
          const at = liveChars.indexOf(needle, from);
          if (at < 0) break;
          const first = units[liveUnitIdx[at] as number];
          const last = units[liveUnitIdx[at + needle.length - 1] as number];
          if (first && last) {
            const ranges = rangesToPieces(pieces, offsets, [{ start: first.start, end: last.end }]);
            firstMatch ??= ranges;
            if (!accept || accept(ranges)) return ranges;
          }
          from = at + 1;
        }
        if (firstMatch) return firstMatch;
        if (!needle.includes("...")) return null;
      }
      const found = findNeedle(units, needle);
      if (!found || found === "ambiguous") return null;
      return rangesToPieces(pieces, offsets, found);
    },
  };
}
