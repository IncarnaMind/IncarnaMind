import { markdownBlockRanges } from "../answers/markdown";
import type { NoteWritePlace } from "./replyWritingMarker";
import {
  type ActiveReplyWriting,
  hasNonWhitespace,
  nextCleanDelta,
  type ReplySegment,
  type ReplyWritingLandControl,
  type ReplyWritingLandResult,
  type ReplyWritingPart,
  type ReplyWritingTurn,
  type TurnReplyWritingState,
} from "./replyWritingTypes";
import type { DraftTargetResolver, StreamedDrafts } from "./streamedDrafts";

export { hasNonWhitespace } from "./replyWritingTypes";

export function createActiveReplyWriting<TTurn extends ReplyWritingTurn>(
  of: TTurn,
  state: TurnReplyWritingState,
  start: {
    readonly callId: string;
    readonly mindId: string;
    readonly paragraph: NoteWritePlace;
    readonly rawOpenLine: string;
    land(text: string, control?: ReplyWritingLandControl): Promise<ReplyWritingLandResult | null>;
  },
  segment: ReplySegment,
): ActiveReplyWriting<TTurn> {
  segment.parts = [{ text: start.rawOpenLine }];
  return {
    of,
    callId: start.callId,
    mindId: start.mindId,
    paragraph: start.paragraph,
    land: start.land,
    seenToolIdsAtStart: new Set(state.seenToolIds),
    seenOwnIdsAtStart: new Set(state.seenOwnIds),
    segment,
    chunks: [],
    rawChunks: [start.rawOpenLine],
    emittedText: "",
    seenText: false,
    started: false,
    toldWriting: false,
  };
}

export function appendProseChunk(
  state: TurnReplyWritingState,
  chunk: string,
  partId?: string,
): boolean {
  let text = chunk;
  if (state.trimNextProseLead) {
    text = text.replace(/^(?:\r?\n)+/, "");
    if (text === "") return false;
    state.trimNextProseLead = false;
  }
  state.suppressEndReply = false;
  if (state.currentProseSegment === null) {
    const seg: ReplySegment = { kind: "prose", text, ...(partId !== undefined && { partId }) };
    state.segments.push(seg);
    state.currentProseSegment = seg;
    return true;
  }
  state.currentProseSegment.text += text;
  if (partId !== undefined) state.currentProseSegment.partId = partId;
  return true;
}

function partsOf(segment: ReplySegment): ReplyWritingPart[] {
  if (!segment.parts) segment.parts = [];
  return segment.parts;
}

export function appendWritingRaw<TTurn extends ReplyWritingTurn>(
  entry: ActiveReplyWriting<TTurn>,
  delta: string,
  startNewPart = false,
): void {
  if (delta === "") return;
  const parts = partsOf(entry.segment);
  if (startNewPart) {
    const prev = entry.rawChunks.at(-1) ?? "";
    const sep = prev === "" ? "" : prev.endsWith("\n\n") ? "" : prev.endsWith("\n") ? "\n" : "\n\n";
    entry.rawChunks.push(`${sep}${delta}`);
    parts.push({ text: delta });
    return;
  }
  const hadBody = entry.rawChunks.length > 1;
  entry.rawChunks.push(delta);
  const last = parts.at(-1);
  if (last) {
    const prevLen = last.text.length;
    if (hadBody && prevLen > 0) {
      if (!last.prefixLengths) last.prefixLengths = [prevLen];
      else last.prefixLengths.push(prevLen);
    }
    last.text += delta;
  } else {
    parts.push({ text: delta });
  }
}

export function partSeparatorFor(chunks: readonly string[]): string {
  const last = chunks.at(-1) ?? "";
  return last === "" ? "" : last.endsWith("\n\n") ? "" : last.endsWith("\n") ? "\n" : "\n\n";
}

export function nextStreamDelta(
  state: TurnReplyWritingState,
  text: string,
  explicitDelta?: string,
  partId?: string,
): { delta: string; isNewPart: boolean } | null {
  const prevLen = state.rawPartLength;
  if (prevLen === 0) {
    state.rawPartLength = text.length;
    state.rawPartText = text;
    state.partId = partId;
    return { delta: text, isNewPart: false };
  }
  const samePart = partId === undefined || state.partId === undefined || partId === state.partId;
  if (samePart) {
    if (explicitDelta !== undefined) {
      if (explicitDelta === "" && text.length === prevLen) return null;
      if (text.length === prevLen + explicitDelta.length) {
        state.rawPartLength = text.length;
        state.rawPartText = text;
        if (partId !== undefined) state.partId = partId;
        return { delta: explicitDelta, isNewPart: false };
      }
    } else {
      if (text === state.rawPartText) return null;
      if (text.length > prevLen && text.startsWith(state.rawPartText)) {
        const delta = text.slice(prevLen);
        state.rawPartLength = text.length;
        state.rawPartText = text;
        if (partId !== undefined) state.partId = partId;
        return { delta, isNewPart: false };
      }
    }
  }
  const finished = state.rawPartText.trim();
  if (finished !== "") state.priorRawParts.push(finished);
  state.rawPartLength = text.length;
  state.rawPartText = text;
  state.partId = partId;
  return { delta: text, isNewPart: true };
}

const BLOCK_SEP = /^\r?\n\r?\n/;

const leadingSpace = (text: string): string => text.slice(0, text.length - text.trimStart().length);

function stripLeadingSequence(
  text: string,
  items: readonly string[],
  mustStartWith?: string,
): { rest: string; stripped: boolean; gap: string } | null {
  let rest = text.trimStart();
  let stripped = false;
  let gap = "";
  for (const item of items) {
    if (!rest.startsWith(item)) return null;
    const after = rest.slice(item.length);
    gap = leadingSpace(after);
    if (mustStartWith === undefined && !BLOCK_SEP.test(gap)) return null;
    rest = after.trimStart();
    stripped = true;
  }
  if (mustStartWith === undefined) return { rest, stripped, gap };
  const lastPrior = items.at(-1);
  while (lastPrior && rest.startsWith(lastPrior)) {
    const afterRaw = rest.slice(lastPrior.length);
    const after = afterRaw.trimStart();
    if (!after.startsWith(mustStartWith)) break;
    rest = after;
    stripped = true;
    gap = leadingSpace(afterRaw);
  }
  return rest.startsWith(mustStartWith) ? { rest, stripped, gap } : null;
}

/** `gap` is what the final reply puts between the parts before the writing; null when no part shows it. */
function stripJoinedPrefix(
  finalText: string,
  prior: readonly string[],
  mustStartWith?: string,
): { text: string; stripped: boolean; gap: string | null } {
  for (let start = 0; start < prior.length; start += 1) {
    const res = stripLeadingSequence(finalText, prior.slice(start), mustStartWith);
    if (res !== null) return { text: res.rest, stripped: res.stripped, gap: res.gap };
  }
  return { text: finalText, stripped: false, gap: null };
}

const WORD_CHAR = /[\p{L}\p{N}]/u;

/**
 * Whether words the final reply holds after the streamed writing could be a part of their own,
 * the only shape in which closing words and the writing's last part look alike (#4392).
 */
function couldStartNewPart(written: string, tail: string, gap: string | null): boolean {
  if (/\s$/.test(written)) return false;
  const at = written.length;
  const whole = `${written}${tail}`;
  const fenced = markdownBlockRanges(whole).fenced;
  if (fenced.some((range) => range.start < at && /\S/.test(whole.slice(at, range.end)))) {
    return false;
  }
  if (WORD_CHAR.test(written.at(-1) ?? "") && WORD_CHAR.test(tail[0] ?? "")) return false;
  if (gap === null) return /^(?:\r?\n)+\S/.test(tail);
  return tail.startsWith(gap) && /^\S/.test(tail.slice(gap.length));
}

/**
 * Finds any unstreamed tail in `finalText` that has not yet been fed into `state.parser` (#4392).
 */
export function unstreamedReplyTail(
  state: TurnReplyWritingState,
  finalText: string,
  writingActive: boolean,
): { text: string; alsoReply: boolean } | null {
  if (finalText === "") return null;
  if (state.rawPartLength > 0) {
    const {
      text: candidate,
      stripped,
      gap,
    } = stripJoinedPrefix(finalText, state.priorRawParts, state.rawPartText);
    if (candidate.length > state.rawPartText.length && candidate.startsWith(state.rawPartText)) {
      const tail = candidate.slice(state.rawPartText.length);
      const alsoReply =
        writingActive &&
        !tail.includes("<</note>>") &&
        couldStartNewPart(state.rawPartText, tail, stripped ? gap : null);
      return { text: tail, alsoReply };
    }
    return null;
  }
  const trimmedFinal = finalText.trim();
  if (trimmedFinal === "") return null;
  if (state.priorRawParts.length === 0) {
    return finalText.includes("<<note") ? { text: finalText, alsoReply: false } : null;
  }
  const { text: afterPrior, stripped } = stripJoinedPrefix(finalText, state.priorRawParts);
  const trimmedAfter = afterPrior.trim();
  if (trimmedAfter === "") return null;
  if (!stripped && trimmedAfter === state.priorRawParts.at(-1)) return null;
  if (afterPrior.includes("<<note")) return { text: afterPrior, alsoReply: false };
  return null;
}

/** Leaves `tail` in the reply as well once the writing has taken it, after `finishEntry` (#4392). */
export function keepTailInReply<TTurn extends ReplyWritingTurn>(
  entry: ActiveReplyWriting<TTurn>,
  state: TurnReplyWritingState,
  streamedRaw: string,
  tail: string,
): void {
  entry.segment.text = streamedRaw;
  state.currentProseSegment = null;
  appendProseChunk(state, tail.trim());
}

export function applyReplyWritingDelta<TTurn extends ReplyWritingTurn>(
  entry: ActiveReplyWriting<TTurn>,
  delta: string,
  deps: {
    conversationId: string;
    drafts: StreamedDrafts;
    resolveTarget(
      mindId: string,
      version?: string,
      versionlessInsert?: boolean,
    ): DraftTargetResolver | null;
    cleanText?(raw: string, landed: boolean): string;
    showTextFor?(mindId: string): ((raw: string) => string) | undefined;
    isStopped(): boolean;
    keepsDoing(of: TTurn): boolean;
    hasActiveOwn(of: TTurn): boolean;
    tellWorking(waitMs?: number): void;
  },
): void {
  if (delta === "") return;
  let bodyDelta = delta;
  if (!entry.seenText) {
    bodyDelta = delta.replace(/^(?:\r?\n)+/, "");
    if (!hasNonWhitespace(bodyDelta)) return;
    entry.seenText = true;
  }
  entry.chunks.push(bodyDelta);
  if (deps.isStopped()) return;
  const emit = nextCleanDelta(entry, bodyDelta, deps.cleanText);
  if (emit === "") return;
  const first = !entry.started;
  entry.started = true;
  const showText = first ? deps.showTextFor?.(entry.mindId) : undefined;
  const shown = deps.drafts.applyDelta({
    conversationId: deps.conversationId,
    callId: entry.callId,
    mindId: entry.mindId,
    versionlessInsert: true,
    ...(showText && { showText }),
    changes: first
      ? [{ index: 0, paragraph: entry.paragraph, textDelta: emit }]
      : [{ index: 0, textDelta: emit }],
    resolveTarget: (targetMindId, version, versionlessInsert) =>
      deps.resolveTarget(targetMindId, version, versionlessInsert),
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
