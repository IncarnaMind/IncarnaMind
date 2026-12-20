import type { MessageKey, MessageParams } from "../../shared/i18n";
import type { OwnAiEnd } from "../adapters";
import type { AgentProblem, AgentToolName, NoteAction, NoteDoing } from "../api";
import { MindReadOnlyError } from "../errors";
import type { ReplyWritingLandedVersion } from "./noteWritePlace";
import { InvalidNoteWrite } from "./noteWriteRefusal";
import { AgentRefusedError } from "./refusals";

export interface ReplyWritingLandResult {
  readonly version: string;
  readonly settled: string;
}

export interface ReplyWritingLandControl {
  readonly signal: AbortSignal;
  /**
   * Marks that this landing was handed to an open editor whose final outcome must reconcile after
   * abort. `onReconcileTimeout` resolves a silent editor wait as `"timeout"` so core rolls back
   * staged proposals (or confirms an already-applied write) before deciding copy text (#4392).
   */
  markHandover(onReconcileTimeout?: () => void): void;
}

/** Registration handed from `start_writing` to the active Note conversation turn (#4392). */
export interface ReplyWritingStart {
  readonly callId: string;
  readonly mindId: string;
  readonly paragraph: string;
  readonly version: string;
  readonly inputVersion: string;
  land(text: string, control?: ReplyWritingLandControl): Promise<ReplyWritingLandResult | null>;
}

/** Hooks wired on `ConversationHears` when conversation-files mode is active (#4392). */
export interface ReplyWritingHears {
  /** Flushes any active reply-stream writing before a subsequent Tool call executes (#4392). */
  beforeToolCall?(tool?: string): Promise<void>;
  /** Registers a validated `start_writing` session to stream reply text into the Note (#4392). */
  beginReplyWriting?(start: ReplyWritingStart): void;
  /** Latest version landed by an earlier `start_writing` on `mindId` in this turn (#4392). */
  replyWritingLanded?(mindId: string): ReplyWritingLandedVersion | undefined;
  /** Latest unplaced-writing reason for this turn, consumed once by the next Tool result (#4392). */
  takeReplyWritingFailure?(): string | null;
}

const START_WRITING_OWN_LABEL =
  /^(?:(?:mcp\s+tool\s+|(?:mcp[_:])?[a-z0-9][a-z0-9_.-]*(?:__|[_:./]))?start_writing(?:\s+\([^)]*\))?)$/i;

function claimLateStartNotice<TTurn extends ReplyWritingTurn>(
  entry: ActiveReplyWriting<TTurn>,
  id?: string,
): boolean {
  if (entry.receivedSaid) return false;
  if (!id) return true;
  if (entry.lateStartToolId !== null) return false;
  entry.lateStartToolId = id;
  entry.seenToolIdsAtStart.add(id);
  entry.seenOwnIdsAtStart.add(id);
  return true;
}

/**
 * Whether an active writing should ignore a not-done `tool` progress step because it belongs to
 * the `start_writing` call that opened it (seen before `begin`, first late `start_writing` notice
 * before any text, or a repeated update with that same id) rather than a new Tool call (#4392).
 */
export function isStartWritingNotice<TTurn extends ReplyWritingTurn>(
  entry: ActiveReplyWriting<TTurn>,
  step: { readonly name: string; readonly id?: string },
): boolean {
  if (step.id && (entry.seenToolIdsAtStart.has(step.id) || entry.seenOwnIdsAtStart.has(step.id))) {
    return true;
  }
  if (step.name !== "start_writing") return false;
  return claimLateStartNotice(entry, step.id);
}

/**
 * Whether an active writing should ignore an `own` progress step (including a title-only preview)
 * because it is a notice of the `start_writing` call that opened it rather than another tool call
 * (#4392).
 */
export function isOwnStartWritingNotice<TTurn extends ReplyWritingTurn>(
  entry: ActiveReplyWriting<TTurn>,
  step: { readonly id?: string; readonly action: Pick<NoteAction, "kind" | "value"> },
): boolean {
  if (step.id && (entry.seenOwnIdsAtStart.has(step.id) || entry.seenToolIdsAtStart.has(step.id))) {
    return true;
  }
  const matches =
    step.action.kind === "tool"
      ? step.action.value === "start_writing"
      : (step.action.kind === "other" || step.action.kind === "command") &&
        START_WRITING_OWN_LABEL.test(step.action.value.trim());
  return matches && claimLateStartNotice(entry, step.id);
}

export interface ReplyWritingTurn {
  written: string;
  doing: NoteDoing | null;
  activeCalls: readonly { tool: AgentToolName }[];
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
  readonly paragraph: string;
  readonly version: string;
  readonly inputVersion: string;
  readonly land: (
    text: string,
    control?: ReplyWritingLandControl,
  ) => Promise<ReplyWritingLandResult | null>;
  readonly replyBeforeStart: string;
  readonly priorSegments: readonly string[];
  readonly seenToolIdsAtStart: Set<string>;
  readonly seenOwnIdsAtStart: Set<string>;
  lateStartToolId: string | null;
  readonly segment: ReplySegment;
  partId: string | undefined;
  segmentText: string;
  segmentLength: number;
  chunks: string[];
  emittedText: string;
  receivedSaid: boolean;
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
  cleanFinishStarted: false,
  abortedInWriting: false,
  suppressEndReply: false,
  landingFailed: false,
  endedInUnplacedWriting: false,
  pendingAiFailure: null,
  segments: [],
  fallbackReplies: [],
  landedByMind: new Map(),
  seenToolIds: new Set(),
  seenOwnIds: new Set(),
  inFlight: new Set(),
});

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
  "start_writing",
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
  if (!clean) return delta;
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
  const raw = entry.chunks.join("");
  const trimmed = cleanWritingText(raw, true, clean).trim();
  if (trimmed === "") return;
  entry.segment.text = raw.trim();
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
