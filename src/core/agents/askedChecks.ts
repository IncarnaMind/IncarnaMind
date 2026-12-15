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
  type AgentActivity,
  type AgentClientId,
  type AgentHandedFileInfo,
  type AgentSavedFile,
  type AgentToolName,
  ASKED_CHECK_MS,
  type AskedCheckEnd,
  type NoteChangeApplied,
  type NoteReadBatch,
  type NoteSelectionBlock,
} from "../api";
import type { CheckReportUsage } from "../ownAiUsage";
import { isSealedCheckClient } from "./clients";
import { CONVERSATION_FILES_OMITTED_TOOLS } from "./conversationFilesPrompt";
import type { OwnAiNoteCheck } from "./ownRun";
import type { RunCallDeclaredScope, RunCallRead } from "./readCoverage";
import type { ReplyWritingHears } from "./replyWritingTypes";

export { ASKED_CHECK_MS };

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
  /** Called when this run hits a repeated whole-call refusal so only this run stops (#3961). */
  onRepeated?: (detail?: RepeatedRefusalDetail) => void;
  /**
   * Begins the key of every run its reports record under, the same for each run of one check, so
   * the check's end finalizes its own runs and no other check's (#3961).
   */
  runPrefix?: string;
  /** Model id reported by the program for this run, or null when unreported (#4303). */
  reportedModel?(): string | null;
}

/**
 * Every Tool a Note's conversation needs (#3653, #4043): includes `hand_over_file` so a file the
 * run made reaches the Library by its path, and omits `read_request` because each turn already
 * carries the User's request and the Note's `mindId` (never a queued external handoff).
 */
export const CONVERSATION_TOOLS: readonly AgentToolName[] = AGENT_TOOLS.filter(
  (tool) => tool !== "read_request" && tool !== "start_writing",
);

/**
 * Conversation tools tailored to `client`: omits `check_this_note` for clients that cannot run
 * sealed background checks, and omits the six reading Tools (while offering `start_writing`)
 * when `conversationFiles` is on (#4392).
 */
export const conversationToolsFor = (
  client: string | null | undefined,
  options?: { readonly conversationFiles?: boolean },
): readonly AgentToolName[] => {
  const base =
    client && !isSealedCheckClient(client as AgentClientId)
      ? CONVERSATION_TOOLS.filter((tool) => tool !== "check_this_note")
      : CONVERSATION_TOOLS;
  return options?.conversationFiles === true
    ? [...base.filter((tool) => !CONVERSATION_FILES_OMITTED_TOOLS.has(tool)), "start_writing"]
    : base;
};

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
  /** True when the conversation receives Documents and other Notes as files in `library/` (#4392). */
  conversationFiles?: boolean;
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
    selection: readonly SelectedInBlock[] | null;
    words: string;
    folder: string | null;
    /** True when the active request came from "Ask your AI to fix" on a check result (#4048). */
    fixAsk?: true;
    /** Explicit purpose carried from the control that sent the active request (#4267, #4285). */
    purpose?: import("./noteAskPurpose").NoteRequestPurpose;
    /** True when the active request carries the meeting-notes purpose (#4270). */
    meetingNotes?: true;
    /** Waiting proposal being revised from its Change Card (#3655). */
    reviseProposal?: { request: string; ids: string[] };
  };
}

/** What the server already knows a Tool call names as it starts, from its own input. */
export interface CallStarting {
  summary?: string;
  readBatch?: NoteReadBatch;
  documentIds?: readonly string[];
}

/** What a conversation's run hears of its own calls, and only its own (#3627). */
export interface ConversationHears extends ReplyWritingHears {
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
  /** Looks up a mirrored file path in `library/` for `report_check` file quotes (#4392). */
  lookupFile?(rawPath: string): import("./conversationFilesPlan").ConversationFileLookup | null;
  /** Mirrored Library subfolder name for this conversation when files mode is on (#4392). */
  libraryDir?(): string | null;
}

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
}

/** A call of a run, as its activity row records it, and any file it saved or handed over. */
export type RunCall = Pick<
  AgentActivity,
  "tool" | "summary" | "outcome" | "problem" | "writeProblem" | "count" | "effects" | "documentIds"
> & {
  saved?: AgentSavedFile;
  checkReport?: CheckReportUsage;
  handed?: AgentHandedFileInfo;
  readBatch?: NoteReadBatch;
  /** Continuation and restart cursors for a `read_passages` call, used if delivery is cut (#3948). */
  readCursor?: { next?: string; restart?: string };
  nothingLeft?: true;
  /** Exact Document coverage delivered by read Tools during this call (#3977). */
  reads?: readonly RunCallRead[];
  /** Confirmed Folder or Document list declared by the AI through this call (#3977). */
  declared?: RunCallDeclaredScope;
  /** True when a multi-purpose Tool (`run_analysis`, `list_minds`) actually touched Documents (#3977). */
  touchedDocuments?: boolean;
  /** Proposal request id, counts, and touched Block ids of a `propose_changes` call, for Note cards and Open. */
  changeRequest?: string;
  /** Earlier owned requests whose Proposals are still pending and now wait with this call. */
  heldRequests?: { request: string; count: number }[];
  changeCounts?: {
    changed: number;
    added: number;
    removed: number;
    tables: number;
    tablesRemoved: number;
  };
  changeFilled?: true;
  blockIds?: string[];
  /** Published or updated Canvas id and version (`publish_canvas`, `update_canvas`). */
  canvasId?: string;
  canvasVersion?: number;
  /** Saved or handed agent file id and version (`save_as_word`, `hand_over_file`). */
  fileId?: string;
  fileVersion?: number;
};

/** A request of changes in the front Note that applies at once, and what it changed, as its line counts. */
export type AskedInFront = NoteChangeApplied;

export type RunGrant = CheckRun | ConversationRun;

export function createAskedChecks(
  now: () => string,
  onEnd?: (end: AskedCheckEnd) => void,
  onExpire?: (mindId: string, runPrefix: string) => number,
) {
  let askSeq = 0;
  const asked = new Map<
    string,
    { pairingId: string; at: number; runId: string; timer: ReturnType<typeof setTimeout> }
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
    clearTimeout(current.timer);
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
  return {
    /** The User asked `pairingId` to check the Note: the agent asked before it no longer may. */
    asked(pairingId: string, mindId: string): void {
      const previous = asked.get(mindId);
      if (previous) {
        clearTimeout(previous.timer);
        clearAskRefusals(mindId, previous.runId);
      }
      const runId = `ask-${++askSeq}`;
      const timer = setTimeout(() => expire(mindId, runId), ASKED_CHECK_MS);
      timer.unref?.();
      asked.set(mindId, { pairingId, at: Date.parse(now()), runId, timer });
    },
    /** The current ask's run id for `pairingId` on `mindId`, or null when none stands (#3961). */
    runId(pairingId: string, mindId: string): string | null {
      const ask = asked.get(mindId);
      if (!ask || ask.pairingId !== pairingId) return null;
      if (Date.parse(now()) - ask.at > ASKED_CHECK_MS) {
        expire(mindId, ask.runId);
        return null;
      }
      return ask.runId;
    },
    /** Whether the User asked `pairingId` to check the Note, and the ask still stands. */
    holds(pairingId: string, mindId: string): boolean {
      const ask = asked.get(mindId);
      if (!ask) return false;
      if (Date.parse(now()) - ask.at > ASKED_CHECK_MS) {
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
        clearTimeout(existing.timer);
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
      clearTimeout(existing.timer);
      asked.delete(mindId);
      clearAskRefusals(mindId, existing.runId);
    },
    /** Clears active ask timers on shutdown so no timer outlives the core. */
    close(): void {
      for (const ask of asked.values()) clearTimeout(ask.timer);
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
