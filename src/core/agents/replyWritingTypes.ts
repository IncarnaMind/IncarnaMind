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
  readonly fallbackReplies: string[];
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
]);

/**
 * Returns the localized plain notice line when a refused landing should keep the written text as
 * the request's reply instead of losing it, or `null` for Stop, deleted Note, lost access,
 * read-only, Local mode, or unexpected non-refusal failures (#4392).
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

const isBoundary = (text: string, index: number): boolean =>
  index < 0 || index >= text.length || /\s/.test(text[index] ?? "");

/**
 * Removes written reply runs from a final (possibly joined) reply wherever each stands as a whole
 * whitespace-delimited run, preserving surrounding words (#4392).
 */
export function stripConsumedRuns(reply: string, consumed: ReadonlySet<string>): string {
  let out = reply.trim();
  if (out === "" || consumed.size === 0) return out;
  const sorted = [...consumed].filter((text) => text !== "").sort((a, b) => b.length - a.length);
  for (const run of sorted) {
    let from = 0;
    while (from <= out.length) {
      const idx = out.indexOf(run, from);
      if (idx === -1) break;
      const endIdx = idx + run.length;
      if (isBoundary(out, idx - 1) && isBoundary(out, endIdx)) {
        const before = out.slice(0, idx).replace(/[ \t]+$/, "");
        const after = out.slice(endIdx).replace(/^[ \t]+/, "");
        if (before === "") out = after.replace(/^\n+/, "");
        else if (after === "") out = before.replace(/\n+$/, "");
        else {
          const hadBreak = before.endsWith("\n") || after.startsWith("\n");
          out = `${before.replace(/\n+$/, "")}${hadBreak ? "\n\n" : " "}${after.replace(/^\n+/, "")}`;
        }
        from = Math.max(0, before.length);
      } else {
        from = idx + 1;
      }
    }
  }
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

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
  if (end.kind !== "finished") {
    return appendFallbacks(problem === "read-only" ? "" : of.written.trim());
  }
  const stripped = stripConsumedRuns(end.reply, state.consumedTexts);
  if (state.endedInWriting || state.suppressEndReply) {
    const base = stripped !== "" ? stripped : of.written.trim();
    return appendFallbacks(base);
  }
  return appendFallbacks(stripped || (outcomeState !== "landed" ? of.written.trim() : ""));
}
