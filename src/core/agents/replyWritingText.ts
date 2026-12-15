import type {
  ActiveReplyWriting,
  ReplySegment,
  ReplyWritingTurn,
  TurnReplyWritingState,
} from "./replyWritingTypes";

const BOUNDARY_CHARS = 32;
const MAX_CLAIM_CLOSING_CHARS = 160;
const STRUCTURED_LINE = /^\s*(?:#|\*|-|\d+[.)]|>|\||```|~~~)/;
const CLAIM_CLOSING_EN =
  /^(?:all\s+)?(?:done|finished|complete|completed|updated|saved|applied|written|added|inserted|all\s+set)[.!…\s]*$/i;
const CLAIM_SENTENCE_EN =
  /^(?:(?:done|all\s+done|finished)[.!—–,\s]+)?(?:(?:i(?:'ve|’ve|\s+have)?|that(?:'s|’s|\s+has\s+been)|this\s+has\s+been|the\s+(?:text|section|draft|summary|paragraph|changes?|notes?|content)\s+(?:is|are|has\s+been|have\s+been))\s+)?(?:added|written|placed|inserted|updated|saved|applied|put)(?:\s+[^.!?\n]{0,80})?\s+(?:(?:to|in|into)\s+(?:this|the|your)\s+note|(?:this|the|your)\s+note)[.!]*$/i;
const CLAIM_CLOSING_ZH =
  /^(?:(?:已)?完成|好了|写好了|搞定了|已(?:为你|经)?(?:将[^\n。！？]{0,40})?(?:写入|添加(?:到|进)?|放入|插入(?:到)?|更新(?:了)?)(?:这篇)?笔记)[。！？!.\s]*$/;

/** O(1) non-whitespace check for typical text without flattening/copying long streaming strings. */
export function hasNonWhitespace(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code > 32 && code !== 0xa0 && code !== 0xfeff && code !== 0x3000) return true;
  }
  return /\S/.test(text);
}

function isWriteClaimClosing(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed === "" || trimmed.length > MAX_CLAIM_CLOSING_CHARS) return false;
  if (trimmed.includes("\n") || STRUCTURED_LINE.test(trimmed)) return false;
  if (trimmed.includes("[:") || trimmed.includes("[cite:")) return false;
  return (
    CLAIM_CLOSING_EN.test(trimmed) ||
    CLAIM_SENTENCE_EN.test(trimmed) ||
    CLAIM_CLOSING_ZH.test(trimmed)
  );
}

/**
 * Strips a trailing short closing line that claims the writing landed (such as "Done." or "已完成。")
 * from fallback copy text kept in the reply when a writing could not be placed (#4392).
 */
export function stripTrailingClaimClosing(text: string): string {
  const trimmed = text.trim();
  if (trimmed === "") return "";
  const breakAt = trimmed.lastIndexOf("\n");
  if (breakAt === -1) return trimmed;
  const tail = trimmed.slice(breakAt + 1);
  const head = trimmed.slice(0, breakAt).trimEnd();
  if (head === "" || !isWriteClaimClosing(tail)) return trimmed;
  return head;
}

export function markUninformedFailure(
  state: TurnReplyWritingState,
  failedSegment: ReplySegment,
): void {
  state.uninformedFailure = true;
  const failedAt = state.segments.indexOf(failedSegment);
  if (failedAt === -1) return;
  for (let i = failedAt + 1; i < state.segments.length; i += 1) {
    const seg = state.segments[i];
    if (seg?.kind === "prose") seg.afterUninformedFailure = true;
  }
}

export function appendProseSegment(state: TurnReplyWritingState, text: string): void {
  state.suppressEndReply = false;
  const last = state.segments.at(-1);
  if (
    last?.kind === "prose" &&
    Boolean(last.afterUninformedFailure) === state.uninformedFailure &&
    text.startsWith(last.text)
  ) {
    last.text = text;
    return;
  }
  state.segments.push({
    kind: "prose",
    text,
    ...(state.uninformedFailure && { afterUninformedFailure: true }),
  });
}

function rememberSegment<TTurn extends ReplyWritingTurn>(
  entry: ActiveReplyWriting<TTurn>,
  text: string,
): void {
  const len = text.length;
  entry.segmentLength = len;
  entry.segmentText = text;
  if (len <= BOUNDARY_CHARS * 2) {
    entry.segmentPrefix = text;
    entry.segmentSuffix = text;
  } else {
    entry.segmentPrefix = text.slice(0, BOUNDARY_CHARS);
    entry.segmentSuffix = text.slice(len - BOUNDARY_CHARS);
  }
}

export function nextWritingDelta<TTurn extends ReplyWritingTurn>(
  entry: ActiveReplyWriting<TTurn>,
  text: string,
  explicitDelta?: string,
): string | null {
  const prevLen = entry.segmentLength;
  if (prevLen === 0) {
    if (explicitDelta !== undefined) {
      entry.segmentLength = text.length;
      entry.segmentText = text;
    } else {
      rememberSegment(entry, text);
    }
    return text;
  }
  if (explicitDelta !== undefined) {
    if (explicitDelta === "" && text.length === prevLen) return null;
    if (text.length === prevLen + explicitDelta.length) {
      entry.segmentLength = text.length;
      entry.segmentText = text;
      return explicitDelta;
    }
  } else {
    if (text === entry.segmentText) return null;
    if (text.length > prevLen) {
      const matchesPrefix =
        prevLen <= BOUNDARY_CHARS * 2
          ? text.startsWith(entry.segmentPrefix)
          : text.startsWith(entry.segmentPrefix) &&
            text.startsWith(entry.segmentSuffix, prevLen - BOUNDARY_CHARS);
      if (matchesPrefix) {
        const delta = text.slice(prevLen);
        rememberSegment(entry, text);
        return delta;
      }
    }
  }
  const joined = entry.chunks.at(-1) ?? "";
  const sep =
    joined === "" ? "" : joined.endsWith("\n\n") ? "" : joined.endsWith("\n") ? "\n" : "\n\n";
  if (explicitDelta !== undefined) {
    entry.segmentLength = text.length;
    entry.segmentText = text;
  } else {
    rememberSegment(entry, text);
  }
  return `${sep}${text}`;
}

export function finalWritingTail<TTurn extends ReplyWritingTurn>(
  entry: ActiveReplyWriting<TTurn>,
  finalText: string,
): string | null {
  if (entry.receivedSaid) {
    if (finalText.length > entry.segmentText.length && finalText.startsWith(entry.segmentText)) {
      const tail = finalText.slice(entry.segmentText.length);
      entry.segmentText = finalText;
      return tail;
    }
    return null;
  }
  if (finalText.trim() !== "" && finalText.trim() !== entry.replyBeforeStart.trim()) {
    entry.segmentText = finalText;
    return finalText;
  }
  return null;
}
