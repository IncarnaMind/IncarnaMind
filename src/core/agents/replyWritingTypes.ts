import type { MessageKey, MessageParams } from "../../shared/i18n";
import type { OwnAiEnd } from "../adapters";
import type { AgentProblem, AgentToolName, NoteDoing, NoteStep } from "../api";
import { MindReadOnlyError } from "../errors";
import type { ConversationRun } from "./askedChecks";
import { InvalidNoteWrite } from "./noteWriteRefusal";
import { AgentRefusedError } from "./refusals";
import {
  createReplyMarkerParser,
  type NoteWritePlace,
  type ReplyMarkerParser,
} from "./replyWritingMarker";

export interface ReplyWritingLandResult {
  readonly version: string;
}

export interface ReplyWritingLandControl {
  readonly signal: AbortSignal;
  /** Originating request's `front` snapshotted when the writing section opened (#4392). */
  readonly front?: ConversationRun["front"];
  /**
   * Marks that this landing was handed to an open editor whose final outcome must reconcile after
   * abort. `onReconcileTimeout` resolves a silent editor wait as `"timeout"` so core rolls back
   * staged proposals (or confirms an already-applied write) before deciding copy text (#4392).
   */
  markHandover(onReconcileTimeout?: () => void): void;
}

/** Hooks wired on `ConversationHears` when conversation-files mode is active (#4392). */
export interface ReplyWritingHears {
  /** Flushes any active reply-stream writing before a subsequent Tool call executes (#4392). */
  beforeToolCall?(tool?: string): Promise<void>;
  /** Latest unplaced-writing reason for this turn, consumed once by the next Tool result (#4392). */
  takeReplyWritingFailure?(): string | null;
}

export interface ReplyWritingTurn {
  written: string;
  doing: NoteDoing | null;
  activeCalls: readonly { tool: AgentToolName }[];
  steps?: NoteStep[];
  readOnly: boolean;
  keptYours: boolean;
  newerVersion: boolean;
}

export interface ReplyWritingPart {
  text: string;
  /** Earlier lengths recorded as this part grew across streamed `said` items (#4392). */
  prefixLengths?: number[];
}

export interface ReplySegment {
  readonly kind: "prose" | "writing";
  text: string;
  /** Optional stream part id of a prose segment so distinct parts with identical text stay separate (#4392). */
  partId?: string | undefined;
  /** Distinct streamed said parts accumulated into this writing, in order (#4392). */
  parts?: ReplyWritingPart[];
  /** Notice and copy text kept in the reply when this writing could not be placed in the Note (#4392). */
  fallback?: string;
  /** Already-said text kept without a notice when Stop cancels a held landing (#4392). */
  stoppedText?: string;
}

export interface InFlightLanding<TTurn extends ReplyWritingTurn = ReplyWritingTurn> {
  readonly of: TTurn;
  readonly mindId: string;
  readonly callId: string;
  readonly segment: ReplySegment;
  readonly trimmed: string;
  readonly endedTurn: boolean;
  readonly cancel: AbortController;
  handedToEditor: boolean;
  onReconcileTimeout?: (() => void) | undefined;
  landed: boolean;
  settled: boolean;
  reconciled: boolean;
  timedOut: boolean;
  promise: Promise<void>;
  readonly waitDone: Promise<void>;
  wakeWaiters(): void;
}

export interface ActiveReplyWriting<TTurn extends ReplyWritingTurn> {
  readonly of: TTurn;
  readonly callId: string;
  readonly mindId: string;
  readonly paragraph: NoteWritePlace;
  readonly land: (
    text: string,
    control?: ReplyWritingLandControl,
  ) => Promise<ReplyWritingLandResult | null>;
  readonly seenToolIdsAtStart: Set<string>;
  readonly seenOwnIdsAtStart: Set<string>;
  readonly segment: ReplySegment;
  /** Body text chunks without marker lines (drawn live, landed, and used for fallback/stopped text). */
  chunks: string[];
  /** Raw chunks including opening/closing marker lines (for stripping from `end.reply`). */
  rawChunks: string[];
  emittedText: string;
  seenText: boolean;
  started: boolean;
  toldWriting: boolean;
}

export interface TurnReplyWritingState {
  used: boolean;
  endedInWriting: boolean;
  cleanFinishStarted: boolean;
  abortedInWriting: boolean;
  suppressEndReply: boolean;
  landingFailed: boolean;
  endedInUnplacedWriting: boolean;
  pendingAiFailure: string | null;
  landedCount: number;
  readonly segments: ReplySegment[];
  readonly fallbackReplies: string[];
  readonly seenToolIds: Set<string>;
  readonly seenOwnIds: Set<string>;
  readonly inFlight: Set<Promise<void>>;
  readonly parser: ReplyMarkerParser;
  partId: string | undefined;
  rawPartText: string;
  rawPartLength: number;
  readonly priorRawParts: string[];
  currentProseSegment: ReplySegment | null;
  trimNextProseLead: boolean;
}

export const emptyReplyWritingState = (): TurnReplyWritingState => ({
  used: false,
  endedInWriting: false,
  cleanFinishStarted: false,
  abortedInWriting: false,
  suppressEndReply: false,
  landingFailed: false,
  endedInUnplacedWriting: false,
  pendingAiFailure: null,
  landedCount: 0,
  segments: [],
  fallbackReplies: [],
  seenToolIds: new Set(),
  seenOwnIds: new Set(),
  inFlight: new Set(),
  parser: createReplyMarkerParser(),
  partId: undefined,
  rawPartText: "",
  rawPartLength: 0,
  priorRawParts: [],
  currentProseSegment: null,
  trimNextProseLead: false,
});

/** O(1) non-whitespace check for typical text without flattening/copying long streaming strings. */
export function hasNonWhitespace(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code > 32 && code !== 0xa0 && code !== 0xfeff && code !== 0x3000) return true;
  }
  return /\S/.test(text);
}

export const isCleanWritingFinish = (
  end: OwnAiEnd,
  abortedOrLost: boolean,
): end is Extract<OwnAiEnd, { kind: "finished" }> =>
  !abortedOrLost &&
  end.kind === "finished" &&
  end.endedBy === undefined &&
  end.stoppedAnswering !== true &&
  end.backgroundStopped !== true;

/** Note-writing and Note-marking Tools that record `writeProblem: "newer-version"` on a newer schema (#4392). */
export const NEWER_VERSION_WRITE_TOOLS: ReadonlySet<AgentToolName> = new Set([
  "propose_changes",
  "check_mind",
  "check_this_note",
  "check_mind_yourself",
  "report_check",
]);

/** Whether a failed call means the conversation's own Note was written by a newer IncarnaMind (#4392). */
export function isNewerVersionWriteCall(
  call: {
    tool: AgentToolName;
    writeProblem?: string | undefined;
    effects: readonly { scope: { kind: string; mindId?: string } }[];
  },
  mindId: string,
): boolean {
  return (
    call.writeProblem === "newer-version" &&
    NEWER_VERSION_WRITE_TOOLS.has(call.tool) &&
    call.effects.some((each) => each.scope.kind === "mind" && each.scope.mindId === mindId)
  );
}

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

export function replyLandingFailureReason(
  error: unknown,
  t: (key: MessageKey, params?: MessageParams) => string,
): string {
  if (error instanceof MindReadOnlyError) {
    return error.wording ? t(error.wording.key, error.wording.values) : error.message;
  }
  if (error instanceof AgentRefusedError) return error.message;
  return t("agents.problem.failed");
}

export const cleanWritingText = (
  raw: string,
  landed: boolean,
  clean?: (raw: string, landed: boolean) => string,
): string => (clean ? clean(raw, landed) : raw);

export function nextCleanDelta(
  entry: { readonly chunks: readonly string[]; emittedText: string },
  delta: string,
  clean?: (raw: string, landed: boolean) => string,
): string {
  if (!clean) {
    if (entry.emittedText === "") {
      const full = entry.chunks.join("");
      entry.emittedText = full;
      return full;
    }
    return delta;
  }
  // Hold trailing horizontal whitespace so removing a following citation tag never retracts it.
  const safe = clean(entry.chunks.join(""), false).replace(/[ \t]+$/, "");
  if (!safe.startsWith(entry.emittedText)) return "";
  const emit = safe.slice(entry.emittedText.length);
  if (emit !== "") entry.emittedText = safe;
  return emit;
}

export function recordStoppedWriting<TTurn extends ReplyWritingTurn>(
  entry: ActiveReplyWriting<TTurn>,
  clean: ((raw: string, landed: boolean) => string) | undefined,
  keep: boolean,
): void {
  if (!keep) return;
  const rawBody = entry.chunks.join("");
  const trimmed = cleanWritingText(rawBody, true, clean).trim();
  if (trimmed === "") return;
  entry.segment.text = entry.rawChunks.join("").trim();
  entry.segment.stoppedText = trimmed;
}

export function recordLandingFailure(opts: {
  state: TurnReplyWritingState;
  segment: ReplySegment;
  trimmed: string;
  endedTurn: boolean;
  stopped: boolean;
  keepStoppedText?: boolean;
  error: unknown;
  t(key: MessageKey, params?: MessageParams): string;
  onLandError(error: unknown): void;
}): void {
  if (opts.stopped) {
    if (opts.keepStoppedText && opts.trimmed !== "") opts.segment.stoppedText = opts.trimmed;
    return;
  }
  opts.state.pendingAiFailure = replyLandingFailureReason(opts.error, opts.t);
  const notice = replyFallbackNotice(opts.error, opts.t);
  if (notice !== null) {
    const fallback = `${notice}\n\n${opts.trimmed}`;
    opts.segment.fallback = fallback;
    opts.state.fallbackReplies.push(fallback);
    if (opts.endedTurn) opts.state.endedInUnplacedWriting = true;
    return;
  }
  opts.state.landingFailed = true;
  if (opts.endedTurn) opts.state.endedInUnplacedWriting = true;
  opts.onLandError(opts.error);
}
