/**
 * Linear-time range splicing and bounded-window direct matching for `stripWrittenSegments` (#4392).
 */
import { type StripWorkStats, startsWithCounted, zMatch } from "./replyWritingMatch";

const GLUE_PUNCT = /[\s：:，,。！？；—\-(（[]/;

function leadingNewlines(text: string): number {
  let count = 0;
  while (count < text.length && text.charCodeAt(count) === 10) count += 1;
  return count;
}

function trailingNewlines(text: string): number {
  let count = 0;
  while (count < text.length && text.charCodeAt(text.length - 1 - count) === 10) count += 1;
  return count;
}

/**
 * Splices out sorted non-overlapping `removals` in O(`text.length`) time while preserving the exact
 * whitespace/newline collapsing semantics of removing each range right-to-left (#4392).
 */
export function spliceRemovedRanges(
  text: string,
  removals: readonly { start: number; end: number }[],
): string {
  if (removals.length === 0) return text.replace(/\n{3,}/g, "\n\n").trim();
  const kept: string[] = [];
  let cursor = 0;
  for (const range of removals) {
    kept.push(text.slice(cursor, range.start));
    cursor = range.end;
  }
  kept.push(text.slice(cursor));

  const out: string[] = [];
  let rightNonWs = false;
  let leadNl = 0;
  for (let i = kept.length - 1; i >= 0; i -= 1) {
    const piece = kept[i] ?? "";
    if (!rightNonWs) {
      if (piece.trim() === "") continue;
      rightNonWs = true;
      const trimmedRight = piece.replace(/\s+$/, "");
      leadNl = leadingNewlines(trimmedRight);
      out.push(trimmedRight.slice(leadNl));
      continue;
    }
    if (piece === "") continue;
    const trailNl = trailingNewlines(piece);
    if (trailNl === piece.length) {
      // Pure newline pieces fold into `leadNl` in O(1) without rewriting already-emitted pieces.
      leadNl = trailNl >= 2 || leadNl >= 2 || (trailNl >= 1 && leadNl >= 1) ? 2 : 1;
      continue;
    }
    if (trailNl > 0 || leadNl > 0) {
      const sep = trailNl >= 2 || leadNl >= 2 || (trailNl >= 1 && leadNl >= 1) ? "\n\n" : "\n";
      out.push(sep);
    }
    const stem = trailNl > 0 ? piece.slice(0, piece.length - trailNl) : piece;
    leadNl = leadingNewlines(stem);
    if (stem.length > leadNl) out.push(stem.slice(leadNl));
  }
  return out
    .reverse()
    .join("")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

type StartsWithProse = (at: number) => boolean;

/**
 * Whether the next prose starts at a position: each answer O(1) inside `[from, end)` after one
 * Z-match over that range, so candidates in a window never compare the prose again (#4392).
 */
function proseStartsIn(
  raw: string,
  nextProse: string | null,
  from: number,
  end: number,
  stats?: StripWorkStats,
): StartsWithProse {
  if (nextProse === null || nextProse.length === 0) return () => false;
  const pLen = nextProse.length;
  const limit = Math.min(raw.length, end + pLen);
  let lcp: Int32Array | null = null;
  return (at) => {
    if (at < from || at + pLen > limit) return startsWithCounted(raw, nextProse, at, stats);
    lcp ??= zMatch(nextProse, raw, from, stats, limit);
    return lcp[at - from] === pLen;
  };
}

function directBoundariesOk(
  raw: string,
  idx: number,
  endIdx: number,
  pos: number,
  nextNonWs: Int32Array,
  proseAt: StartsWithProse,
): boolean {
  const rLen = raw.length;
  const immediatelyAfterAnchor = (nextNonWs[pos] ?? rLen) >= idx;
  const lineOrEndBefore = idx === 0 || raw.charCodeAt(idx - 1) === 10;
  const lineOrEndAfter = endIdx === rLen || raw.charCodeAt(endIdx) === 10;
  const needProse = !lineOrEndAfter || (!lineOrEndBefore && !immediatelyAfterAnchor);
  const followedByNextProse = needProse && proseAt(nextNonWs[endIdx] ?? rLen);
  const beforeOk =
    lineOrEndBefore ||
    immediatelyAfterAnchor ||
    (followedByNextProse && (pos > 0 || GLUE_PUNCT.test(raw[idx - 1] ?? "")));
  if (!beforeOk) return false;
  if (lineOrEndAfter) return true;
  return followedByNextProse && !proseAt(idx);
}

/**
 * Finds the first boundary-valid occurrence of `target` in `raw` starting at `pos` using a
 * per-part expanding window so sequential parts run in O(`target.length`) time (#4392).
 */
export function findDirectMatchBounded(
  raw: string,
  target: string,
  pos: number,
  nextNonWs: Int32Array,
  nextProse: string | null,
  stats?: StripWorkStats,
): { match: { start: number; end: number } | null; fullLcp?: Int32Array } {
  const targetLen = target.length;
  const rLen = raw.length;
  if (targetLen === 0 || pos + targetLen > rLen) return { match: null };

  const anchor = nextNonWs[pos] ?? rLen;
  if (
    anchor + targetLen <= rLen &&
    startsWithCounted(raw, target, anchor, stats) &&
    directBoundariesOk(raw, anchor, anchor + targetLen, pos, nextNonWs, (at) =>
      nextProse ? startsWithCounted(raw, nextProse, at, stats) : false,
    )
  ) {
    return { match: { start: anchor, end: anchor + targetLen } };
  }

  let scanFrom = pos;
  let windowLen = Math.max(targetLen * 4, 512);
  while (scanFrom + targetLen <= rLen) {
    const scanEnd = Math.min(rLen, scanFrom + windowLen);
    const lcp = zMatch(target, raw, scanFrom, stats, scanEnd);
    const maxI = scanEnd - scanFrom - targetLen;
    const proseAt = proseStartsIn(raw, nextProse, scanFrom, scanEnd, stats);
    for (let i = 0; i <= maxI; i += 1) {
      if (lcp[i] !== targetLen) continue;
      const idx = scanFrom + i;
      if (directBoundariesOk(raw, idx, idx + targetLen, pos, nextNonWs, proseAt)) {
        return {
          match: { start: idx, end: idx + targetLen },
          ...(scanFrom === pos && scanEnd === rLen && { fullLcp: lcp }),
        };
      }
    }
    if (scanEnd >= rLen) {
      return { match: null, ...(scanFrom === pos && { fullLcp: lcp }) };
    }
    scanFrom = Math.max(scanFrom + 1, scanEnd - targetLen + 1);
    windowLen *= 2;
  }
  return { match: null };
}
