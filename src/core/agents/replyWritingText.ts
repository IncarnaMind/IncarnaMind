import { markdownBlockRanges } from "../answers/markdown";
import {
  type ActiveReplyWriting,
  nextCleanDelta,
  type ReplySegment,
  type ReplyWritingPart,
  type ReplyWritingStart,
  type ReplyWritingTurn,
  type TurnReplyWritingState,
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
    lateStartToolId: null,
    segment,
    partId: undefined,
    segmentText: "",
    segmentLength: 0,
    chunks: [],
    emittedText: "",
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
    // Without a streamed writing to anchor against, only strip an earlier prose part when it is
    // separated as its own joined block, never when the writing itself starts with the same
    // sentence on the same line (#4392).
    if (mustStartWith === undefined && !BLOCK_SEP.test(gap)) return null;
    rest = after.trimStart();
    stripped = true;
  }
  if (mustStartWith === undefined) return { rest, stripped, gap };
  // A runner that sent the same prose twice without partIds collapses into one prior segment;
  // keep stripping leading copies of the last prior segment while the remainder still starts
  // with the streamed writing (#4392).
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
 * the only shape in which closing words and the writing's last part look alike. Words that go on
 * with a word, a line or an open code block, follow a line break the stream already gave, or
 * don't begin with the reply's own part separator can only be the writing (#4392).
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
 * Words the final reply holds beyond the streamed writing, which land in the Note; `alsoReply`
 * when they could as well be closing words, so they stay in the reply too rather than be lost
 * from either (#4392).
 */
export function finalWritingTail<TTurn extends ReplyWritingTurn>(
  entry: ActiveReplyWriting<TTurn>,
  finalText: string,
): { text: string; alsoReply: boolean } | null {
  if (entry.receivedSaid) {
    const earlierParts = (entry.segment.parts ?? [])
      .slice(0, -1)
      .map((each) => each.text.trim())
      .filter((text) => text !== "");
    const {
      text: candidate,
      stripped,
      gap,
    } = stripJoinedPrefix(finalText, [...entry.priorSegments, ...earlierParts], entry.segmentText);
    if (candidate.length > entry.segmentText.length && candidate.startsWith(entry.segmentText)) {
      const tail = candidate.slice(entry.segmentText.length);
      if (couldStartNewPart(entry.segmentText, tail, stripped ? gap : null)) {
        return { text: tail, alsoReply: true };
      }
      updateCurrentPart(entry, candidate, undefined);
      return { text: tail, alsoReply: false };
    }
    return null;
  }
  const { text: afterPrior, stripped: strippedPrior } = stripJoinedPrefix(
    finalText,
    entry.priorSegments,
  );
  if (
    afterPrior.trim() !== "" &&
    (strippedPrior || afterPrior.trim() !== entry.replyBeforeStart.trim())
  ) {
    entry.segmentLength = afterPrior.length;
    entry.segmentText = afterPrior;
    entry.segment.parts = [{ text: afterPrior }];
    return { text: afterPrior, alsoReply: false };
  }
  return null;
}

/** Leaves `tail` in the reply as well once the writing has taken it, after `finishEntry` (#4392). */
export function keepTailInReply<TTurn extends ReplyWritingTurn>(
  entry: ActiveReplyWriting<TTurn>,
  state: TurnReplyWritingState,
  streamed: string,
  tail: string,
): void {
  entry.segment.text = streamed;
  appendProseSegment(state, tail.trim());
}

export function applyReplyWritingDelta<TTurn extends ReplyWritingTurn>(
  entry: ActiveReplyWriting<TTurn>,
  delta: string,
  deps: {
    conversationId: string;
    drafts: StreamedDrafts;
    resolveTarget(mindId: string, version?: string): DraftTargetResolver | null;
    cleanText?(raw: string, landed: boolean): string;
    isStopped(): boolean;
    keepsDoing(of: TTurn): boolean;
    hasActiveOwn(of: TTurn): boolean;
    tellWorking(waitMs?: number): void;
  },
): void {
  if (delta === "") return;
  entry.chunks.push(delta);
  if (deps.isStopped()) return;
  const emit = nextCleanDelta(entry, delta, deps.cleanText);
  if (emit === "") return;
  const first = !entry.started;
  entry.started = true;
  const shown = deps.drafts.applyDelta({
    conversationId: deps.conversationId,
    callId: entry.callId,
    mindId: entry.mindId,
    ...(entry.version !== "" ? { version: entry.version } : {}),
    changes: first
      ? [{ index: 0, paragraph: entry.paragraph, textDelta: emit }]
      : [{ index: 0, textDelta: emit }],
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
