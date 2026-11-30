/**
 * The checks the User asked of their own AI (#3622). Pressing Check with no model set up asks one
 * connected agent to check the Note (./ask). While that ask stands, that agent may take the Note's
 * sentences and hand back its marks as it does for a Note it wrote: a Note the User wrote too, and
 * on a connection that may only read, since marks change none of the Note's words and the User
 * chose that agent with the press. One agent at a time for each Note, the last one asked; kept on
 * this device for as long as IncarnaMind runs.
 */

import type { CheckShare } from "../answers/checks/judgedOutside";
import {
  AGENT_TOOLS,
  type AgentActivity,
  type AgentSavedFile,
  type AgentToolName,
  type NoteChangeApplied,
  type NoteSelectionBlock,
} from "../api";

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

/**
 * A connection IncarnaMind started for one check the User pressed (./ownRun): its Note (or reply
 * turn, #3889), and the Tools it may call. The grant is the run's only hold on the target: the run
 * records no ask, so the agent's own connections gain nothing from it, and nothing of it stands
 * once the run ends.
 */
export interface CheckRun {
  kind: "check";
  mindId: string;
  /** Present when checking a Note-input reply turn rather than a Note (#3889). */
  reply?: { turnId: string; scopeMindId: string };
  tools: readonly AgentToolName[];
  /**
   * Whether the User stopped the check, or it is over: a call heard after Stop writes nothing and
   * adds no activity line (#3885, #3889).
   */
  stopped?: () => boolean;
  /** The Note's sentences this run draws from, with the runs beside it (#3946). */
  share?: CheckShare;
  /**
   * Each call of the run, as its activity row records it: the check hears its own calls and none of
   * the agent's other connections, which may check the same Note meanwhile (#3955).
   */
  called?(call: RunCall): void;
}

/**
 * Every Tool of the connection: a Note's conversation runs the command line with its own tools, so
 * a file it made reaches the Library by its path, as from the agent the User runs themselves
 * (#3653).
 */
export const CONVERSATION_TOOLS = AGENT_TOOLS;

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
  /**
   * The Note asked from, the words selected in it, and what the User typed; and the real path of
   * the conversation's own folder, the only place a file by its path is taken from (null: none is).
   */
  front: {
    mindId: string;
    selection: readonly SelectedInBlock[] | null;
    words: string;
    folder: string | null;
  };
}

/** What a conversation's run hears of its own calls, and only its own (#3627). */
export interface ConversationHears {
  /**
   * Each call of the run as IncarnaMind starts it, once it is let in. What it returns hears the
   * rest of that call, for the request the run was on as it started: the AI may take a request
   * sent meanwhile before the call ends (#3765).
   */
  calling?(tool: AgentToolName): CallHears;
  /** A call refused before it started, as its activity row records it. */
  called?(call: RunCall): void;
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
  /** The call ended, however it ended. */
  ended(): void;
  /**
   * Whether a window is left to apply the request's changes once it ends: not once the window
   * that asked has closed (#3901). Absent: the one that asked applies them.
   */
  applies?(): boolean;
}

/** A call of a run, as its activity row records it, and the file it saved for the User, if any. */
export type RunCall = Pick<
  AgentActivity,
  "tool" | "summary" | "outcome" | "problem" | "count" | "effects" | "documentIds"
> & { saved?: AgentSavedFile };

/** A request of changes in the front Note that applies at once, and what it changed, as its line counts. */
export type AskedInFront = NoteChangeApplied;

export type RunGrant = CheckRun | ConversationRun;

/**
 * How long an ask stands. #3587's six real checks took 30 to 97 seconds from the press to the
 * marks; this leaves room for a Note many times longer, and for a User who sends the request a
 * while after pressing Check.
 */
export const ASKED_CHECK_MS = 30 * 60_000;

export function createAskedChecks(now: () => string) {
  const asked = new Map<string, { pairingId: string; at: number }>();
  return {
    /** The User asked `pairingId` to check the Note: the agent asked before it no longer may. */
    asked(pairingId: string, mindId: string): void {
      asked.set(mindId, { pairingId, at: Date.parse(now()) });
    },
    /** Whether the User asked `pairingId` to check the Note, and the ask still stands. */
    holds(pairingId: string, mindId: string): boolean {
      const ask = asked.get(mindId);
      if (!ask) return false;
      if (Date.parse(now()) - ask.at > ASKED_CHECK_MS) {
        asked.delete(mindId);
        return false;
      }
      return ask.pairingId === pairingId;
    },
    /** The check landed whole: the ask is over. */
    end(pairingId: string, mindId: string): void {
      if (asked.get(mindId)?.pairingId === pairingId) asked.delete(mindId);
    },
    /** IncarnaMind started an agent for the Note's check (./ownRun): an agent asked before no longer may. */
    withdraw(mindId: string): void {
      asked.delete(mindId);
    },
  };
}

export type AskedChecks = ReturnType<typeof createAskedChecks>;
