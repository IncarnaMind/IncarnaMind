import type { MessageKey, MessageParams } from "../../shared/i18n";
import type { OwnAiEnd } from "../adapters";
import type { AgentProblem, AgentToolName, NoteDoing, NoteTurnEvent } from "../api";
import { MindReadOnlyError } from "../errors";
import type { ReplyWritingLandedVersion } from "./noteWritePlace";
import { InvalidNoteWrite } from "./noteWriteRefusal";
import { AgentRefusedError } from "./refusals";

export interface ReplyWritingLandResult {
  readonly version: string;
  readonly settled: string;
}

/** Registration handed from `start_writing` to the active Note conversation turn (#4392). */
export interface ReplyWritingStart {
  readonly callId: string;
  readonly mindId: string;
  readonly paragraph: string;
  readonly version: string;
  readonly inputVersion: string;
  land(text: string): Promise<ReplyWritingLandResult | null>;
}

/** Hooks wired on `ConversationHears` when conversation-files mode is active (#4392). */
export interface ReplyWritingHears {
  /** Flushes any active reply-stream writing before a subsequent Tool call executes (#4392). */
  beforeToolCall?(): Promise<void>;
  /** Registers a validated `start_writing` session to stream reply text into the Note (#4392). */
  beginReplyWriting?(start: ReplyWritingStart): void;
  /** Latest version landed by an earlier `start_writing` on `mindId` in this turn (#4392). */
  replyWritingLanded?(mindId: string): ReplyWritingLandedVersion | undefined;
}

export interface ReplyWritingTurn {
  written: string;
  doing: NoteDoing | null;
  activeCalls: readonly { tool: AgentToolName }[];
  readOnly: boolean;
  keptYours: boolean;
}

export interface ReplySegment {
  readonly kind: "prose" | "writing";
  text: string;
}

export interface ActiveReplyWriting<TTurn extends ReplyWritingTurn> {
  readonly of: TTurn;
  readonly callId: string;
  readonly mindId: string;
  readonly paragraph: string;
  readonly version: string;
  readonly inputVersion: string;
  readonly land: (text: string) => Promise<ReplyWritingLandResult | null>;
  readonly replyBeforeStart: string;
  readonly seenToolIdsAtStart: ReadonlySet<string>;
  readonly seenOwnIdsAtStart: ReadonlySet<string>;
  readonly segment: ReplySegment;
  segmentText: string;
  chunks: string[];
  receivedSaid: boolean;
  started: boolean;
  toldWriting: boolean;
}

export interface TurnReplyWritingState {
  used: boolean;
  endedInWriting: boolean;
  abortedInWriting: boolean;
  suppressEndReply: boolean;
  landingFailed: boolean;
  readonly segments: ReplySegment[];
  readonly fallbackReplies: string[];
  readonly landedByMind: Map<string, ReplyWritingLandedVersion>;
  readonly seenToolIds: Set<string>;
  readonly seenOwnIds: Set<string>;
  readonly inFlight: Set<Promise<void>>;
}

export const emptyReplyWritingState = (): TurnReplyWritingState => ({
  used: false,
  endedInWriting: false,
  abortedInWriting: false,
  suppressEndReply: false,
  landingFailed: false,
  segments: [],
  fallbackReplies: [],
  landedByMind: new Map(),
  seenToolIds: new Set(),
  seenOwnIds: new Set(),
  inFlight: new Set(),
});

const NO_FALLBACK_PROBLEMS: ReadonlySet<AgentProblem> = new Set([
  "not-found",
  "outside-scope",
  "unpaired",
  "off",
  "consent",
  "no-folders",
  "read-only",
  "local-mode",
  "failed",
]);

/**
 * Returns the localized plain notice line when a refused landing should keep the written text as
 * the request's reply instead of losing it, or `null` for Stop, deleted Note, lost access,
 * read-only, newer schema, Local mode, or unexpected failures (#4392).
 */
export function replyFallbackNotice(
  error: unknown,
  t: (key: MessageKey, params?: MessageParams) => string,
): string | null {
  if (error instanceof MindReadOnlyError) return null;
  if (!(error instanceof AgentRefusedError)) return null;
  if (NO_FALLBACK_PROBLEMS.has(error.problem)) return null;
  if (error instanceof InvalidNoteWrite && error.writeProblem === "too-long") {
    return t("agents.propose.replyFallbackTooLong");
  }
  if (
    error.problem === "changed" ||
    (error instanceof InvalidNoteWrite && error.writeProblem === "reread")
  ) {
    return t("agents.propose.replyFallbackChanged");
  }
  return t("agents.propose.replyFallbackOther");
}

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

/**
 * Removes each written segment at its recorded position in the reply stream (at most once per
 * writing), leaving earlier and later prose — including closing sentences that repeat words from
 * the writing — untouched (#4392).
 */
export function stripWrittenSegments(reply: string, segments: readonly ReplySegment[]): string {
  const raw = reply.trim();
  if (raw === "") return "";
  const nonEmpty = segments
    .map((seg) => ({ kind: seg.kind, text: seg.text.trim() }))
    .filter((seg) => seg.text !== "");
  const lastWriteIdx = nonEmpty.findLastIndex((seg) => seg.kind === "writing");
  if (lastWriteIdx === -1) return raw;

  const postProse = nonEmpty
    .slice(lastWriteIdx + 1)
    .filter((seg) => seg.kind === "prose")
    .map((seg) => seg.text);
  if (
    postProse.length > 0 &&
    (raw === postProse.at(-1) ||
      raw === postProse.join("\n\n") ||
      raw === postProse.join("\n") ||
      raw === postProse.join(""))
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
    let searchFrom = pos;
    while (searchFrom <= raw.length) {
      const idx = raw.indexOf(seg.text, searchFrom);
      if (idx === -1) break;
      const endIdx = idx + seg.text.length;
      const immediatelyAfterAnchor = raw.slice(pos, idx).trim() === "";
      const lineOrEndBefore = idx === 0 || raw[idx - 1] === "\n";
      const lineOrEndAfter = endIdx === raw.length || raw[endIdx] === "\n";
      const followedByNextProse =
        nextProse !== null && raw.slice(endIdx).trimStart().startsWith(nextProse);
      const valid =
        (lineOrEndBefore && lineOrEndAfter) ||
        (immediatelyAfterAnchor && (pos > 0 || followedByNextProse || lineOrEndAfter)) ||
        (followedByNextProse &&
          (lineOrEndBefore || pos > 0 || GLUE_PUNCT.test(raw[idx - 1] ?? "")));
      if (valid) {
        removals.push({ start: idx, end: endIdx });
        pos = endIdx;
        break;
      }
      searchFrom = idx + 1;
    }
  }
  return removals.length === 0 ? raw : spliceRemovedRanges(raw, removals);
}

const NO_REPLY_PROBLEMS: ReadonlySet<string> = new Set(["read-only", "access", "local-mode"]);

export function resolveTurnReplyAfterWriting<TTurn extends ReplyWritingTurn>(
  enabled: boolean,
  state: TurnReplyWritingState | undefined,
  of: TTurn,
  end: OwnAiEnd,
  outcomeState: NoteTurnEvent["state"],
  problem?: string | null,
): string {
  const appendFallbacks = (base: string): string => {
    const fallbacks = state?.fallbackReplies ?? [];
    if (fallbacks.length === 0) return base;
    const joined = fallbacks.join("\n\n");
    return base === "" ? joined : `${base}\n\n${joined}`;
  };
  const fallback =
    end.kind === "finished"
      ? end.reply.trim() || (outcomeState !== "landed" ? of.written.trim() : "")
      : problem === "read-only"
        ? ""
        : of.written.trim();
  if (!enabled || !state?.used) return fallback;
  if (
    state.abortedInWriting ||
    state.landingFailed ||
    outcomeState === "stopped" ||
    (problem != null && NO_REPLY_PROBLEMS.has(problem))
  ) {
    return outcomeState === "stopped" || problem === "read-only" ? "" : of.written.trim();
  }
  if (end.kind !== "finished") {
    return appendFallbacks(of.written.trim());
  }
  const stripped = stripWrittenSegments(end.reply, state.segments);
  if (state.endedInWriting || state.suppressEndReply) {
    const base = stripped !== "" ? stripped : of.written.trim();
    return appendFallbacks(base);
  }
  return appendFallbacks(stripped || (outcomeState !== "landed" ? of.written.trim() : ""));
}
