import type { MessageKey, MessageParams } from "../../shared/i18n";
import type { AgentProblem, AgentToolName, NoteDoing } from "../api";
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
  /** Latest unplaced-writing reason for this turn, consumed once by the next Tool result (#4392). */
  takeReplyWritingFailure?(): string | null;
}

export interface ReplyWritingTurn {
  written: string;
  doing: NoteDoing | null;
  activeCalls: readonly { tool: AgentToolName }[];
  readOnly: boolean;
  keptYours: boolean;
  newerVersion: boolean;
}

export interface ReplySegment {
  readonly kind: "prose" | "writing";
  text: string;
  /** Notice and copy text kept in the reply when this writing could not be placed in the Note (#4392). */
  fallback?: string;
}

export interface InFlightLanding<TTurn extends ReplyWritingTurn = ReplyWritingTurn> {
  readonly of: TTurn;
  readonly mindId: string;
  readonly callId: string;
  readonly segment: ReplySegment;
  readonly trimmed: string;
  readonly endedTurn: boolean;
  timedOut: boolean;
  promise: Promise<void>;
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
  segmentLength: number;
  segmentPrefix: string;
  segmentSuffix: string;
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

/** Upper bound on draining pending reply-stream landings when a run ends or throws (#4392). */
export const LANDING_DRAIN_MS = 8_000;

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
    (call.tool === "propose_changes" || call.tool === "start_writing") &&
    call.effects.some((each) => each.scope.kind === "mind" && each.scope.mindId === mindId)
  );
}

/** Pending queued-turn completion registered while its reply writing finishes landing (#4392). */
export interface PendingTurnEnd {
  readonly done: Promise<void>;
  forceFinish(): void;
}

/** Tracks an async queued-turn landing so it settles cleanly once or closes on drain timeout (#4392). */
export function trackPendingTurnEnd(
  pending: Set<PendingTurnEnd>,
  work: Promise<void>,
  onSettled: () => void,
  onTimeout: () => void,
): void {
  let settled = false;
  const entry: PendingTurnEnd = {
    done: work.finally(() => {
      pending.delete(entry);
      if (settled) return;
      settled = true;
      onSettled();
    }),
    forceFinish: () => {
      pending.delete(entry);
      if (settled) return;
      settled = true;
      onTimeout();
    },
  };
  pending.add(entry);
}

/**
 * Waits for in-flight reply landings and pending queued-turn endings up to `limitMs` (or until
 * `signal` aborts). On timeout/abort, runs `onTimeout` and closes any stuck pending turns (#4392).
 */
export async function drainPendingLandings(
  allInFlight: ReadonlySet<{ readonly promise: Promise<void> }>,
  pendingEnds: ReadonlySet<PendingTurnEnd>,
  onTimeout: () => void,
  signal?: AbortSignal,
  limitMs = LANDING_DRAIN_MS,
): Promise<boolean> {
  if (allInFlight.size === 0 && pendingEnds.size === 0) return true;
  let settled = false;
  const drain = (async () => {
    while (allInFlight.size > 0 || pendingEnds.size > 0) {
      if (allInFlight.size > 0) await Promise.all([...allInFlight].map((each) => each.promise));
      if (pendingEnds.size > 0) await Promise.all([...pendingEnds].map((each) => each.done));
    }
    settled = true;
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    await Promise.race([
      drain,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, limitMs);
        timer.unref?.();
        if (signal) {
          if (signal.aborted) {
            resolve();
            return;
          }
          onAbort = () => resolve();
          signal.addEventListener("abort", onAbort, { once: true });
        }
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
  }
  if (!settled) {
    onTimeout();
    for (const each of [...pendingEnds]) each.forceFinish();
  }
  return settled;
}

export function keepTimedOutLandings<TTurn extends ReplyWritingTurn>(
  allInFlight: Set<InFlightLanding<TTurn>>,
  stateOf: (of: TTurn) => TurnReplyWritingState,
  clearDraft: (mindId: string, callId: string) => void,
  stopped: boolean,
  fallbackNotice: string,
): void {
  for (const record of [...allInFlight]) {
    record.timedOut = true;
    allInFlight.delete(record);
    const state = stateOf(record.of);
    state.inFlight.delete(record.promise);
    clearDraft(record.mindId, record.callId);
    if (!stopped) {
      const fallback = `${fallbackNotice}\n\n${record.trimmed}`;
      record.segment.fallback = fallback;
      state.fallbackReplies.push(fallback);
      if (record.endedTurn) state.endedInUnplacedWriting = true;
    }
  }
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
