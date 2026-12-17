import type { ReplyWritingPart } from "./replyWritingTypes";

/** Character-comparison work counter for `stripWrittenSegments` (#4392). */
export interface StripWorkStats {
  comparisons: number;
}

export interface NextProseIndex {
  readonly text: string;
  readonly starts: Uint8Array;
  readonly positions: number[];
  readonly prevIdx: Int32Array;
}

export function isWsCode(code: number): boolean {
  if (code <= 32) return code === 32 || (code >= 9 && code <= 13);
  if (code < 0xa0) return false;
  return (
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

export function buildNextNonWs(text: string): Int32Array {
  const len = text.length;
  const next = new Int32Array(len + 1);
  next[len] = len;
  for (let i = len - 1; i >= 0; i -= 1) {
    next[i] = isWsCode(text.charCodeAt(i)) ? (next[i + 1] ?? len) : i;
  }
  return next;
}

export function buildPrevNonWsEnd(text: string): Int32Array {
  const len = text.length;
  const prev = new Int32Array(len + 1);
  prev[0] = 0;
  for (let i = 1; i <= len; i += 1) {
    prev[i] = isWsCode(text.charCodeAt(i - 1)) ? (prev[i - 1] ?? 0) : i;
  }
  return prev;
}

/**
 * Computes `lcp[i]` = longest common prefix of `pattern` and `text.slice(from + i, limit)` in
 * strict O(`pattern.length + (limit - from)`) character comparisons using the Z-algorithm.
 */
export function zMatch(
  pattern: string,
  text: string,
  from: number,
  stats?: StripWorkStats,
  limit = text.length,
): Int32Array {
  const pLen = pattern.length;
  const end = Math.min(text.length, limit);
  const tLen = Math.max(0, end - from);
  const lcp = new Int32Array(tLen);
  if (pLen === 0 || tLen === 0) return lcp;

  const zPat = new Int32Array(pLen);
  zPat[0] = pLen;
  let l = 0;
  let r = 0;
  for (let i = 1; i < pLen; i += 1) {
    let k = i < r ? Math.min(r - i, zPat[i - l] ?? 0) : 0;
    while (i + k < pLen) {
      if (stats) stats.comparisons += 1;
      if (pattern.charCodeAt(k) !== pattern.charCodeAt(i + k)) break;
      k += 1;
    }
    zPat[i] = k;
    if (i + k > r) {
      l = i;
      r = i + k;
    }
  }

  l = 0;
  r = 0;
  for (let i = 0; i < tLen; i += 1) {
    let k = i < r ? Math.min(r - i, zPat[i - l] ?? 0) : 0;
    while (k < pLen && i + k < tLen) {
      if (stats) stats.comparisons += 1;
      if (pattern.charCodeAt(k) !== text.charCodeAt(from + i + k)) break;
      k += 1;
    }
    lcp[i] = k;
    if (i + k > r) {
      l = i;
      r = i + k;
    }
  }
  return lcp;
}

/** Checks `text.startsWith(needle, at)` while accounting comparisons into `stats` when given. */
export function startsWithCounted(
  text: string,
  needle: string,
  at: number,
  stats?: StripWorkStats,
): boolean {
  const nLen = needle.length;
  if (at < 0 || at + nLen > text.length) return false;
  if (!stats) return text.startsWith(needle, at);
  for (let i = 0; i < nLen; i += 1) {
    stats.comparisons += 1;
    if (text.charCodeAt(at + i) !== needle.charCodeAt(i)) return false;
  }
  return true;
}

/** Finds the first index >= `from` where `needle` appears in `text`, scanning in expanding windows. */
export function findSubstringFrom(
  needle: string,
  text: string,
  from: number,
  nextNonWs: Int32Array,
  stats?: StripWorkStats,
): number {
  const nLen = needle.length;
  const rLen = text.length;
  if (nLen === 0 || from + nLen > rLen) return -1;
  const anchor = nextNonWs[from] ?? rLen;
  if (anchor + nLen <= rLen && startsWithCounted(text, needle, anchor, stats)) return anchor;
  if (!stats) return text.indexOf(needle, from);
  let scanFrom = from;
  let windowLen = Math.max(nLen * 4, 256);
  while (scanFrom + nLen <= rLen) {
    const scanEnd = Math.min(rLen, scanFrom + windowLen);
    const lcp = zMatch(needle, text, scanFrom, stats, scanEnd);
    const maxI = scanEnd - scanFrom - nLen;
    for (let i = 0; i <= maxI; i += 1) {
      if (lcp[i] === nLen) return scanFrom + i;
    }
    if (scanEnd >= rLen) return -1;
    scanFrom = Math.max(scanFrom + 1, scanEnd - nLen + 1);
    windowLen *= 2;
  }
  return -1;
}

export function buildNextProseIndex(
  raw: string,
  pos: number,
  nextProse: string | null,
  stats?: StripWorkStats,
): NextProseIndex | null {
  if (nextProse === null || nextProse.length === 0) return null;
  const rLen = raw.length;
  const starts = new Uint8Array(rLen + 1);
  const positions: number[] = [];
  const lcp = zMatch(nextProse, raw, pos, stats);
  const pLen = nextProse.length;
  for (let i = 0; i < lcp.length; i += 1) {
    if (lcp[i] === pLen) {
      starts[pos + i] = 1;
      positions.push(pos + i);
    }
  }
  const prevIdx = new Int32Array(rLen + 1);
  let cur = -1;
  let ptr = 0;
  for (let i = 0; i <= rLen; i += 1) {
    while (ptr < positions.length && (positions[ptr] ?? rLen + 1) <= i) {
      cur = ptr;
      ptr += 1;
    }
    prevIdx[i] = cur;
  }
  return { text: nextProse, starts, positions, prevIdx };
}

export function trimmedPrefixLengths(part: ReplyWritingPart): {
  finalText: string;
  lens: number[];
} {
  const finalText = part.text.trim();
  if (finalText === "") return { finalText: "", lens: [] };
  const rawPrefixLens = part.prefixLengths;
  if (!rawPrefixLens || rawPrefixLens.length === 0) {
    return { finalText, lens: [finalText.length] };
  }
  const textLen = part.text.length;
  let lead = 0;
  while (lead < textLen && isWsCode(part.text.charCodeAt(lead))) lead += 1;
  const prevNonWsEnd = buildPrevNonWsEnd(part.text);
  const seen = new Uint8Array(finalText.length + 1);
  const lens: number[] = [];
  for (const rawLen of rawPrefixLens) {
    const clamped = rawLen <= 0 ? 0 : rawLen >= textLen ? textLen : rawLen;
    const end = prevNonWsEnd[clamped] ?? 0;
    if (end <= lead) continue;
    const snapLen = end - lead;
    if (snapLen > 0 && snapLen <= finalText.length && seen[snapLen] === 0) {
      seen[snapLen] = 1;
      lens.push(snapLen);
    }
  }
  if (seen[finalText.length] === 0) {
    seen[finalText.length] = 1;
    lens.push(finalText.length);
  }
  lens.sort((a, b) => a - b);
  return { finalText, lens };
}

export function buildMaxProseSnapInFinal(
  finalText: string,
  isSnapLen: Uint8Array,
  nextProse: string,
  stats?: StripWorkStats,
): Int32Array {
  const fLen = finalText.length;
  const pLen = nextProse.length;
  const maxSnap = new Int32Array(fLen + 1);
  if (pLen === 0 || pLen > fLen) return maxSnap;
  const prevNonWsEnd = buildPrevNonWsEnd(finalText);
  const lcp = zMatch(nextProse, finalText, 0, stats);
  for (let q = 0; q <= fLen - pLen; q += 1) {
    if (lcp[q] !== pLen) continue;
    const endPos = prevNonWsEnd[q] ?? 0;
    if (endPos > 0 && isSnapLen[endPos] === 1) {
      const coverEnd = q + pLen;
      if (endPos > (maxSnap[coverEnd] ?? 0)) maxSnap[coverEnd] = endPos;
    }
  }
  for (let x = 1; x <= fLen; x += 1) {
    const prev = maxSnap[x - 1] ?? 0;
    if (prev > (maxSnap[x] ?? 0)) maxSnap[x] = prev;
  }
  return maxSnap;
}
