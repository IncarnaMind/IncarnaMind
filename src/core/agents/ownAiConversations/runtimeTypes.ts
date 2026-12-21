import type { OwnAiClient, OwnAiRunner } from "../../adapters";
import type {
  AgentPairing,
  NoteAnswer,
  NoteChangeApplied,
  NoteComposedRequest,
  NoteFixRequest,
  NoteQuestion,
  NoteQuoteCheck,
  NoteRequestPurpose,
  NoteReviseProposal,
  NoteStep,
  NoteTurnChange,
  NoteTurnEvent,
  NoteTurnReading,
  SearchScope,
} from "../../api";
import type { SelectedInBlock, SingleSentenceCheckScope } from "../askedChecks";
import type { OwnAiLiveMeeting } from "../noteRequestPrompt";
import type { OwnAiNoteCheck } from "../ownRun";
import type { ReadVersion } from "../readCoverage";
import type { createRequestTraceChannel } from "../requestTrace";
import type { RunStop } from "../runStop";
import type { ConversationRow } from "./types";

/** A conversation's request running. */
export interface Running {
  pairing: AgentPairing;
  conversationId: string;
  /** The Note the running turn started on: mid-run follow-ups stay on it (#3731). */
  mindId: string;
  stop: RunStop;
  ended: Promise<void>;
  live: Live;
}

export interface Preflighting {
  pairing: AgentPairing;
  conversationId: string;
  mindId: string;
  turnId: string;
  startedAt: string;
  stop: AbortController;
  ended: Promise<void>;
}

/**
 * What a running request lets the windows reach: the request its AI works on, its waiting
 * questions and their answers, and the requests sent into it meanwhile (#3765).
 */
export interface TurnRunRecord {
  steps: readonly NoteStep[];
  workedMs: number;
  reading: NoteTurnReading | null;
  readVersions: readonly ReadVersion[];
  compacted: boolean;
}

export interface SentMeta {
  /** The Note it was asked from, when not the run's own. */
  mindId?: string;
  caret?: string;
  caretBlockId?: string;
  scope?: SearchScope;
  fixAsk?: true;
  fix?: NoteFixRequest;
  composed?: NoteComposedRequest;
  quoteCheck?: NoteQuoteCheck;
  reviseProposal?: NoteReviseProposal;
  purpose?: NoteRequestPurpose;
  meetingTemplate?: NonNullable<OwnAiLiveMeeting["template"]>;
  meetingUserName?: string | null;
  checkAtSend?: OwnAiNoteCheck;
}

export interface Live {
  turnId(): string | null;
  questions(): NoteQuestion[];
  answer(questionId: string, answer: NoteAnswer): void;
  now(): NoteTurnEvent | null;
  send(turnId: string, words: string, meta?: SentMeta): void;
  /** Null when it holds no such request its AI hasn't taken; else whether `write` recorded it gone. */
  takeBack(turnId: string, write: () => boolean): boolean | null;
  /** Tells every window again of the request now, as the messages sent or held meanwhile change. */
  told(): void;
  /** Keeps each request sent meanwhile that its AI hadn't taken as never sent. */
  unsent(): boolean;
  /** Updates a settled reply's cached `checkDoc` while the conversation's run is still live. */
  checkDocSaved(turnId: string, bytes: Uint8Array): void;
  /** Finalized steps, active duration, and reading coverage for the active turn if the run throws. */
  runRecord(): TurnRunRecord | undefined;
  /** Landed Note changes for the active turn, carried when `converse()` throws unexpectedly. */
  landed(): {
    reply: string;
    applied: NoteChangeApplied[];
    waiting: { mindId: string; title: string; count: number }[];
    made: { mindId: string; title: string }[];
    noteChanges: NoteTurnChange[];
    waitingRequests: ReadonlySet<string>;
  };
  /** Usage-tracking state for the currently active turn, used if the run throws unexpectedly. */
  usage(): {
    startedAt: string;
    wroteNote: boolean;
    madeNote: boolean;
    carriedCitations: boolean;
    tracked: boolean;
  };
  /** Drops usage-data tracking for any in-flight turns and checks in this run. */
  clearUsage(): void;
}

/**
 * A message the User sent while a request of the conversation ran, held by IncarnaMind rather
 * than handed to its AI until that reply ends (#3765), with the agent, Note and model it was sent on.
 */
export interface Held extends SentMeta {
  turnId: string;
  conversationId: string;
  mindId: string;
  words: string;
  pairing: AgentPairing;
  model: string | undefined;
  /** The windows its editor is open in, by their own id: it isn't sent until each closes. */
  editors: Set<string>;
  /** It couldn't be kept as never sent: it goes only when the User sends it. */
  stays?: boolean;
  /** Send now was pressed while an earlier turn was still in preflight (#4113). */
  sendNowOnStart?: true;
}

export interface PreflightStart {
  runner: OwnAiRunner;
  pairing: AgentPairing;
  client: OwnAiClient;
  mindId: string;
  conversation: ConversationRow;
  turnId: string;
  at: string;
  stopped: AbortController;
  askedIn: () => string | null;
  opened: () => void;
  settled: () => void;
  verifiedInstalled: boolean | null;
  verifiedFresh: boolean;
  model: string | undefined;
  storedModel: () => string | undefined;
  blank: boolean;
  turnRequest: string;
  quote: string;
  caret: string;
  caretBlockId?: string;
  selection: SelectedInBlock[] | null;
  scope: SearchScope | undefined;
  fixAsk: boolean;
  fixInput: NoteFixRequest | null;
  composedInput: NoteComposedRequest | null;
  effectiveQuoteCheck: NoteQuoteCheck | undefined;
  reviseProposal: NoteReviseProposal | undefined;
  purpose: NoteRequestPurpose | undefined;
  narrow?: SingleSentenceCheckScope;
  checkAtSend?: OwnAiNoteCheck;
  fromQueue?: true;
}

export interface ConverseTurn {
  mindId: string;
  pairing: AgentPairing;
  turnId: string;
  conversation: ConversationRow;
  request: string;
  quote: string;
  caret: string;
  caretBlockId?: string;
  selection: SelectedInBlock[] | null;
  model: string | undefined;
  scope?: SearchScope;
  fixAsk?: true;
  fix?: NoteFixRequest;
  composed?: NoteComposedRequest;
  quoteCheck?: NoteQuoteCheck;
  reviseProposal?: NoteReviseProposal;
  purpose?: NoteRequestPurpose;
  narrow?: SingleSentenceCheckScope;
  checkAtSend: OwnAiNoteCheck | undefined;
  stop: RunStop;
  live: Live;
  trace: ReturnType<typeof createRequestTraceChannel> | undefined;
}
