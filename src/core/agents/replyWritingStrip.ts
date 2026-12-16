import {
  buildMaxProseSnapInFinal,
  buildNextNonWs,
  buildNextProseIndex,
  buildPrevNonWsEnd,
  type NextProseIndex,
  type StripWorkStats,
  trimmedPrefixLengths,
  zMatch,
} from "./replyWritingMatch";
import type { ReplySegment, ReplyWritingPart } from "./replyWritingTypes";

export type { StripWorkStats } from "./replyWritingMatch";

const GLUE_PUNCT = /[\s：:，,。！？；—\-(（[]/;

function spliceRemovedRanges(
  text: string,
  removals: readonly { start: number; end: number }[],
): string {
  let out = text;
  for (let i = removals.length - 1; i >= 0; i -= 1) {
    const range = removals[i];
    if (!range) continue;
    const before = out.slice(0, range.start);
    const after = out.slice(range.end);
    if (before.trim() === "") {
      out = after.replace(/^\s+/, "");
    } else if (after.trim() === "") {
      out = before.replace(/\s+$/, "");
    } else if (before.endsWith("\n") || after.startsWith("\n")) {
      const sep =
        before.endsWith("\n\n") ||
        after.startsWith("\n\n") ||
        (before.endsWith("\n") && after.startsWith("\n"))
          ? "\n\n"
          : "\n";
      out = `${before.replace(/\n+$/, "")}${sep}${after.replace(/^\n+/, "")}`;
    } else {
      out = `${before}${after}`;
    }
  }
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

function findDirectMatch(
  raw: string,
  targetLen: number,
  pos: number,
  lcp: Int32Array,
  nextNonWs: Int32Array,
  proseIdx: NextProseIndex | null,
): { start: number; end: number } | null {
  const rLen = raw.length;
  const maxIdx = rLen - targetLen;
  for (let idx = pos; idx <= maxIdx; idx += 1) {
    if (lcp[idx - pos] !== targetLen) continue;
    const endIdx = idx + targetLen;
    const immediatelyAfterAnchor = (nextNonWs[pos] ?? rLen) >= idx;
    const lineOrEndBefore = idx === 0 || raw.charCodeAt(idx - 1) === 10;
    const lineOrEndAfter = endIdx === rLen || raw.charCodeAt(endIdx) === 10;
    const followedByNextProse =
      proseIdx !== null && proseIdx.starts[nextNonWs[endIdx] ?? rLen] === 1;
    const beforeOk =
      lineOrEndBefore ||
      immediatelyAfterAnchor ||
      (followedByNextProse && (pos > 0 || GLUE_PUNCT.test(raw[idx - 1] ?? "")));
    const afterOk =
      lineOrEndAfter || (followedByNextProse && proseIdx !== null && proseIdx.starts[idx] === 0);
    if (beforeOk && afterOk) return { start: idx, end: endIdx };
  }
  return null;
}

/** Deduplicated trimmed snapshots of a streamed writing part, from shortest prefix to final text (#4392). */
export function partSnapshots(part: ReplyWritingPart): string[] {
  const { finalText, lens } = trimmedPrefixLengths(part);
  return lens.map((len) => finalText.slice(0, len));
}

function stripWritingPart(
  raw: string,
  part: ReplyWritingPart,
  pos: number,
  nextNonWs: Int32Array,
  prevNonWsEnd: Int32Array,
  proseIdx: NextProseIndex | null,
  removals: { start: number; end: number }[],
  stats?: StripWorkStats,
): number {
  const { finalText, lens } = trimmedPrefixLengths(part);
  const fLen = finalText.length;
  if (fLen === 0 || lens.length === 0) return pos;

  const lcp = zMatch(finalText, raw, pos, stats);
  const direct = findDirectMatch(raw, fLen, pos, lcp, nextNonWs, proseIdx);
  const hasPrefixes = (part.prefixLengths?.length ?? 0) > 0;
  const rLen = raw.length;
  if (direct && (!hasPrefixes || (nextNonWs[pos] ?? rLen) >= direct.start)) {
    removals.push(direct);
    return direct.end;
  }

  const firstLen = lens[0] ?? fLen;
  let hasFirst = false;
  for (let i = 0; i < lcp.length; i += 1) {
    if ((lcp[i] ?? 0) >= firstLen) {
      hasFirst = true;
      break;
    }
  }
  if (!hasFirst) return pos;

  const isSnapLen = new Uint8Array(fLen + 1);
  const snapIndexByLen = new Int32Array(fLen + 1).fill(-1);
  for (let k = 0; k < lens.length; k += 1) {
    const len = lens[k];
    if (len !== undefined) {
      isSnapLen[len] = 1;
      snapIndexByLen[len] = k;
    }
  }

  const maxLineSnap = new Int32Array(fLen + 1);
  for (let x = 1; x <= fLen; x += 1) {
    const prevLen = x - 1;
    maxLineSnap[x] =
      prevLen > 0 && isSnapLen[prevLen] === 1 && finalText.charCodeAt(prevLen) === 10
        ? prevLen
        : (maxLineSnap[x - 1] ?? 0);
  }
  const maxProseSnap =
    proseIdx !== null ? buildMaxProseSnapInFinal(finalText, isSnapLen, proseIdx.text, stats) : null;

  let cursor = pos;
  let minK = 0;
  const maxPrefixStart = direct ? direct.start : Number.POSITIVE_INFINITY;
  for (let idx = pos; idx < rLen && minK < lens.length; idx += 1) {
    const matchLen = lcp[idx - pos] ?? 0;
    const minLen = lens[minK] ?? fLen;
    if (matchLen < minLen) continue;

    const beforeAlwaysOk =
      idx === 0 || raw.charCodeAt(idx - 1) === 10 || (nextNonWs[cursor] ?? rLen) >= idx;
    const beforeWithProseOk =
      proseIdx !== null && (cursor > 0 || GLUE_PUNCT.test(raw[idx - 1] ?? ""));
    if (!beforeAlwaysOk && !beforeWithProseOk) continue;

    const endMatch = idx + matchLen;
    const bestLineL =
      isSnapLen[matchLen] === 1 && (endMatch === rLen || raw.charCodeAt(endMatch) === 10)
        ? matchLen
        : (maxLineSnap[matchLen] ?? 0);

    let bestProseL = 0;
    if (proseIdx !== null && proseIdx.starts[idx] === 0) {
      const pAfter = nextNonWs[endMatch] ?? rLen;
      if (pAfter < rLen && proseIdx.starts[pAfter] === 1) {
        const eAfter = prevNonWsEnd[pAfter] ?? 0;
        if (eAfter > idx && eAfter <= endMatch && isSnapLen[eAfter - idx] === 1) {
          bestProseL = eAfter - idx;
        }
      }
      const inFinal = maxProseSnap?.[matchLen] ?? 0;
      if (inFinal > bestProseL) bestProseL = inFinal;
      if (endMatch > idx) {
        const pLen = proseIdx.text.length;
        for (let pi = proseIdx.prevIdx[endMatch - 1] ?? -1; pi >= 0; pi -= 1) {
          const p = proseIdx.positions[pi] ?? -1;
          if (p <= idx || p + pLen <= endMatch) break;
          const eStraddle = prevNonWsEnd[p] ?? 0;
          if (eStraddle > idx && eStraddle <= endMatch && isSnapLen[eStraddle - idx] === 1) {
            if (eStraddle - idx > bestProseL) bestProseL = eStraddle - idx;
            break;
          }
        }
      }
    }

    const bestShadowL = bestLineL > bestProseL ? bestLineL : bestProseL;
    const bestValidL = beforeAlwaysOk ? bestShadowL : bestProseL;
    if (bestValidL === 0 || bestValidL < bestShadowL) continue;

    const k = snapIndexByLen[bestValidL] ?? -1;
    const isFinal = k === lens.length - 1;
    if (k < minK || (!isFinal && idx >= maxPrefixStart)) continue;

    removals.push({ start: idx, end: idx + bestValidL });
    cursor = idx + bestValidL;
    minK = k + 1;
    idx = cursor - 1;
  }
  return cursor;
}

/**
 * Removes each written segment at its recorded position in the reply stream (at most once per
 * writing), leaving earlier and later prose — including closing sentences that repeat words from
 * the writing — untouched (#4392).
 */
export function stripWrittenSegments(
  reply: string,
  segments: readonly ReplySegment[],
  stats?: StripWorkStats,
): string {
  const raw = reply.trim();
  if (raw === "") return "";
  const nonEmpty = segments
    .map((seg) => ({
      kind: seg.kind,
      text: seg.text.trim(),
      parts: (seg.parts ?? []).filter((each) => each.text.trim() !== ""),
    }))
    .filter((seg) => seg.text !== "");
  const lastWriteIdx = nonEmpty.findLastIndex((seg) => seg.kind === "writing");
  if (lastWriteIdx === -1) return raw;

  const allProse = nonEmpty.filter((seg) => seg.kind === "prose").map((seg) => seg.text);
  const postProse = nonEmpty
    .slice(lastWriteIdx + 1)
    .filter((seg) => seg.kind === "prose")
    .map((seg) => seg.text);
  const matchesJoined = (parts: readonly string[]) =>
    parts.length > 0 &&
    (raw === parts.join("\n\n") ||
      raw === parts.join("\n") ||
      raw === parts.join(" ") ||
      raw === parts.join(""));
  if (
    matchesJoined(allProse) ||
    (postProse.length > 0 && (raw === postProse.at(-1) || matchesJoined(postProse)))
  ) {
    return raw;
  }

  const nextNonWs = buildNextNonWs(raw);
  const prevNonWsEnd = buildPrevNonWsEnd(raw);
  let pos = 0;
  const removals: { start: number; end: number }[] = [];
  for (let i = 0; i < nonEmpty.length; i += 1) {
    const seg = nonEmpty[i];
    if (!seg) continue;
    if (seg.kind === "prose") {
      let nextPos = -1;
      if (stats) {
        const lcp = zMatch(seg.text, raw, pos, stats);
        const found = lcp.indexOf(seg.text.length);
        if (found !== -1) nextPos = pos + found + seg.text.length;
      } else {
        const idx = raw.indexOf(seg.text, pos);
        if (idx !== -1) nextPos = idx + seg.text.length;
      }
      if (nextPos !== -1) {
        // In a last-part-only final reply whose writing starts with the same sentence just said,
        // advancing past the prose match would skip the only copy of the writing (#4392).
        const nextWriting = nonEmpty.slice(i + 1).find((each) => each.kind === "writing");
        if (
          !nextWriting ||
          raw.indexOf(nextWriting.text, pos) === -1 ||
          raw.indexOf(nextWriting.text, nextPos) !== -1
        ) {
          pos = nextPos;
        }
      }
      continue;
    }
    const nextProse = nonEmpty.slice(i + 1).find((each) => each.kind === "prose")?.text ?? null;
    const proseIdx = buildNextProseIndex(raw, pos, nextProse, stats);
    const singleSamePart = seg.parts.length === 1 && seg.parts[0]?.text.trim() === seg.text;
    if (!singleSamePart) {
      const hasPrefixes = seg.parts.some((each) => (each.prefixLengths?.length ?? 0) > 0);
      const wholeLcp = zMatch(seg.text, raw, pos, stats);
      const whole = findDirectMatch(raw, seg.text.length, pos, wholeLcp, nextNonWs, proseIdx);
      if (whole && (!hasPrefixes || (nextNonWs[pos] ?? raw.length) >= whole.start)) {
        removals.push(whole);
        pos = whole.end;
        continue;
      }
    }
    const parts = seg.parts.length > 0 ? seg.parts : [{ text: seg.text }];
    for (const part of parts) {
      pos = stripWritingPart(raw, part, pos, nextNonWs, prevNonWsEnd, proseIdx, removals, stats);
    }
  }
  return removals.length === 0 ? raw : spliceRemovedRanges(raw, removals);
}
