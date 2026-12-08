/**
 * Matching many quotes against one sequence of text pieces (such as every claim of a checked
 * file against its drawn DOM) without re-normalising the document text or scanning every piece
 * for each quote.
 */
import { FOOTNOTE_MARK_CHAR } from "./figures";
import {
  findNeedle,
  matchAt,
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

/** A span to wrap inside one text piece. */
export interface PieceSpan {
  item: number;
  partIndex: number;
  start: number;
  end: number;
}

/**
 * Resolves any partially crossing spans on one text piece by splitting the later span at the
 * enclosing ancestor's end so every pair of spans is disjoint or properly nested.
 */
export function nestPieceSpans<T extends PieceSpan>(raw: readonly T[]): T[] {
  const queue = [...raw].sort((a, b) => a.start - b.start || b.end - a.end || a.item - b.item);
  const out: T[] = [];
  const openEnds: number[] = [];
  let cursor = 0;
  while (cursor < queue.length) {
    const span = queue[cursor] as T;
    cursor += 1;
    while (openEnds.length > 0 && (openEnds[openEnds.length - 1] as number) <= span.start) {
      openEnds.pop();
    }
    const limit = openEnds[openEnds.length - 1];
    if (limit !== undefined && span.end > limit) {
      out.push({ ...span, end: limit });
      openEnds.push(limit);
      const tail: T = { ...span, start: limit };
      let insertAt = cursor;
      while (insertAt < queue.length) {
        const next = queue[insertAt] as T;
        const cmp = next.start - tail.start || tail.end - next.end || next.item - tail.item;
        if (cmp > 0) break;
        insertAt += 1;
      }
      queue.splice(insertAt, 0, tail);
    } else {
      out.push(span);
      openEnds.push(span.end);
    }
  }
  return out;
}

interface OptionalUnit {
  index: number;
  removed: boolean;
  beforeChar: string;
  afterChar: string;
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
 * Matches of `needle` that cross an optional line-end hyphen in a way `liveChars.indexOf`
 * wouldn't see (e.g. quoting "inter-national" against "inter-\\nnational", or "foobar" against
 * a compound "foo-\\nBar"). Scans only a `needle.length`-unit window around each triggered hyphen.
 */
function optionalCrossings(
  units: Units,
  needle: string,
  optionals: readonly OptionalUnit[],
): { first: number; last: number }[] {
  const hits: { first: number; last: number }[] = [];
  if (optionals.length === 0) return hits;
  const firstChar = needle[0];
  if (!firstChar) return hits;
  const seen = new Set<number>();
  for (const opt of optionals) {
    const triggered = opt.removed
      ? needle.includes(`${opt.beforeChar}-`)
      : needle.includes(`${opt.beforeChar}${opt.afterChar}`) || needle.includes("- ");
    if (!triggered) continue;
    let start = opt.index;
    let liveLeft = needle.length;
    while (start > 0 && liveLeft > 0) {
      start -= 1;
      if (!units[start]?.removed) liveLeft -= 1;
    }
    for (let first = start; first <= opt.index; first++) {
      if (seen.has(first)) continue;
      const unit = units[first];
      if (!unit || unit.removed || unit.char !== firstChar) continue;
      const last = matchAt(units, needle, first);
      if (last >= opt.index) {
        seen.add(first);
        hits.push({ first, last });
      }
    }
  }
  hits.sort((a, b) => a.first - b.first);
  return hits;
}

/**
 * Prepares `pieces` once so many quotes can be matched against them in O(log P) piece lookup
 * and fast substring search over the normalised text, even when a paragraph ends in "-".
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

  let liveCount = 0;
  const optionals: OptionalUnit[] = [];
  for (let index = 0; index < units.length; index++) {
    const unit = units[index];
    if (!unit) continue;
    if (!unit.removed) liveCount += 1;
    if (unit.optional) {
      let beforeChar = "";
      for (let b = index - 1; b >= 0; b--) {
        if (!units[b]?.removed) {
          beforeChar = units[b]?.char ?? "";
          break;
        }
      }
      let afterChar = "";
      for (let a = index + 1; a < units.length; a++) {
        if (!units[a]?.removed) {
          afterChar = units[a]?.char ?? "";
          break;
        }
      }
      optionals.push({ index, removed: Boolean(unit.removed), beforeChar, afterChar });
    }
  }

  const chars: string[] = new Array(liveCount);
  const liveUnitIdx = new Int32Array(liveCount);
  let cursor = 0;
  for (let index = 0; index < units.length; index++) {
    const unit = units[index];
    if (!unit || unit.removed) continue;
    chars[cursor] = unit.char;
    liveUnitIdx[cursor] = index;
    cursor += 1;
  }
  const liveChars = chars.join("");

  const findWithFallback = (
    needle: string,
    accept?: (ranges: PieceRange[]) => boolean,
  ): PieceRange[] | null => {
    const acceptRanges = accept
      ? (ranges: readonly TextRange[]) => accept(rangesToPieces(pieces, offsets, ranges))
      : undefined;
    let found = findNeedle(units, needle, undefined, false, acceptRanges);
    if ((!found || found === "ambiguous") && acceptRanges) {
      found = findNeedle(units, needle);
    }
    if (!found || found === "ambiguous") return null;
    return rangesToPieces(pieces, offsets, found);
  };

  return {
    find(quote: string, accept?: (ranges: PieceRange[]) => boolean): PieceRange[] | null {
      const needle = needleOf(quote);
      if (!needle) return null;
      if (needle.includes(FOOTNOTE_MARK_CHAR)) return findWithFallback(needle, accept);

      const extra = optionalCrossings(units, needle, optionals);
      let extraIdx = 0;
      let from = 0;
      let firstMatch: PieceRange[] | null = null;
      let lastStart = -1;
      let lastEnd = -1;

      const consider = (firstIdx: number, lastIdx: number): PieceRange[] | null => {
        const first = units[firstIdx];
        const last = units[lastIdx];
        if (!first || !last) return null;
        if (first.start === lastStart && last.end === lastEnd) return null;
        lastStart = first.start;
        lastEnd = last.end;
        const ranges = rangesToPieces(pieces, offsets, [{ start: first.start, end: last.end }]);
        firstMatch ??= ranges;
        return !accept || accept(ranges) ? ranges : null;
      };

      while (from <= liveChars.length - needle.length || extraIdx < extra.length) {
        const at = from <= liveChars.length - needle.length ? liveChars.indexOf(needle, from) : -1;
        const liveFirst = at >= 0 ? (liveUnitIdx[at] as number) : Number.POSITIVE_INFINITY;
        const nextExtra = extra[extraIdx];
        if (nextExtra && nextExtra.first <= liveFirst) {
          extraIdx += 1;
          const hit = consider(nextExtra.first, nextExtra.last);
          if (hit) return hit;
          continue;
        }
        if (at < 0) break;
        const hit = consider(liveFirst, liveUnitIdx[at + needle.length - 1] as number);
        if (hit) return hit;
        from = at + 1;
      }
      if (firstMatch) return firstMatch;
      if (!needle.includes("...")) return null;
      return findWithFallback(needle, accept);
    },
  };
}
