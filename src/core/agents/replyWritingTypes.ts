import type { OwnAiEnd } from "../adapters";
import type { AgentToolName, NoteDoing, NoteTurnEvent } from "../api";
import type { ReplyWritingLandedVersion } from "./noteWritePlace";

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
  segmentText: string;
  chunks: string[];
  receivedSaid: boolean;
  started: boolean;
  toldWriting: boolean;
}

export interface TurnReplyWritingState {
  used: boolean;
  endedInWriting: boolean;
  suppressEndReply: boolean;
  landingFailed: boolean;
  readonly consumedTexts: Set<string>;
  readonly landedByMind: Map<string, ReplyWritingLandedVersion>;
  readonly seenToolIds: Set<string>;
  readonly seenOwnIds: Set<string>;
  readonly inFlight: Set<Promise<void>>;
}

export const emptyReplyWritingState = (): TurnReplyWritingState => ({
  used: false,
  endedInWriting: false,
  suppressEndReply: false,
  landingFailed: false,
  consumedTexts: new Set(),
  landedByMind: new Map(),
  seenToolIds: new Set(),
  seenOwnIds: new Set(),
  inFlight: new Set(),
});

export function resolveTurnReplyAfterWriting<TTurn extends ReplyWritingTurn>(
  enabled: boolean,
  state: TurnReplyWritingState | undefined,
  of: TTurn,
  end: OwnAiEnd,
  outcomeState: NoteTurnEvent["state"],
  problem?: string | null,
): string {
  const fallback =
    end.kind === "finished"
      ? end.reply.trim() || (outcomeState !== "landed" ? of.written.trim() : "")
      : problem === "read-only"
        ? ""
        : of.written.trim();
  if (!enabled || !state?.used) return fallback;
  if (end.kind !== "finished") return problem === "read-only" ? "" : of.written.trim();
  if (state.endedInWriting) return of.written.trim();
  if (state.suppressEndReply) {
    const endTrimmed = end.reply.trim();
    if (endTrimmed === "" || state.consumedTexts.has(endTrimmed)) return of.written.trim();
    return endTrimmed;
  }
  return fallback;
}
