import type {
  ActiveReplyWriting,
  ReplySegment,
  ReplyWritingStart,
  ReplyWritingTurn,
  TurnReplyWritingState,
} from "./replyWritingTypes";

const BOUNDARY_CHARS = 32;

/** O(1) non-whitespace check for typical text without flattening/copying long streaming strings. */
export function hasNonWhitespace(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code > 32 && code !== 0xa0 && code !== 0xfeff && code !== 0x3000) return true;
  }
  return /\S/.test(text);
}

export function createActiveReplyWriting<TTurn extends ReplyWritingTurn>(
  of: TTurn,
  state: TurnReplyWritingState,
  start: ReplyWritingStart,
  segment: ReplySegment,
): ActiveReplyWriting<TTurn> {
  return {
    of,
    callId: start.callId,
    mindId: start.mindId,
    paragraph: start.paragraph,
    version: start.version,
    inputVersion: start.inputVersion,
    land: start.land,
    replyBeforeStart: of.written,
    seenToolIdsAtStart: new Set(state.seenToolIds),
    seenOwnIdsAtStart: new Set(state.seenOwnIds),
    segment,
    segmentText: "",
    segmentLength: 0,
    segmentPrefix: "",
    segmentSuffix: "",
    chunks: [],
    receivedSaid: false,
    started: false,
    toldWriting: false,
  };
}

export function appendProseSegment(state: TurnReplyWritingState, text: string): void {
  state.suppressEndReply = false;
  const last = state.segments.at(-1);
  if (last?.kind === "prose" && text.startsWith(last.text)) {
    last.text = text;
    return;
  }
  state.segments.push({ kind: "prose", text });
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
