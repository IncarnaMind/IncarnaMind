import type {
  ActiveReplyWriting,
  ReplySegment,
  ReplyWritingStart,
  ReplyWritingTurn,
  TurnReplyWritingState,
} from "./replyWritingTypes";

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
    partId: undefined,
    segmentText: "",
    segmentLength: 0,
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

function partsOf(segment: ReplySegment): string[] {
  if (!segment.parts) segment.parts = [];
  return segment.parts;
}

function updateCurrentPart<TTurn extends ReplyWritingTurn>(
  entry: ActiveReplyWriting<TTurn>,
  text: string,
  partId: string | undefined,
): void {
  entry.segmentLength = text.length;
  entry.segmentText = text;
  if (partId !== undefined) entry.partId = partId;
  const parts = partsOf(entry.segment);
  if (parts.length > 0) parts[parts.length - 1] = text;
  else parts.push(text);
}

export function nextWritingDelta<TTurn extends ReplyWritingTurn>(
  entry: ActiveReplyWriting<TTurn>,
  text: string,
  explicitDelta?: string,
  partId?: string,
): string | null {
  const prevLen = entry.segmentLength;
  const parts = partsOf(entry.segment);
  if (prevLen === 0) {
    entry.segmentLength = text.length;
    entry.segmentText = text;
    entry.partId = partId;
    parts.push(text);
    return text;
  }
  const samePart = partId === undefined || entry.partId === undefined || partId === entry.partId;
  if (samePart) {
    if (explicitDelta !== undefined) {
      if (explicitDelta === "" && text.length === prevLen) return null;
      if (text.length === prevLen + explicitDelta.length) {
        updateCurrentPart(entry, text, partId);
        return explicitDelta;
      }
    } else {
      if (text === entry.segmentText) return null;
      if (text.length > prevLen && text.startsWith(entry.segmentText)) {
        const delta = text.slice(prevLen);
        updateCurrentPart(entry, text, partId);
        return delta;
      }
    }
  }
  const joined = entry.chunks.at(-1) ?? "";
  const sep =
    joined === "" ? "" : joined.endsWith("\n\n") ? "" : joined.endsWith("\n") ? "\n" : "\n\n";
  entry.segmentLength = text.length;
  entry.segmentText = text;
  entry.partId = partId;
  parts.push(text);
  return `${sep}${text}`;
}

export function finalWritingTail<TTurn extends ReplyWritingTurn>(
  entry: ActiveReplyWriting<TTurn>,
  finalText: string,
): string | null {
  if (entry.receivedSaid) {
    if (finalText.length > entry.segmentText.length && finalText.startsWith(entry.segmentText)) {
      const tail = finalText.slice(entry.segmentText.length);
      updateCurrentPart(entry, finalText, undefined);
      return tail;
    }
    return null;
  }
  if (finalText.trim() !== "" && finalText.trim() !== entry.replyBeforeStart.trim()) {
    entry.segmentLength = finalText.length;
    entry.segmentText = finalText;
    entry.segment.parts = [finalText];
    return finalText;
  }
  return null;
}
