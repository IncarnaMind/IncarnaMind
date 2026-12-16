import type { ReplySegment, ReplyWritingPart } from "./replyWritingTypes";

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

function findWrittenRange(
  raw: string,
  target: string,
  pos: number,
  nextProse: string | null,
): { start: number; end: number } | null {
  let searchFrom = pos;
  while (searchFrom <= raw.length) {
    const idx = raw.indexOf(target, searchFrom);
    if (idx === -1) break;
    const endIdx = idx + target.length;
    const immediatelyAfterAnchor = raw.slice(pos, idx).trim() === "";
    const lineOrEndBefore = idx === 0 || raw[idx - 1] === "\n";
    const lineOrEndAfter = endIdx === raw.length || raw[endIdx] === "\n";
    const followedByNextProse =
      nextProse !== null && raw.slice(endIdx).trimStart().startsWith(nextProse);
    const beforeOk =
      lineOrEndBefore ||
      immediatelyAfterAnchor ||
      (followedByNextProse && (pos > 0 || GLUE_PUNCT.test(raw[idx - 1] ?? "")));
    const afterOk =
      lineOrEndAfter ||
      (followedByNextProse && !(nextProse !== null && raw.slice(idx).startsWith(nextProse)));
    if (beforeOk && afterOk) return { start: idx, end: endIdx };
    searchFrom = idx + 1;
  }
  return null;
}

/** Deduplicated trimmed snapshots of a streamed writing part, from shortest prefix to final text (#4392). */
export function partSnapshots(part: ReplyWritingPart): string[] {
  const finalText = part.text.trim();
  if (finalText === "") return [];
  if (!part.prefixLengths || part.prefixLengths.length === 0) return [finalText];
  const out: string[] = [];
  for (const len of part.prefixLengths) {
    const snap = part.text.slice(0, len).trim();
    if (snap !== "" && snap !== out.at(-1)) out.push(snap);
  }
  if (finalText !== out.at(-1)) out.push(finalText);
  return out;
}

function stripWritingPart(
  raw: string,
  part: ReplyWritingPart,
  pos: number,
  nextProse: string | null,
  removals: { start: number; end: number }[],
): number {
  const finalText = part.text.trim();
  if (finalText === "") return pos;
  const direct = findWrittenRange(raw, finalText, pos, nextProse);
  const hasPrefixes = (part.prefixLengths?.length ?? 0) > 0;
  if (direct && (!hasPrefixes || raw.slice(pos, direct.start).trim() === "")) {
    removals.push(direct);
    return direct.end;
  }
  const cands = partSnapshots(part);
  const first = cands[0];
  if (first === undefined || raw.indexOf(first, pos) === -1) return pos;
  let cursor = pos;
  const maxPrefixStart = direct ? direct.start : Number.POSITIVE_INFINITY;
  for (let k = 0; k < cands.length; k += 1) {
    const cand = cands[k];
    if (cand === undefined) continue;
    const isFinal = k === cands.length - 1;
    const range = findWrittenRange(raw, cand, cursor, nextProse);
    if (!range || (!isFinal && range.start >= maxPrefixStart)) continue;
    if (!isFinal) {
      let shadowed = false;
      for (let j = cands.length - 1; j > k; j -= 1) {
        const longer = cands[j];
        if (
          longer !== undefined &&
          raw.startsWith(longer, range.start) &&
          findWrittenRange(raw, longer, range.start, nextProse)?.start === range.start
        ) {
          shadowed = true;
          break;
        }
      }
      if (shadowed) continue;
    }
    removals.push(range);
    cursor = range.end;
  }
  return cursor;
}

/**
 * Removes each written segment at its recorded position in the reply stream (at most once per
 * writing), leaving earlier and later prose — including closing sentences that repeat words from
 * the writing — untouched (#4392).
 */
export function stripWrittenSegments(reply: string, segments: readonly ReplySegment[]): string {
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

  let pos = 0;
  const removals: { start: number; end: number }[] = [];
  for (let i = 0; i < nonEmpty.length; i += 1) {
    const seg = nonEmpty[i];
    if (!seg) continue;
    if (seg.kind === "prose") {
      const idx = raw.indexOf(seg.text, pos);
      if (idx !== -1) pos = idx + seg.text.length;
      continue;
    }
    const nextProse = nonEmpty.slice(i + 1).find((each) => each.kind === "prose")?.text ?? null;
    const hasPrefixes = seg.parts.some((each) => (each.prefixLengths?.length ?? 0) > 0);
    const whole = findWrittenRange(raw, seg.text, pos, nextProse);
    if (whole && (!hasPrefixes || raw.slice(pos, whole.start).trim() === "")) {
      removals.push(whole);
      pos = whole.end;
      continue;
    }
    for (const part of seg.parts) {
      pos = stripWritingPart(raw, part, pos, nextProse, removals);
    }
  }
  return removals.length === 0 ? raw : spliceRemovedRanges(raw, removals);
}
