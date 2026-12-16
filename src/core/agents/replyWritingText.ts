import type {
  ActiveReplyWriting,
  ReplySegment,
  ReplyWritingPart,
  ReplyWritingStart,
  ReplyWritingTurn,
  TurnReplyWritingState,
} from "./replyWritingTypes";
import type { DraftTargetResolver, StreamedDrafts } from "./streamedDrafts";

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

function partsOf(segment: ReplySegment): ReplyWritingPart[] {
  if (!segment.parts) segment.parts = [];
  return segment.parts;
}

function updateCurrentPart<TTurn extends ReplyWritingTurn>(
  entry: ActiveReplyWriting<TTurn>,
  text: string,
  partId: string | undefined,
): void {
  const prevLen = entry.segmentLength;
  entry.segmentLength = text.length;
  entry.segmentText = text;
  if (partId !== undefined) entry.partId = partId;
  const parts = partsOf(entry.segment);
  const last = parts.at(-1);
  if (last) {
    if (prevLen > 0 && prevLen < text.length) {
      if (!last.prefixLengths) last.prefixLengths = [prevLen];
      else last.prefixLengths.push(prevLen);
    }
    last.text = text;
  } else {
    parts.push({ text });
  }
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
    parts.push({ text });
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
  parts.push({ text });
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
    entry.segment.parts = [{ text: finalText }];
    return finalText;
  }
  return null;
}

export function applyReplyWritingDelta<TTurn extends ReplyWritingTurn>(
  entry: ActiveReplyWriting<TTurn>,
  delta: string,
  deps: {
    conversationId: string;
    drafts: StreamedDrafts;
    resolveTarget(mindId: string, version?: string): DraftTargetResolver | null;
    isStopped(): boolean;
    keepsDoing(of: TTurn): boolean;
    hasActiveOwn(of: TTurn): boolean;
    tellWorking(waitMs?: number): void;
  },
): void {
  if (delta === "") return;
  entry.chunks.push(delta);
  if (deps.isStopped()) return;
  const first = !entry.started;
  entry.started = true;
  const shown = deps.drafts.applyDelta({
    conversationId: deps.conversationId,
    callId: entry.callId,
    mindId: entry.mindId,
    ...(entry.version !== "" ? { version: entry.version } : {}),
    changes: first
      ? [{ index: 0, paragraph: entry.paragraph, textDelta: delta }]
      : [{ index: 0, textDelta: delta }],
    resolveTarget: (targetMindId, version) => deps.resolveTarget(targetMindId, version),
  });
  const of = entry.of;
  if (
    shown &&
    !deps.keepsDoing(of) &&
    of.activeCalls.length === 0 &&
    !deps.hasActiveOwn(of) &&
    (!entry.toldWriting || of.doing?.kind !== "writing" || of.doing.tool !== "propose_changes")
  ) {
    entry.toldWriting = true;
    of.doing = { kind: "writing", tool: "propose_changes", text: "" };
    deps.tellWorking(0);
  }
}
