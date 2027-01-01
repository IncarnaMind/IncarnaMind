import type { OwnAiCheckStarted } from "../agents/ownAiCheckStarted";
import type { OwnAiEnvProblem, OwnAiScopeProblem } from "../agents/ownAiProblems";
import type { Language } from "../language";
import type { AgentClientId, AgentPairing, AskedSentence } from "./agents";
import type { OwnAiCheckProblem } from "./checkRuns";
import type { TextRange } from "./conversations";
import type { ClaimCheckAction } from "./editActions";

/** A check the User asked of their AI in its own chat ended (#3961). */
export interface AskedCheckEnd {
  mindId: string;
  pairingId: string;
  /** Set when the check ended without landing every sentence. */
  reason?: "refused" | "timeout";
  /** What caused the repeated refusal when `reason === "refused"`. */
  cause?: "changed" | "beyond-reach" | "failed";
  /** Sentences whose evidence couldn't be kept while the other marks landed. */
  unkept?: number;
}

/** How far a check on the User's own AI has come: `done` of the `total` sentences it judges (#3946). */
export interface OwnAiCheckProgress {
  mindId: string;
  pairingId: string;
  done: number;
  total: number;
}

/** Whether a program says nothing for a while, or that it can't reach its AI service and tries again. */
export type ProgramQuiet = boolean | "unreached";

/** Whether nothing has come for a minute from the program checking `mindId` (#4995). */
export interface OwnAiCheckQuiet {
  mindId: string;
  pairingId: string;
  quiet: ProgramQuiet;
}

/** Built-in Check actions whose running state is shared across open windows (#3937). */
export type RunningCheckAction =
  | Exclude<ClaimCheckAction, "find-support" | "check-against-document">
  | "whole-mind"
  | "reading";

/** A built-in Check running on a Note right now, shared across windows (#3937). */
export interface RunningNoteCheck {
  mindId: string;
  requestId: string;
  action: RunningCheckAction;
}

/** Event emitted when a built-in Check on a Note starts or finishes (#3937). */
export interface NoteCheckRunningEvent extends RunningNoteCheck {
  running: boolean;
}

/** All checks running across the app right now, so a second window shows them with Stop (#3937). */
export interface RunningChecks {
  builtIn: RunningNoteCheck[];
  ownAi: OwnAiCheckStarted[];
}

/** A check of a Note-input reply on the User's own AI ended (#3889). */
export interface ReplyCheckEnd {
  turnId: string;
  conversationId: string;
  mindId: string;
  pairingId: string;
  outcome: "landed" | "stopped" | "failed";
  problem: OwnAiCheckProblem | null;
  /** Sentences whose evidence couldn't be kept while the other marks landed (#3961). */
  unkept?: number;
  /** As a Note's check's (`OwnAiCheckEnd`). */
  marked?: true;
}

/**
 * The words selected in one named Block of a Note (a list's item, not the list), for a request
 * typed at its foot (#3627): the Block's plain text before the selection and after it, which a
 * change inside leaves as they were.
 */
export interface NoteSelectionBlock {
  blockId: string;
  before: string;
  after: string;
}

/** Structured fix request from "Ask your AI to fix", gated in the core against the pairing (#4059). */
export interface NoteFixRequest {
  sentences: AskedSentence[];
  language: Language;
}

/** A waiting change the User is asking their own AI to revise from its Change Card (#3655). */
export interface NoteReviseProposal {
  request: string;
  ids: string[];
}

/**
 * Why a request at a Note's foot didn't go or didn't finish: the check's reasons, and "read-only",
 * the connection may only read and the request would change something.
 */
export type NoteTurnProblem =
  | Exclude<
      OwnAiCheckProblem,
      | OwnAiScopeProblem
      | "no-new-results"
      | "partly-checked"
      | "changed"
      | "evidence-unkept"
      | "disk-full"
      | "check-unsupported"
      | "managed-settings"
    >
  | "read-only"
  /** The User said no to sending it to their own AI, and no AI could take it by its link (#4319). */
  | "declined"
  /** The User's own AI must be updated before a Note's conversation can run on it (#3653). */
  | "update"
  /** It ended with no words and nothing changed (#3897). */
  | "no-reply"
  /** It landed with what it had said, the work it put in the background stopped unfinished (#3897). */
  | "background-stopped"
  /** OpenCode's inherited `OPENCODE_CONFIG_CONTENT` environment variable is not valid JSON (#3653). */
  | "bad-config"
  | OwnAiEnvProblem
  /** The conversation's folder couldn't be made (#3959). */
  | "folder"
  /** What the data folder kept of the conversation couldn't be moved out of it, or not yet (#3959). */
  | "unmoved"
  /** The agent never finished loading IncarnaMind's Tools before the turn started (#3966). */
  | "tools-unavailable"
  /** A path IncarnaMind hands the agent holds characters it can't take (#3966). */
  | "unusable-path"
  /** What it read was more than its model holds at once (#3970). */
  | "too-long"
  /** The program is no longer installed on this computer. */
  | "missing"
  /** IncarnaMind closed while this request was still running (#4270). */
  | "app-closed"
  /** A meeting rewrite tried to remove something the User added and never corrected itself (#4319). */
  | "kept-yours"
  /** Mirrored conversation Library files could not be prepared for this request (#4392). */
  | "files-unavailable"
  /** The Note was written by a newer version of IncarnaMind (#4392). */
  | "newer-version"
  /** A reply-stream writing could not be placed in the Note and was kept in the reply instead (#4392). */
  | "writing-in-reply"
  /** A held or queued request grew past what its connected program takes in one request (#822). */
  | "too-much-for-program"
  /** A held or queued Fix all grew past what its connected program takes in one request (#822). */
  | "fix-too-much-for-program"
  /** A Document quoted by the request is no longer shared with this AI (#822). */
  | "document-not-shared"
  /** A saved quote can no longer be checked (#822). */
  | "quote-unverifiable";

/** Part of a Note's chosen Search scope that the asked AI cannot read when a turn starts (#4275). */
export interface NoteScopeOutside {
  target: "folder" | "document" | "documents";
  /** True when the unreached part is behind a work wall while the AI was given All. */
  walled?: true;
}

/**
 * How a request at a Note's foot went to the User's own AI: "started", in the background; "sent",
 * while a request of the conversation runs: held by IncarnaMind until that reply ends, then sent
 * as a request of its own (#3765); "link", no agent can run it so and it goes by the link;
 * "problem", one can't run now, with why.
 */
export type NoteRequestStart =
  | {
      kind: "started";
      pairing: AgentPairing;
      conversationId: string;
      turnId: string;
      /** Model override the core chose for this request, or null when running on the program's default. */
      model?: string | null;
      /** Present when the Note's chosen Search scope is wholly or partly outside `pairing`'s reach. */
      scopeOutside?: NoteScopeOutside;
    }
  | {
      kind: "sent";
      pairing: AgentPairing;
      conversationId: string;
      turnId: string;
      /** Model override the core chose for this queued request, or null when running on default. */
      model?: string | null;
      /** Present when the Note's chosen Search scope is wholly or partly outside `pairing`'s reach. */
      scopeOutside?: NoteScopeOutside;
    }
  /** A request about words selected, while one of the conversation's runs: it is not sent (#3765). */
  | { kind: "busy"; pairing: AgentPairing }
  | { kind: "link" }
  | {
      kind: "problem";
      pairing: AgentPairing;
      problem: NoteTurnProblem;
      conversationId?: string;
      turnId?: string;
      hadQueued?: boolean;
      versions?: { found: string; lowest: string };
    };

/** A Note a conversation touched (asked from, changed or created), as History lists it (#3731). */
export interface NoteConversationNote {
  mindId: string;
  title: string;
  /** True when the Note has been moved to Recently deleted or deleted permanently. */
  deleted: boolean;
}

/** One conversation in the User's own-AI conversation history (#3731). */
export interface NoteConversationSummary {
  id: string;
  pairingId: string;
  agent: string;
  /** The program this conversation runs on (e.g. `qwen-code`), when known (#4049). */
  client?: AgentClientId;
  /** User-chosen title, or null to show `firstRequest`. */
  title: string | null;
  /** Words of the first request in the conversation. */
  firstRequest: string;
  /** Notes touched by the conversation, most recently touched first. */
  notes: NoteConversationNote[];
  /** ISO 8601 UTC of the latest turn. */
  updatedAt: string;
  /** Whether a request of this conversation is running now. */
  running: boolean;
  /**
   * How its newest request the User hasn't seen ended, when it finished or failed while its Note
   * wasn't in front; absent once the Note is opened, and for one the User stopped (#4603).
   */
  ended?: "landed" | "failed";
  /** The Note that request was asked in: opening it marks the request seen. */
  endedIn?: string;
}

/**
 * A Note's conversation that holds every word searched for, in its requests, its replies or the
 * name the User gave it: the turn that holds the most of them, and an excerpt of it. `turnId` is
 * null when only its name does; the excerpt is then its first request's.
 */
export interface NoteConversationMatch {
  conversation: NoteConversationSummary;
  turnId: string | null;
  excerpt: string;
  highlights: TextRange[];
}

/** A change in the Note asked from that applied at once: its request, and what it changed (#3627). */
export interface NoteChangeApplied {
  mindId: string;
  request: string;
  /**
   * Paragraphs changed, added whole, and tables added: what this change moved the request's count
   * in the Note by, so the request's changes added up count each paragraph once. Below 0 when it
   * takes out what an earlier change of the request wrote (#3762).
   */
  changed: number;
  added: number;
  /** Whole paragraphs/headings removed when no paragraphs were added or edited. */
  removed?: number;
  /** Tables added or removed whole. */
  tables: number;
  /** Tables removed whole (subset of `tables`). */
  tablesRemoved?: number;
  /**
   * In a Note the agent wrote: applied already, with its own Undo there (#3371), so nothing is left
   * for the window to apply; the line still counts it.
   */
  own?: true;
  /** The Note held no body paragraphs before this change, so it was written rather than changed. */
  filled?: true;
  /** Surviving Block ids touched by this change, first change first, so Open can scroll to it. */
  blockIds?: string[];
}

/** One Note created or changed by an own-AI conversation turn, persisted so its card survives reload. */
export interface NoteTurnChange {
  mindId: string;
  /** Current Note title, or last known title when deleted. */
  title: string;
  /** True when this turn created this Note via `create_mind`. */
  created?: true;
  /** True when this turn wrote into a Note that held no body paragraphs. */
  filled?: true;
  /** Paragraphs changed (or mixed edits/adds/removals). */
  changed: number;
  /** Paragraphs added whole. */
  added: number;
  /** Paragraphs removed whole (equals `changed` when removals-only). */
  removed: number;
  /** Tables added whole. */
  tablesAdded: number;
  /** Tables removed whole. */
  tablesRemoved: number;
  /** Changes left waiting at turn end; live counts come from `requests`. */
  waiting: number;
  /** Proposal request ids written to this Note by this turn, tying waiting proposals to this turn. */
  requests: string[];
  /** Subset of `requests` that waited for the User at turn end, so Accept decisions count without double-counting auto-applied edits. */
  waitingRequests?: string[];
  /** Accepted waiting proposals already reflected in `changed` when hydrated from the Note's stored state. */
  accepted?: number;
  /** Surviving Block ids touched by this turn in this Note, first change first. */
  blockIds: string[];
}

/** How one Document in a turn's reading summary was handled (#3977). */
export interface NoteReadDocument {
  documentId: string;
  name: string;
  state: "read" | "earlier" | "partial" | "searched" | "untouched";
  /** Present when the Document was read (whole or in part) through `run_analysis` code rather than Passages. */
  via?: "code";
}

/** One unreadable Document in an asked-about set, excluded from `total` and named on press (#3977). */
export interface NoteUnreadableDocument {
  documentId: string;
  name: string;
  reason: "processing" | "failed" | "no-text";
}

/** True count of Documents read in full vs searched or untouched during one Note-conversation turn (#3977). */
export interface NoteTurnReading {
  /** "scope": app-known Note/Folder/selection set; "declared": Tool-declared set; "open": no bounded set; "unknown": program events didn't name opened files (#4392). */
  kind: "scope" | "declared" | "open" | "unknown";
  /** Live readable Documents in the asked-about set at run end; null when `kind` is `"open"` or `"unknown"`. */
  total: number | null;
  /**
   * Single conversation-session count (`readThisTurn + readEarlier`): Documents of the set read in
   * full in this conversation's current uncompacted session at their current content hash.
   */
  read: number;
  /** Documents of the set read in full during this turn. */
  readThisTurn: number;
  /** Documents of the set read in full in an earlier uncompacted turn (same contentHash). */
  readEarlier: number;
  /** Documents of the set read only in part (neither read in full this turn nor earlier). */
  partial: number;
  /** Documents of the set matched by search only (neither read in full nor read in part). */
  searched: number;
  /** Documents in the asked-about set never opened or searched (`0` when `kind === "open"`). */
  untouched: number;
  /** True when `search` ran during this turn. */
  searchedSet: boolean;
  /** Per-Document breakdown so a press names unread ones even after a restart. */
  documents: NoteReadDocument[];
  /** Live Documents outside a bounded set read during this turn (never counted in `read` or `total`). */
  alsoRead?: NoteReadDocument[];
  /** Unreadable Documents in a bounded set (excluded from `total`, named on press). */
  unreadable?: NoteUnreadableDocument[];
}

/** Outcome of bringing back a discarded "Not sent" message for Undo (#3815). */
export type RestoreDiscardedResult = "restored" | "already-restored" | "gone";
