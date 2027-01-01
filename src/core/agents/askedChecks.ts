/**
 * The checks the User asked of their own AI (#3622). Pressing Check with no model set up asks one
 * connected agent to check the Note (./ask). While that ask stands, that agent may take the Note's
 * sentences and hand back its marks as it does for a Note it wrote: a Note the User wrote too, and
 * on a connection that may only read, since marks change none of the Note's words and the User
 * chose that agent with the press. One agent at a time for each Note, the last one asked; kept on
 * this device for as long as IncarnaMind runs.
 */

import type { CheckNumbering, CheckShare } from "../answers/checks/judgedOutside";
import {
  AGENT_TOOLS,
  type AgentClientId,
  type AgentToolName,
  ASKED_CHECK_MS,
  type AskedCheckEnd,
  type NoteChangeApplied,
  type NoteSelectionBlock,
} from "../api";
import type { SleepTracker } from "../sleepTracker";
import { isSealedCheckClient } from "./clients";
import { CONVERSATION_FILES_OMITTED_TOOLS } from "./conversationFilesPrompt";
import type { ConversationFilesGrantHears } from "./conversationFilesSession";
import type { JudgingRules } from "./ownCheck";
import type { OwnAiNoteCheck } from "./ownRun";
import type { RunCall } from "./runCallTypes";

export { ASKED_CHECK_MS, type RunCall };

/** Why a repeated whole-call `report_check` refusal stopped a check (#3961). */
export type CheckRefusalCause = NonNullable<AskedCheckEnd["cause"]>;

/** Detail reported when a check run stops on a repeated whole-call refusal (#3961). */
export interface RepeatedRefusalDetail {
  cause: CheckRefusalCause;
  tasks: readonly string[];
  numbers: readonly number[];
}

/**
 * The Tools a check the User asked may use when IncarnaMind starts the agent for it (ADR-0032):
 * what `check_mind_yourself`'s rules send it to, and nothing that changes words or reads other Notes.
 */
export const CHECK_RUN_TOOLS = [
  "check_mind_yourself",
  "search",
  "read_passages",
  "cite",
  "run_analysis",
  "report_check",
] as const satisfies readonly AgentToolName[];

/** Prefix for sealed reply-check grant targets (#3889): never collides with a Note UUID. */
export const REPLY_CHECK_PREFIX = "reply:";

export const replyTargetId = (turnId: string): string => `${REPLY_CHECK_PREFIX}${turnId}`;

export const replyTurnIdOf = (targetId: string): string | null =>
  targetId.startsWith(REPLY_CHECK_PREFIX) ? targetId.slice(REPLY_CHECK_PREFIX.length) : null;

export interface NarrowCheckTarget {
  readonly blockId: string;
  readonly occurrence: number;
  readonly text: string;
  readonly pendingId: string;
}

/** Narrows a sealed check run to specific sentence(s) from a card or selection (#4265). */
export interface SingleSentenceCheckScope {
  readonly targets: readonly NarrowCheckTarget[];
  readonly allDocuments: boolean;
  readonly part?: {
    readonly id: string;
    readonly span: { readonly start: number; readonly end: number };
  };
}

/**
 * A connection IncarnaMind started for one check the User pressed (./ownRun): its Note (or reply
 * turn, #3889), and the Tools it may call. The grant is the run's only hold on the target: the run
 * records no ask, so the agent's own connections gain nothing from it, and nothing of it stands
 * once the run ends.
 */
export interface CheckRun {
  kind: "check";
  requestTrace?(): import("./requestTrace").RequestTrace | undefined;
  mindId: string;
  /** Present when checking a Note-input reply turn rather than a Note (#3889). */
  reply?: { turnId: string; scopeMindId: string };
  /** Present when checking specific sentence(s) rather than the whole Note (#4265). */
  narrow?: SingleSentenceCheckScope;
  /** True when widening a whole-Note check to all shared Documents (#4670). */
  allDocuments?: boolean;
  tools: readonly AgentToolName[];
  /**
   * Whether the User stopped the check, or it is over: a call heard after Stop writes nothing and
   * adds no activity line (#3885, #3889).
   */
  stopped?: () => boolean;
  /**
   * Why it stopped when the User didn't stop it: its Note, or a Document its check needs, isn't
   * shared with this AI, or the check reached its time limit; null for the User's Stop, Local mode
   * or a take-back.
   */
  stoppedFor?: () => "unshared" | "time-limit" | null;
  /** The Note's sentences this run draws from, with the runs beside it (#3946). */
  share?: CheckShare;
  /** Records each task this run draws on `share` so releasing unlanded work touches only its own (#4057). */
  onShareTask?: (task: string) => void;
  /** Fires immediately when a shared Check draws, lands, or gives back tasks (#4036). */
  onShareChanged?: (kind: "drawn" | "landed" | "given-back") => void;
  /**
   * Each call of the run, as its activity row records it: the check hears its own calls and none of
   * the agent's other connections, which may check the same Note meanwhile (#3955).
   */
  called?(call: RunCall): void;
  /**
   * Heard once a report is recorded that leaves nothing to tell or ask this run (#4036). It is
   * answered when this resolves, by when its program may have ended.
   */
  nothingAsked?(): Promise<void>;
  /** Called when this run hits a repeated whole-call refusal so only this run stops (#3961). */
  onRepeated?: (detail?: RepeatedRefusalDetail) => void;
  /**
   * Begins the key of every run its reports record under, the same for each run of one check, so
   * the check's end finalizes its own runs and no other check's (#3961).
   */
  runPrefix?: string;
  /** Model id reported by the program for this run, or null when unreported (#4303). */
  reportedModel?(): string | null;
  /** The rules the run's own instructions hold, once its program has them there (#4036). */
  sessionRules?(): JudgingRules | undefined;
}

/**
 * Every Tool a Note's conversation offers (#3653, #4043, #4392): includes `hand_over_file`, omits
 * `read_request` (each turn already carries the User's request and mindId), and omits the five
 * reading Tools replaced by mirrored Library files.
 */
export const CONVERSATION_TOOLS: readonly AgentToolName[] = AGENT_TOOLS.filter(
  (tool) => tool !== "read_request" && !CONVERSATION_FILES_OMITTED_TOOLS.has(tool),
);

/**
 * Conversation tools tailored to `client`: omits `check_this_note` for clients that cannot run
 * sealed background checks (#4392).
 */
export const conversationToolsFor = (
  client: string | null | undefined,
): readonly AgentToolName[] =>
  client && !isSealedCheckClient(client as AgentClientId)
    ? CONVERSATION_TOOLS.filter((tool) => tool !== "check_this_note")
    : CONVERSATION_TOOLS;

/** The words selected in one top-level Block of the Note, by the plain text kept around them. */
export type SelectedInBlock = NoteSelectionBlock;

/**
 * A connection IncarnaMind started for one request typed at a Note's foot (./noteConversations):
 * it stands for the pairing, with its reach and write switch, and every Tool but a file by its
 * path. `front`: the Note the request was made from, and the words selected in it, if any.
 */
export interface ConversationRun extends ConversationHears {
  kind: "conversation";
  tools: readonly AgentToolName[];
  /** Version reported at `initialize` when the run also set the program's output limit (#4043). */
  programVersion?(): string | null;
  /** Model id reported by the program for this turn, or null when unreported (#4303). */
  reportedModel?(): string | null;
  /** Whether the active delivery path is verified to carry a larger part without cutting it (#3948). */
  partDeliveryVerified?(): boolean;
  /**
   * The Note asked from, the words selected in it, and what the User typed; and the real path of
   * the conversation's own folder, the only place a file by its path is taken from (null: none is).
   */
  front: {
    mindId: string;
    conversationId?: string;
    selection: readonly SelectedInBlock[] | null;
    words: string;
    folder: string | null;
    /** True when the active request came from "Ask your AI to fix" on a check result (#4048). */
    fixAsk?: true;
    /** The sentences "Ask your AI to fix" named, chosen by the User as selected words are. */
    toFix?: readonly string[] | undefined;
    /** Explicit purpose carried from the control that sent the active request (#4267, #4285). */
    purpose?: import("./noteAskPurpose").NoteRequestPurpose;
    /** True when the active request carries the meeting-notes purpose (#4270). */
    meetingNotes?: true;
    /** Current Settings name (or `""` when cleared) for a conversation that told the AI `USER_TOKEN`; null otherwise (#4864). */
    userName?: () => string | null;
    /** Waiting proposal being revised from its Change Card (#3655). */
    reviseProposal?: { request: string; ids: string[] };
  };
}

/** What the server already knows a Tool call names as it starts, from its own input. */
export interface CallStarting {
  summary?: string;
  documentIds?: readonly string[];
}

/** What a conversation's run hears of its own calls, and only its own (#3627). */
export type ConversationHears = import("./replyWritingTypes").ReplyWritingHears & {
  requestTrace?(): import("./requestTrace").RequestTrace | undefined;
  /**
   * Each call of the run as IncarnaMind starts it, once it is let in. What it returns hears the
   * rest of that call, for the request the run was on as it started: the AI may take a request
   * sent meanwhile before the call ends (#3765).
   */
  calling?(tool: AgentToolName, starting?: CallStarting): CallHears;
  /** A call refused before it started, as its activity row records it. */
  called?(call: RunCall): void;
  /** Records Document ids shown to this conversation through our Tools (#4050). */
  noteDocumentsRead?(documentIds: readonly string[]): void;
  /** Marks this conversation's read set as unknown (safe side under a wall, #4050). */
  markReadsUnknown?(): void;
  /** The sentence handles this conversation was given, a slipped one's only match (#4131). */
  givenHandles?(): import("./handleRepair").GivenHandles;
  /**
   * Document ids shown to this conversation so far in this session, or null when the session
   * resumed with earlier reads unknown (#4050).
   */
  sessionReads?(): readonly string[] | null;
  /**
   * Begins the key of every check run this conversation's reports record under, so the turn's end
   * finalizes its own unkept evidence and no other check's (#4057).
   */
  checkRunPrefix?: string;
  /**
   * Read-only check-share access for preloading an offered check task before turn 1 (#4213): emits
   * no step or working-line progress and acquires no share lease until the AI calls `report_check`.
   */
  preloadChecks?(): Pick<
    CallHears,
    "stopped" | "signal" | "unshared" | "peekShare" | "checkNumbering"
  >;
  /** Narrows check_mind_yourself, preloadCheckTask, and report_check to specific sentence(s) (#4265). */
  narrow?: SingleSentenceCheckScope;
} & ConversationFilesGrantHears;

/** What a conversation's run hears of one call it started. */
export interface CallHears {
  /**
   * The changes the request applied in the Note asked from, by their request ids: only these may a
   * later change of the same request take back, and only these count on its line. Another request
   * of the run, taken meanwhile, has its own (#3765).
   */
  own: Set<string>;
  /** A request of changes made in the front Note that applied at once, with what it changed. */
  asked(made: AskedInFront): void;
  /** The call, as its activity row records it. */
  called(call: RunCall): void;
  /**
   * Whether the User stopped the run, or it is over: a call still reading when it was stopped
   * writes nothing (ADR-0034, #3885).
   */
  stopped(): boolean;
  /** Fires as soon as the run is stopped or ends, so a waiting call wakes up at once (#3653). */
  signal?: AbortSignal;
  /** Whether it stopped because its Note is no longer shared with this AI, not by the User's Stop. */
  unshared?(): boolean;
  /** Starts or joins the Check for the Note this request came from. */
  checkThisNote?(): OwnAiNoteCheck;
  /** The call ended, however it ended. */
  ended(): void;
  /**
   * Whether a window is left to apply the request's changes once it ends: not once the window
   * that asked has closed (#3901). Absent: the one that asked applies them.
   */
  applies?(): boolean;
  /**
   * The Note's shared check state for this turn (#4057): created on `check_mind_yourself`, looked
   * up without creating on `report_check` / `sheetsFrom`.
   */
  checkShare?(mindId: string, create: boolean): CheckShare | undefined;
  /** Read-only peek of any active CheckShare on `mindId`, without acquiring a lease (#4213). */
  peekShare?(mindId: string): CheckShare | undefined;
  /** Conversation-scoped per-Note sentence numbering carried across turns (#4057). */
  checkNumbering?(mindId: string): CheckNumbering | undefined;
  /** Records a task drawn on `mindId`'s share so only this turn's tasks are released on end (#4057). */
  onShareTask?(mindId: string, task: string): void;
  /** How often this conversation request changed `mindId` (checking its own write, #4036). */
  writesTo?(mindId: string): number;
  /** Called when a check in this turn hits a repeated whole-call refusal (#4057). */
  onCheckRepeated?(mindId: string, detail?: RepeatedRefusalDetail): void;
  /** Signals that `propose_changes` is about to commit `requestId` into `mindId` (#4046). */
  landingDraft?(mindId: string, requestId: string, callId?: string): void;
  /** Clears the matching streamed draft for `mindId` when `propose_changes` fails or is refused (#4046). */
  clearDraft?(mindId: string, callId?: string): void;
  /** Records Blocks added or rewritten by a `meeting-notes` `propose_changes` call (#4270). */
  meetingWrite?(info: {
    addedBlockIds: readonly string[];
    rewrittenBefore?: Readonly<Record<string, string>>;
    request?: string;
    applied?: boolean;
  }): void;
  /** Live bounded-set read count when the turn has unread Documents in scope (#3977). */
  coverageStatus?(): { read: number; total: number } | null;
  /** Reports `run_analysis` wait/startup phase so the User sees plain-word status (#4213). */
  analysisPhase?(phase: "starting" | "running" | "still-starting" | "busy"): void;
}

/** A request of changes in the front Note that applies at once, and what it changed, as its line counts. */
export type AskedInFront = NoteChangeApplied;

export type RunGrant = CheckRun | ConversationRun;

export function createAskedChecks(
  now: () => string,
  onEnd?: (end: AskedCheckEnd) => void,
  onExpire?: (mindId: string, runPrefix: string) => number,
  sleep?: SleepTracker,
) {
  let askSeq = 0;
  let sleptAt: number | null = null;
  const asked = new Map<
    string,
    {
      pairingId: string;
      at: number;
      runId: string;
      timer: ReturnType<typeof setTimeout> | null;
      leftMs: number;
    }
  >();
  /** Back-to-back whole-call refusal tracking per (pairing, target, runScope): a different reason resets it (#3961). */
  const refusals = new Map<string, { reason: string; count: number }>();
  const scopeOf = (pairingId: string, mindId: string, runScope?: string) =>
    runScope ? `${pairingId}\u0000${mindId}\u0000${runScope}` : `${pairingId}\u0000${mindId}`;
  const clearAskRefusals = (mindId: string, askRunId: string) => {
    const prefix = `${askRunId}:`;
    for (const key of refusals.keys()) {
      const parts = key.split("\u0000");
      if (parts[1] === mindId && (!parts[2] || parts[2].startsWith(prefix))) {
        refusals.delete(key);
      }
    }
  };
  const expire = (mindId: string, runId: string) => {
    const current = asked.get(mindId);
    if (!current || current.runId !== runId) return;
    if (current.timer !== null) clearTimeout(current.timer);
    asked.delete(mindId);
    clearAskRefusals(mindId, current.runId);
    const unkept = onExpire?.(mindId, `${current.runId}:`) ?? 0;
    onEnd?.({
      pairingId: current.pairingId,
      mindId,
      reason: "timeout",
      ...(unkept > 0 && { unkept }),
    });
  };
  const arm = (mindId: string, runId: string, ms: number): ReturnType<typeof setTimeout> | null => {
    if (sleep?.sleeping()) return null;
    const timer = setTimeout(() => expire(mindId, runId), ms);
    timer.unref?.();
    return timer;
  };
  const offSleep = sleep?.onSleep(() => {
    sleptAt = Date.parse(now());
    for (const entry of asked.values()) {
      if (entry.timer !== null) clearTimeout(entry.timer);
      entry.timer = null;
      entry.leftMs = Math.max(0, ASKED_CHECK_MS - Math.max(0, sleptAt - entry.at));
    }
  });
  const offWake = sleep?.onWake(() => {
    const at = Date.parse(now());
    const shift = sleptAt === null ? 0 : Math.max(0, at - sleptAt);
    sleptAt = null;
    for (const [mindId, entry] of [...asked.entries()]) {
      entry.at += shift;
      if (entry.timer === null) entry.timer = arm(mindId, entry.runId, entry.leftMs);
    }
  });
  return {
    /** The User asked `pairingId` to check the Note: the agent asked before it no longer may. */
    asked(pairingId: string, mindId: string): void {
      const previous = asked.get(mindId);
      if (previous) {
        if (previous.timer !== null) clearTimeout(previous.timer);
        clearAskRefusals(mindId, previous.runId);
      }
      const runId = `ask-${++askSeq}`;
      const timer = arm(mindId, runId, ASKED_CHECK_MS);
      asked.set(mindId, { pairingId, at: Date.parse(now()), runId, timer, leftMs: ASKED_CHECK_MS });
    },
    /** The current ask's run id for `pairingId` on `mindId`, or null when none stands (#3961). */
    runId(pairingId: string, mindId: string): string | null {
      const ask = asked.get(mindId);
      if (!ask || ask.pairingId !== pairingId) return null;
      if (!sleep?.sleeping() && Date.parse(now()) - ask.at > ASKED_CHECK_MS) {
        expire(mindId, ask.runId);
        return null;
      }
      return ask.runId;
    },
    /** Whether the User asked `pairingId` to check the Note, and the ask still stands. */
    holds(pairingId: string, mindId: string): boolean {
      const ask = asked.get(mindId);
      if (!ask) return false;
      if (!sleep?.sleeping() && Date.parse(now()) - ask.at > ASKED_CHECK_MS) {
        expire(mindId, ask.runId);
        return false;
      }
      return ask.pairingId === pairingId;
    },
    /** The check ended: the ask is over, and listeners are told so the UI stops showing working (#3961). */
    end(
      pairingId: string,
      mindId: string,
      detail?: Pick<AskedCheckEnd, "reason" | "cause" | "unkept">,
    ): void {
      const existing = asked.get(mindId);
      if (existing?.pairingId === pairingId) {
        if (existing.timer !== null) clearTimeout(existing.timer);
        asked.delete(mindId);
        clearAskRefusals(mindId, existing.runId);
        onEnd?.({
          pairingId,
          mindId,
          ...(detail?.reason && { reason: detail.reason }),
          ...(detail?.cause && { cause: detail.cause }),
          ...(detail?.unkept !== undefined && detail.unkept > 0 && { unkept: detail.unkept }),
        });
      }
    },
    /** IncarnaMind started an agent for the Note's check (./ownRun): an agent asked before no longer may. */
    withdraw(mindId: string): void {
      const existing = asked.get(mindId);
      if (!existing) return;
      if (existing.timer !== null) clearTimeout(existing.timer);
      asked.delete(mindId);
      clearAskRefusals(mindId, existing.runId);
    },
    /** Clears active ask timers on shutdown so no timer outlives the core. */
    close(): void {
      offSleep?.();
      offWake?.();
      for (const ask of asked.values()) if (ask.timer !== null) clearTimeout(ask.timer);
      asked.clear();
      refusals.clear();
    },
    /** Records a back-to-back `report_check` refusal for `reason` and returns how many times it occurred in a row. */
    recordReportRefusal(
      pairingId: string,
      mindId: string,
      reason: string,
      runScope?: string,
    ): number {
      const key = scopeOf(pairingId, mindId, runScope);
      const prev = refusals.get(key);
      const next = prev?.reason === reason ? prev.count + 1 : 1;
      refusals.set(key, { reason, count: next });
      if (refusals.size > 200) {
        const oldest = refusals.keys().next().value;
        if (oldest !== undefined) refusals.delete(oldest);
      }
      return next;
    },
    /** Clears tracked refusals once a `report_check` succeeds on this Note. */
    clearReportRefusals(pairingId: string, mindId: string, runScope?: string): void {
      refusals.delete(scopeOf(pairingId, mindId, runScope));
    },
  };
}

export type AskedChecks = ReturnType<typeof createAskedChecks>;
