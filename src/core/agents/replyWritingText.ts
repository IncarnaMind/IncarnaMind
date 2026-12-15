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
  const priorSegments: string[] = [];
  for (const existing of state.segments) {
    if (existing === segment) break;
    const trimmed = existing.text.trim();
    if (trimmed !== "") priorSegments.push(trimmed);
  }
  const beforeTrimmed = of.written.trim();
  if (priorSegments.length === 0 && beforeTrimmed !== "") priorSegments.push(beforeTrimmed);
  return {
    of,
    callId: start.callId,
    mindId: start.mindId,
    paragraph: start.paragraph,
    version: start.version,
    inputVersion: start.inputVersion,
    land: start.land,
    replyBeforeStart: of.written,
    priorSegments,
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

export function appendProseSegment(
  state: TurnReplyWritingState,
  text: string,
  partId?: string,
): void {
  state.suppressEndReply = false;
  const last = state.segments.at(-1);
  const samePart = partId === undefined || last?.partId === undefined || partId === last.partId;
  if (last?.kind === "prose" && samePart && text.startsWith(last.text)) {
    last.text = text;
    if (partId !== undefined) last.partId = partId;
    return;
  }
  state.segments.push({ kind: "prose", text, ...(partId !== undefined && { partId }) });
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

function stripLeadingSequence(
  text: string,
  items: readonly string[],
  mustStartWith?: string,
): string | null {
  let rest = text.trimStart();
  for (const item of items) {
    if (!rest.startsWith(item)) return null;
    rest = rest.slice(item.length).trimStart();
  }
  if (mustStartWith === undefined) return rest;
  // A runner that sent the same prose twice without partIds collapses into one prior segment;
  // keep stripping leading copies of the last prior segment while the remainder still starts
  // with the streamed writing (#4392).
  const lastPrior = items.at(-1);
  while (lastPrior && rest.startsWith(lastPrior)) {
    const after = rest.slice(lastPrior.length).trimStart();
    if (!after.startsWith(mustStartWith)) break;
    rest = after;
  }
  return rest.startsWith(mustStartWith) ? rest : null;
}

function stripJoinedPrefix(
  finalText: string,
  prior: readonly string[],
  mustStartWith?: string,
): string {
  if (prior.length === 0) return finalText;
  for (let start = 0; start < prior.length; start += 1) {
    const stripped = stripLeadingSequence(finalText, prior.slice(start), mustStartWith);
    if (stripped !== null) return stripped;
  }
  return finalText;
}

export function finalWritingTail<TTurn extends ReplyWritingTurn>(
  entry: ActiveReplyWriting<TTurn>,
  finalText: string,
): string | null {
  if (entry.receivedSaid) {
    const earlierParts = (entry.segment.parts ?? [])
      .slice(0, -1)
      .map((each) => each.text.trim())
      .filter((text) => text !== "");
    const candidate = stripJoinedPrefix(
      finalText,
      [...entry.priorSegments, ...earlierParts],
      entry.segmentText,
    );
    if (candidate.length > entry.segmentText.length && candidate.startsWith(entry.segmentText)) {
      const tail = candidate.slice(entry.segmentText.length);
      updateCurrentPart(entry, candidate, undefined);
      return tail;
    }
    return null;
  }
  const afterPrior = stripJoinedPrefix(finalText, entry.priorSegments);
  const strippedPrior = afterPrior !== finalText;
  if (
    afterPrior.trim() !== "" &&
    (strippedPrior || afterPrior.trim() !== entry.replyBeforeStart.trim())
  ) {
    entry.segmentLength = afterPrior.length;
    entry.segmentText = afterPrior;
    entry.segment.parts = [{ text: afterPrior }];
    return afterPrior;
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
