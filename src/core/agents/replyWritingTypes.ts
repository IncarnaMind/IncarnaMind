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
  pendingAiFailure: null,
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
