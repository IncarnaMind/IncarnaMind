/**
 * Conversations with the User's own command-line AI (ADR-0034, #3627, #3731): the User types a
 * request at the Note's foot or in the conversation column, IncarnaMind runs their agent in the
 * background with a grant that stands for the pairing (./askedChecks), and the conversation
 * follows the User across Notes until they start a new one or pick an earlier one from History.
 * IncarnaMind keeps each conversation's id and its own record of each request and reply; it never
 * reads the agent's transcript, and deletes both copies when the User deletes the conversation
 * from History, deletes its only Note (or every Note it touched) for good, removes the connection
 * or takes the consent back. A conversation shared with another Note stays when one of its Notes
 * is deleted for good. The agent keeps its own abilities, on the User's own settings for it:
 * what it asks before it uses one waits on the User's answer here, and what it does with them
 * shows as steps (#3653). A request typed while one runs goes into that run at once, a turn of its
 * own once the agent takes it (#3765).
 */

import type * as Y from "yjs";
import { translate } from "../../shared/i18n";
import { isLibraryDocumentId } from "../../shared/libraryFacts";
import { MAX_NOTE_ASK_CHARS } from "../../shared/noteAsk";
import { summarizeNoteRead } from "../../shared/noteRead";
import { swallowOwnToolDescriptionRead } from "../../shared/ownToolDescriptionRead";
import { decisionsOn, pendingProposals } from "../../shared/proposals";
import type {
  Logger,
  OwnAiAsk,
  OwnAiClient,
  OwnAiEnd,
  OwnAiFailure,
  OwnAiModel,
  OwnAiProgress,
  OwnAiRunner,
  OwnAiStatus,
} from "../adapters";
import type { AiOutputs } from "../aiOutputs";
import { recordOwnAiTurnUses } from "../aiUseStatement/ownAiTurns";
import {
  type CheckNumbering,
  type CheckShare,
  newCheckNumbering,
} from "../answers/checks/judgedOutside";
import {
  addCitedUnit,
  addCitedVersion,
  type CitationFields,
  type CitedUnits,
  type CitedVersions,
} from "../answers/citedVersions";
import {
  AGENT_TOOLS,
  type AgentClientId,
  type AgentLaunch,
  type AgentPairing,
  type AgentToolName,
  type AskedSentence,
  type Citation,
  NOTE_MODES,
  type NoteAction,
  type NoteAnswer,
  type NoteAnswered,
  type NoteChangeApplied,
  type NoteCitation,
  type NoteConversationNote,
  type NoteConversationSummary,
  type NoteDoing,
  type NoteDraftEvent,
  type NoteDraftSnapshot,
  type NoteFixRequest,
  type NoteHeldEditInput,
  type NoteMode,
  type NoteQuestion,
  type NoteReadBatch,
  type NoteRequestInput,
  type NoteRequestPurpose,
  type NoteRequestStart,
  type NoteReviseProposal,
  type NoteStep,
  type NoteTurn,
  type NoteTurnChange,
  type NoteTurnEvent,
  type NoteTurnLimit,
  type NoteTurnProblem,
  type NoteTurnReading,
  type NoteUnseenTurn,
  type RecordAiUseInput,
  type RestoreDiscardedResult,
  type SearchScope,
} from "../api";
import { errorCodeOf, InvalidInputError, isRecord, TranslatableError } from "../errors";
import { LANGUAGE_NAMES } from "../language";
import {
  checkRunFields,
  conversationRequestOutcome,
  createCheckVerdictTracker,
} from "../ownAiUsage";
import { parseSearchScope } from "../scope";
import type { Database } from "../storage";
import { type AiProgram, aiProgramOf, durationBand, type UsageEventFields } from "../usageEvents";
import type { AgentNoteFolderParts, AgentReadNamed, AgentReadNamedRef } from "./access";
import type {
  ConversationHears,
  ConversationRun,
  RunCall,
  SelectedInBlock,
  SingleSentenceCheckScope,
} from "./askedChecks";
import { isNoteConversationClient, isSealedCheckClient } from "./clients";
import * as convFiles from "./conversationFilesTurn";
import {
  clearLeaseTimer,
  retireStaleWarmLeases,
  type ScopedWarmLease,
  scheduleWarmLeaseIdle,
  waitOrAbort,
  warmLeaseKey,
} from "./conversationLease";
import { handedTitleOf } from "./handedFiles";
import { editHeldMessage } from "./heldEdit";
import { extractCitationTokens } from "./inlineCitations";
import * as activeNoteConversation from "./noteActiveConversation";
import {
  formatFixRequest,
  parseFixRequest as parseFixPayload,
  syncFixRequestInDb,
} from "./noteAskFix";
import { optionAnswerOf, recordedNoteAnswer } from "./noteAskOptions";
import * as noteAskPurpose from "./noteAskPurpose";
import { CHECKING_TOOLS, createTurnChecks, type NoteCheckShareLease } from "./noteCheckShares";
import {
  looksLikeWholeNoteCheck,
  type OwnAiLiveMeeting,
  withMeetingTemplate,
} from "./noteRequestPrompt";
import { activeCallDoing, analysisPhaseHandler, createNoteRunSteps } from "./noteRunSteps";
import { type NoteScopeReaders, noteStartResult, resolvePromptScope } from "./noteSearchScope";
import { landedSnapshotOf, noteChangesOf, recordNoteChange } from "./noteTurnChanges";
import { decideOwnAiPreflight, shouldRecheckOwnAiPreflight } from "./ownAiPreflight";
import { discardTurn, persistFinishedTurn, recordTurnModel } from "./ownAiTurnPersist";
import { type ActiveCall, changedNothing, landedIn, type Taken, taking } from "./ownAiTurnState";
import { checkCameBack } from "./ownCheckProblems";
import type { OwnAiNoteCheck } from "./ownRun";
import { parseTurnSteps } from "./persistedSteps";
import { applyCallLandedUpdate, buildPreloadChecks } from "./preloadCheckTask";
import {
  attachDeliveredMeetingTranscript,
  type ConversationPreloadHooks,
  prepareMeetingTranscriptForTurn,
} from "./preloadMeetingTranscript";
import {
  type EarlierReadingState,
  earlierReadingFrom,
  type LiveDocumentLookup,
  parseReadVersions,
  parseTurnReading,
  type ReadVersion,
} from "./readCoverage";
import {
  createReplyWritingController,
  hasNonWhitespace,
  isNewerVersionWriteCall,
  type PendingTurnEnd,
  trackPendingTurnEnd,
} from "./replyWriting";
import { deliveryOf, fittingRequest, type RequestPreloads } from "./requestPreloads";
import {
  createRequestTraceChannel,
  type RequestTraceStore,
  selectConversationTraceStore,
  traceError,
  traceQuestion,
} from "./requestTrace";
import { parseReviseProposal } from "./reviseProposal";
import { checkTaskAtDelivery, createSentHanding, type SentRequest } from "./sentMeanwhile";
import { createConversationSessions } from "./sessionState";
import { createStreamedDrafts, type DraftTargetResolver } from "./streamedDrafts";

/**
 * A control character in a model's name, which reaches the agent's command line as `--model`: on
 * Windows an npm-installed claude.cmd runs through cmd.exe, where a line break ends the command.
 */
const CONTROL = /\p{Cc}/u;

const MAX_WORDS = MAX_NOTE_ASK_CHARS;
const USER_STOP = Symbol("User stopped the conversation");
/** How often the windows hear what a run is doing at most, as its words come a few at a time. */
const TELL_EVERY_MS = 200;
/** Faster coalescing cadence for live streamed chat reply text, with immediate leading-edge flush. */
const STREAM_TELL_EVERY_MS = 50;
/**
 * How long a run may send nothing, no call of it running here, before the line says it is still
 * waiting for the AI: a line that doesn't change for longer reads as stuck (#3677).
 */
const QUIET_MS = 30_000;
/** How long a mode chosen while a request runs waits on the AI's answer before the input reads it. */
const MODE_ANSWER_MS = 3000;
const isAgentTool = (name: string): name is AgentToolName =>
  (AGENT_TOOLS as readonly string[]).includes(name);
const MAX_QUOTE = 4000;
const MAX_CARET = 200;
const MAX_SELECTED_BLOCKS = 200;

const PROBLEM_OF: Record<Exclude<OwnAiFailure, "lost-conversation">, NoteTurnProblem> = {
  "signed-out": "signed-out",
  "plan-limit": "plan-limit",
  billing: "billing",
  timeout: "timeout",
  isolation: "isolation",
  stalled: "stalled",
  compaction: "compaction",
  unsupported: "failed",
  "check-unsupported": "failed",
  "managed-settings": "failed",
  "unsafe-settings": "unsafe-settings",
  "standing-server": "standing-server",
  "restricted-mode": "restricted-mode",
  outside: "outside",
  unreadable: "unreadable",
  service: "service",
  update: "update",
  "bad-config": "bad-config",
  folder: "folder",
  unmoved: "unmoved",
  "tools-unavailable": "tools-unavailable",
  "unusable-path": "unusable-path",
  missing: "missing",
  other: "failed",
  "too-much": "too-much",
  "too-long": "too-long",
};

/**
 * Whether a run's step comes only once Claude Code has begun its session, and so keeps it: its
 * models, its mode and a word that something came are told before that too.
 */
const BEGUN: Record<OwnAiProgress["kind"], boolean> = {
  heard: false,
  models: false,
  mode: false,
  modeRefused: false,
  model: true,
  thinking: true,
  said: true,
  tool: true,
  writing: true,
  draft: true,
  draftEnd: false,
  quoting: true,
  own: true,
  compacting: true,
  compacted: true,
  taken: true,
  answered: true,
  background: true,
  outside: true,
};

/**
 * Only these progress kinds — plus `tool` / `writing` naming one of `AGENT_TOOLS` — keep a
 * conversation's read set known (#4050). Any own step, background task, `outside` step, other
 * tool name, or unseen kind flips the conversation unknown permanently.
 */
const ALLOWED_CONVERSATION_PROGRESS: ReadonlySet<OwnAiProgress["kind"]> = new Set([
  "heard",
  "taken",
  "answered",
  "compacting",
  "compacted",
  "models",
  "modeRefused",
  "mode",
  "model",
  "said",
  "thinking",
  "quoting",
  "draft",
  "draftEnd",
]);

const isAllowedProgressStep = (step: OwnAiProgress): boolean => {
  if (ALLOWED_CONVERSATION_PROGRESS.has(step.kind)) return true;
  if (step.kind === "tool") return isAgentTool(step.name);
  if (step.kind === "writing") return isAgentTool(step.tool);
  if (step.kind === "own") return step.conversationOnly === true;
  return false;
};

interface ConversationTurnGrant extends Partial<ConversationPreloadHooks> {
  waitForToolsListed?(signal: AbortSignal, fresh?: boolean): Promise<void>;
  onToolsUnavailable?(listener: () => void): () => void;
  discoverOnlyUnlisted?(): boolean;
  toolsAlive?(): boolean;
  setProgramVersion?(version: string | null): void;
  programVersion?(): string | null;
  setModel?(model: string | null): void;
  setPartDelivery?(verified: boolean): void;
  end(): Promise<void>;
}

export interface OwnAiConversationsOptions extends NoteScopeReaders {
  runner: OwnAiRunner | undefined;
  requestTraces?: RequestTraceStore;
  /** Eval-only: allow request traces beyond Claude Code, Codex and OpenCode. */
  traceAllPrograms?: boolean;
  db: Database;
  /** Writes durable `ai_use` rows when a turn ends (#4303). */
  recordAiUse?(inputs: RecordAiUseInput[]): void;
  /** The agents the User can ask about this Note now (or about any Note when null), newest first. */
  askable(mindId: string | null): AgentPairing[];
  /** Whether a fix request's quote may be sent to `pairingId` for `mindId` under walls and reach (#4059). */
  allowFixQuote?(pairingId: string, mindId: string, sentence: AskedSentence): boolean;
  /** Whether a pairing's hosted Note switch is currently on (full hosted-agents consent accepted). */
  isHostedEnabled?(pairing: AgentPairing): boolean;
  /** Whether a pairing's hosted-agents consent was explicitly revoked/declined. */
  isHostedTakenBack?(pairing: AgentPairing): boolean;
  /** Whether a pairing exists only from the Settings › AI tick (no external link setup). */
  isTickedOnly?(pairing: AgentPairing): boolean;
  /** Shared set of programs seen installed in this session across Ask and Check (#4260). */
  everInstalled?: Set<OwnAiClient>;
  /** Per-conversation mirrored Library files hooks when `--conversation-files` is on (#4392). */
  conversationFiles?: convFiles.ConversationFilesTurnHooks;
  /** Clearing-only hooks always wired so files from a prior switch-on launch are still removed (#4392). */
  conversationFilesClear?: convFiles.ConversationFilesCleaner;
  /** Of `tokens`, the Citations IncarnaMind gave this connection or stored on the reply, checked now. */
  citationsOf(
    pairingId: string,
    tokens: readonly string[],
    stored?: ReadonlyMap<string, NoteCitation>,
    mindId?: string,
  ): NoteCitation[];
  /** Resolves sentence handles and inline quotes in a completed reply into durable Citation tokens (#3753, #3889). */
  persistReplyCitations?(
    pairingId: string,
    reply: string,
    mindId?: string,
  ): { reply: string; citations: NoteCitation[] };
  /** Read-only Citation preview for a streaming reply: trims partial handles and verifies complete ones. */
  previewReplyCitations?(
    pairingId: string,
    reply: string,
    mindId?: string,
    cache?: Map<string, Citation | null>,
  ): { reply: string; citations: NoteCitation[] };
  /** Stops running reply checks for deleted turns before/after conversation deletion (#3889). */
  stopReplyChecks?(turnIds: readonly string[]): void;
  /** Releases retained check evidence for deleted reply turns inside the deletion transaction (#3889). */
  releaseReplyRetention?(turnIds: readonly string[]): void;
  readNamed?(pairingId: string, ref: AgentReadNamedRef): AgentReadNamed | null;
  /** App-known Document set asked about for `(pairingId, mindId, explicitScope)`, or null when unscoped (#3977). */
  askScope?(
    pairingId: string,
    mindId: string,
    explicitScope?: SearchScope,
  ): { documentIds: readonly string[]; explicit: boolean } | null;
  /** Live readable and unreadable Document ids in Tool-declared Folders within `pairingId`'s reach (#3977). */
  folderDocumentIds?(
    pairingId: string,
    mindId: string,
    folderIds: readonly string[],
  ): readonly string[];
  /** Splits currently live, reachable Documents for `documentIds` into readable and unreadable (#3977). */
  liveDocuments?(
    pairingId: string,
    mindId: string,
    documentIds: readonly string[],
  ): LiveDocumentLookup;
  /** The Folder a Note is in and the parts its Documents' whole text is read in; else null. */
  noteFolderParts?(
    pairingId: string,
    mindId: string,
    startedVersion?: string | null,
    deliveryVerified?: boolean,
  ): AgentNoteFolderParts | null;
  /** Resolves a streamed `propose_changes` call's target mode and paragraph anchors (#4046). */
  draftTarget?(
    pairingId: string,
    mindId: string,
    front: Pick<ConversationRun["front"], "mindId" | "selection">,
    version?: string,
  ): DraftTargetResolver | null;
  /** A grant for one run, which tells it of its own calls and changes, and of no one else's. */
  conversationGrant(
    pairingId: string,
    front: ConversationRun["front"],
    hears: ConversationHears,
  ): ConversationTurnGrant & { launch: AgentLaunch };
  /**
   * A turn-gated MCP lease for a warm conversation process or pooled server: zero tool access
   * between turns (`beginTurn` / `end`), closed on idle, disconnect, consent revocation, Local
   * mode, or shutdown.
   */
  conversationLease?(
    pairingId: string,
    scope: { conversationId: string; mindId: string },
  ): {
    id: string;
    launch: AgentLaunch;
    waitForToolsListed(signal: AbortSignal): Promise<void>;
    beginTurn(
      front: ConversationRun["front"],
      hears?: ConversationHears,
    ): ConversationTurnGrant & {
      waitForToolsListed(signal: AbortSignal, fresh?: boolean): Promise<void>;
    };
    close(): Promise<void>;
  };
  /** Idle duration before a warm MCP lease self-closes in core; defaults to 65 s. */
  warmLeaseIdleMs?: number;
  /** Waits until IncarnaMind's local agent socket is listening, or rejects if it can't open. */
  ensureReachable?(): Promise<void>;
  /**
   * Asks once for what a request sends, of a connection whose consent doesn't cover it; false:
   * the User said no, or took the consent back in Settings › Privacy.
   */
  consented(pairing: AgentPairing): Promise<boolean>;
  /** Why a run of the agent for the Note may no longer go on, or null while it may. */
  heldBack(pairing: AgentPairing, mindId: string): "access" | "local-mode" | "taken-back" | null;
  /** Calls `listener` at each change that can end what `heldBack` allows; returns its end. */
  onReachChange(listener: () => void): () => void;
  turned(event: NoteTurnEvent): void;
  /** Live streamed Note draft updates pushed to windows (#4046). */
  drafted?(event: NoteDraftEvent): void;
  /** The mode the input shows for a conversation may have changed: every window reads it again. */
  moded(conversationId: string | null, mindId: string): void;
  /** The chosen model for a conversation or blank Note may have changed: windows read it again. */
  modeled?(conversationId: string | null, mindId: string | null): void;
  /** The list or titles of own-AI conversations changed: every window refreshes History. */
  changed?(conversationId?: string): void;
  titleOf(mindId: string): string;
  /** Whether the Note holds no body content and no waiting changes, for a direct first write (#4033). */
  noteEmpty?(mindId: string): boolean;
  /** Builds a per-call lookup of live Note titles so History and turns never scan all Notes per row. */
  noteStatus(): (mindId: string, fallback: string) => { title: string; deleted: boolean };
  /** Reads a Note's stored/live Blocks synchronously to hydrate waiting and accepted proposal counts. */
  mindBlocks?<T>(mindId: string, look: (blocks: Y.XmlFragment) => T): T;
  /** Display name of a connection, for History rows and permanent-delete prompts. */
  agentName(pairingId: string): string;
  /** Client program of a connection, for program-specific delete confirmation wording (#4049). */
  agentClient?(pairingId: string): AgentClientId | null;
  /** The Note's meeting while live, or once stopped when `includeStopped` is set; else null. */
  liveMeeting?(mindId: string, includeStopped?: boolean): OwnAiLiveMeeting | null;
  /** Optional Meeting template plan for a Write notes request (#4270). */
  meetingTemplate?(
    mindId: string,
    purpose: NoteRequestPurpose,
  ): Promise<NonNullable<OwnAiLiveMeeting["template"]> | null>;
  /** The interface's language, by its English name, for the lines the User reads. */
  language?(): string;
  /** Whether Settings › AI checks what the AI writes as it lands. */
  checksWritten?(): boolean;
  checkThisNote?(mindId: string): OwnAiNoteCheck;
  checkInProgress?(mindId: string): OwnAiNoteCheck | undefined;
  /** Acquires the Note's active shared check so the Check control and conversations never overlap (#4057). */
  acquireShare?(mindId: string, numbering?: CheckNumbering): NoteCheckShareLease;
  /** Read-only peek of any active CheckShare on `mindId`, without acquiring a lease (#4213). */
  peekShare?(mindId: string): CheckShare | undefined;
  /** Of the sentences a Note's check is to judge and the Note still holds, how many carry a result (#4057). */
  checkProgress?(
    mindId: string,
    share: CheckShare,
  ): { done: number; total: number; pending?: number };
  /** Marks sentences left unrepaired from unretainable evidence as not checked when a turn ends (#4057). */
  finalizeUnkept?(mindId: string, share: CheckShare | undefined, runPrefix: string): number;
  newId(): string;
  now(): string;
  /** Whether usage data is being collected right now, checked at start and finish (#4048). */
  usageEnabled?(): boolean;
  /** Called when a Note conversation turn ends, for `ai_request_ended` usage data (#4048). */
  onTurnEnded?(fields: UsageEventFields<"ai_request_ended">): void;
  /** Called when a check run inside a Note conversation finishes, for `check_run` usage data (#4048). */
  onCheckRun?(fields: UsageEventFields<"check_run">): void;
  /** Called when a `meeting-notes` turn ends with landed or held changes in its Note (#4270). */
  onMeetingNotesTurnEnd?(info: noteAskPurpose.MeetingNotesTurnEndInfo): void;
  /** Local index of AI-made Notes, Canvases, Word files and handed files. */
  outputs?: Pick<
    AiOutputs,
    "recordNoteOutput" | "recordTargetOutput" | "setTurnModel" | "deleteByConversation" | "notify"
  >;
  /** Captures a read-only Yjs snapshot of a Note at the end of a turn that changed it. */
  noteSnapshot?(mindId: string): Uint8Array | null;
  lifetime: AbortSignal;
  log: Logger;
  /** How long a run may send nothing before the line says so; QUIET_MS by default. */
  quietMs?: number;
  /** How often windows hear working updates at most; TELL_EVERY_MS by default. */
  tellMs?: number;
}

interface ConversationRow {
  id: string;
  mind_id: string;
  pairing_id: string;
  session_id: string;
  title: string | null;
  renewed: number;
  /** Legacy flag from #3765 for conversations started anew before #3731. */
  anew: number;
}

interface TurnRow {
  id: string;
  conversation_id: string;
  mind_id: string;
  mind_title: string;
  request: string;
  selection: string;
  reply: string;
  reply_citations: string;
  check_doc: Uint8Array | null;
  outcome: NoteTurn["outcome"];
  problem: string | null;
  problem_detail: string | null;
  result_meta: string | null;
  seen_at: string | null;
  mode: string | null;
  purpose: string | null;
  model: string | null;
  changed_count: number;
  note_changes: string;
  ended_at_ask: number;
  steps: string;
  worked_ms: number | null;
  reading: string | null;
  created_at: string;
  updated_at: string;
}

function parseNoteChanges(raw: string, log?: Logger): NoteTurnChange[] {
  if (!raw || raw === "[]") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((each): NoteTurnChange[] => {
      if (!isRecord(each) || typeof each.mindId !== "string" || each.mindId === "") return [];
      const requests = Array.isArray(each.requests)
        ? each.requests.filter((id): id is string => typeof id === "string" && id !== "")
        : [];
      const waitingRequests = Array.isArray(each.waitingRequests)
        ? each.waitingRequests.filter((id): id is string => typeof id === "string" && id !== "")
        : undefined;
      const accepted =
        typeof each.accepted === "number" && each.accepted > 0 ? each.accepted : undefined;
      const blockIds = Array.isArray(each.blockIds)
        ? each.blockIds.filter((id): id is string => typeof id === "string" && id !== "")
        : [];
      return [
        {
          mindId: each.mindId,
          title: typeof each.title === "string" ? each.title : "",
          ...(each.created === true && { created: true as const }),
          ...(each.filled === true && { filled: true as const }),
          changed: typeof each.changed === "number" && each.changed > 0 ? each.changed : 0,
          added: typeof each.added === "number" && each.added > 0 ? each.added : 0,
          removed: typeof each.removed === "number" && each.removed > 0 ? each.removed : 0,
          tablesAdded:
            typeof each.tablesAdded === "number" && each.tablesAdded > 0 ? each.tablesAdded : 0,
          tablesRemoved:
            typeof each.tablesRemoved === "number" && each.tablesRemoved > 0
              ? each.tablesRemoved
              : 0,
          waiting: typeof each.waiting === "number" && each.waiting > 0 ? each.waiting : 0,
          requests,
          ...(waitingRequests !== undefined && { waitingRequests }),
          ...(accepted !== undefined && { accepted }),
          blockIds,
        },
      ];
    });
  } catch (error) {
    log?.warn("agents.ownAiConversation.noteChangesMalformed", {
      error: error instanceof Error ? error.name : "unknown",
    });
    return [];
  }
}

interface StoredProblemDetail {
  agent?: string;
  client?: AgentClientId;
  limit?: NoteTurnLimit;
  versions?: { found: string; lowest: string };
}

interface StoredResultMeta {
  made?: { mindId: string; title: string }[];
  waiting?: { mindId: string; title: string; count: number }[];
  newest?: string;
}

function parseProblemDetail(raw: string | null, log?: Logger): StoredProblemDetail {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const detail: StoredProblemDetail = {};
    if (typeof parsed.agent === "string" && parsed.agent !== "") detail.agent = parsed.agent;
    if (typeof parsed.client === "string" && parsed.client !== "") {
      detail.client = parsed.client as AgentClientId;
    }
    if (isRecord(parsed.limit)) {
      const limit: NoteTurnLimit = {};
      if (parsed.limit.kind === "plan" || parsed.limit.kind === "key")
        limit.kind = parsed.limit.kind;
      if (typeof parsed.limit.resetsAt === "string" && parsed.limit.resetsAt !== "") {
        limit.resetsAt = parsed.limit.resetsAt;
      }
      if (limit.kind !== undefined || limit.resetsAt !== undefined) detail.limit = limit;
    }
    if (
      isRecord(parsed.versions) &&
      typeof parsed.versions.found === "string" &&
      typeof parsed.versions.lowest === "string"
    ) {
      detail.versions = { found: parsed.versions.found, lowest: parsed.versions.lowest };
    }
    return detail;
  } catch (error) {
    log?.warn("agents.ownAiConversation.problemDetailMalformed", {
      error: error instanceof Error ? error.name : "unknown",
    });
    return {};
  }
}

function parseResultMeta(raw: string | null, log?: Logger): StoredResultMeta {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const meta: StoredResultMeta = {};
    if (Array.isArray(parsed.made)) {
      meta.made = parsed.made.filter(
        (each): each is { mindId: string; title: string } =>
          isRecord(each) && typeof each.mindId === "string" && typeof each.title === "string",
      );
    }
    if (Array.isArray(parsed.waiting)) {
      meta.waiting = parsed.waiting.filter(
        (each): each is { mindId: string; title: string; count: number } =>
          isRecord(each) &&
          typeof each.mindId === "string" &&
          typeof each.title === "string" &&
          typeof each.count === "number",
      );
    }
    if (typeof parsed.newest === "string" && parsed.newest !== "") meta.newest = parsed.newest;
    return meta;
  } catch (error) {
    log?.warn("agents.ownAiConversation.resultMetaMalformed", {
      error: error instanceof Error ? error.name : "unknown",
    });
    return {};
  }
}

function serializeProblemDetail(detail: StoredProblemDetail | null): string | null {
  if (!detail) return null;
  if (!detail.agent && !detail.client && !detail.limit && !detail.versions) return null;
  return JSON.stringify(detail);
}

function serializeResultMeta(meta: StoredResultMeta | null): string | null {
  if (!meta) return null;
  if (!meta.made?.length && !meta.waiting?.length && !meta.newest) return null;
  return JSON.stringify(meta);
}

function parseReplyCitations(raw: string, log?: Logger): NoteCitation[] {
  if (!raw || raw === "[]") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (each): each is NoteCitation =>
        isRecord(each) &&
        typeof each.token === "string" &&
        typeof each.documentName === "string" &&
        typeof each.quote === "string" &&
        isRecord(each.citation),
    );
  } catch (error) {
    log?.warn("agents.ownAiConversation.replyCitationsMalformed", {
      error: error instanceof Error ? error.name : "unknown",
    });
    return [];
  }
}

const tokensOfReply = (reply: string): string[] => extractCitationTokens(reply);

/**
 * Calls `visit` with each Citation quoted by a non-deleted Note-conversation reply (#3889):
 * both reply-local `reply_citations` entries and minted `agent_citations` tokens referenced in
 * `reply`. Used at startup to retain quoted Document versions and cited pages, and when unlinking
 * Linked folders or purging deleted Documents.
 */
export function eachOwnAiReplyCitation(
  db: Database,
  visit: (citation: CitationFields) => void,
  log?: Logger,
): void {
  const rows = db.all<{ reply: string; reply_citations: string; pairing_id: string }>(
    `SELECT t.reply, t.reply_citations, c.pairing_id
     FROM own_ai_turns t
     JOIN own_ai_conversations c ON c.id = t.conversation_id AND c.deleted_at IS NULL
     WHERE t.deleted_at IS NULL
       AND (t.reply LIKE '%[cite:%' OR t.reply_citations != '[]')`,
  );
  const tokensByPairing = new Map<string, Set<string>>();
  for (const row of rows) {
    const localTokens = new Set<string>();
    for (const stored of parseReplyCitations(row.reply_citations, log)) {
      localTokens.add(stored.token);
      if (stored.citation.documentId) {
        visit({
          documentId: stored.citation.documentId,
          contentHash: stored.citation.contentHash,
          pageFrom: stored.citation.pageFrom,
          pageTo: stored.citation.pageTo,
          location: stored.citation.location,
        });
      }
    }
    for (const token of tokensOfReply(row.reply)) {
      if (localTokens.has(token)) continue;
      let set = tokensByPairing.get(row.pairing_id);
      if (!set) {
        set = new Set();
        tokensByPairing.set(row.pairing_id, set);
      }
      set.add(token);
    }
  }
  for (const [pairingId, tokenSet] of tokensByPairing) {
    const tokens = [...tokenSet];
    for (let at = 0; at < tokens.length; at += 500) {
      const batch = tokens.slice(at, at + 500);
      const cited = db.all<{
        document_id: string;
        content_hash: string;
        page_from: number | null;
        page_to: number | null;
        location: string | null;
      }>(
        `SELECT document_id, content_hash, page_from, page_to, location
         FROM agent_citations
         WHERE pairing_id = ? AND deleted_at IS NULL
           AND token IN (${batch.map(() => "?").join(", ")})`,
        [pairingId, ...batch],
      );
      for (const row of cited) {
        let location: unknown = null;
        if (row.location !== null) {
          try {
            location = JSON.parse(row.location);
          } catch {
            location = null;
          }
        }
        visit({
          documentId: row.document_id,
          contentHash: row.content_hash,
          pageFrom: row.page_from,
          pageTo: row.page_to,
          location,
        });
      }
    }
  }
}

/** Adds the versions quoted by Note-conversation replies to `cited` (#3889). */
export function addOwnAiReplyCitedVersions(db: Database, cited: CitedVersions, log?: Logger): void {
  eachOwnAiReplyCitation(db, (citation) => addCitedVersion(citation, cited), log);
}

/** Adds the Units quoted by Note-conversation replies in `documentIds` to `cited` (#3889). */
export function addOwnAiReplyCitedUnits(
  db: Database,
  documentIds: ReadonlySet<string>,
  cited: CitedUnits[],
  log?: Logger,
): void {
  eachOwnAiReplyCitation(db, (citation) => addCitedUnit(citation, documentIds, cited), log);
}

const toCheckDoc = (raw: Uint8Array | null | undefined): Uint8Array | null =>
  raw && raw.byteLength > 0 ? new Uint8Array(raw) : null;

/** The command-line AI a pairing runs in the background, a Note's conversation with it. */
const clientOf = (pairing: AgentPairing): OwnAiClient | null =>
  isNoteConversationClient(pairing.client) ? pairing.client : null;

const canRun = (pairing: AgentPairing) => clientOf(pairing) !== null;

function words(value: unknown, max: number): string {
  if (typeof value !== "string") throw new InvalidInputError({ key: "error.agent.askRequest" });
  const trimmed = value.trim();
  if (trimmed.length > max) {
    throw new InvalidInputError({ key: "error.noteAsk.tooLong", values: { max } });
  }
  return trimmed;
}

function selectionOf(value: unknown): SelectedInBlock[] | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SELECTED_BLOCKS) {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  return value.map((each) => {
    if (
      !isRecord(each) ||
      typeof each.blockId !== "string" ||
      typeof each.before !== "string" ||
      typeof each.after !== "string"
    ) {
      throw new InvalidInputError({ key: "error.agent.askRequest" });
    }
    return { blockId: each.blockId, before: each.before, after: each.after };
  });
}

export type { OwnAiLiveMeeting } from "./noteRequestPrompt";

export function createOwnAiConversations(options: OwnAiConversationsOptions) {
  /** The models each agent offers, as its last run here answered; held in memory only. */
  const listed = new Map<OwnAiClient, readonly OwnAiModel[]>();
  /** Models genuinely offered earlier in this session, so a stale selection falls back to default. */
  const previouslyOffered = new Map<OwnAiClient, Set<string>>();
  /** Programs whose installed/status preflight and model listing already succeeded once. */
  const preflightReady = new Set<OwnAiClient>();
  /** Programs that were warmed at least once in this session, even if removed before the next ask. */
  const everWarm = new Set<OwnAiClient>();
  /** Programs seen installed in this session (e.g. when a Note opened), so removal reports missing. */
  const everInstalled = options.everInstalled ?? new Set<OwnAiClient>();
  const modelsChecked = new Set<OwnAiClient>();
  // The model each conversation's last run named: the User's own setting may name another than the
  // list's first, which is the agent's general default.
  const ranOn = new Map<string, string>();
  /** Chosen model per existing conversation, bound to the pairing it was chosen for. */
  const chosenModels = new Map<string, { pairingId: string; client: OwnAiClient; model: string }>();
  /** Chosen model per blank Note, keyed by mindId -> pairingId. */
  const pendingModels = new Map<string, Map<string, { client: OwnAiClient; model: string }>>();
  const storedModelFor = (
    mindId: string,
    conversationId: string | null,
    pairingId: string,
  ): string | null => {
    if (conversationId !== null) {
      const chosen = chosenModels.get(conversationId);
      return chosen && chosen.pairingId === pairingId ? chosen.model : null;
    }
    return pendingModels.get(mindId)?.get(pairingId)?.model ?? null;
  };
  const dropStoredModelsForClient = (client?: OwnAiClient, keep?: ReadonlySet<string>) => {
    let changed = false;
    for (const [conversationId, entry] of [...chosenModels.entries()]) {
      if (client !== undefined && entry.client !== client) continue;
      if (keep?.has(entry.model)) continue;
      chosenModels.delete(conversationId);
      changed = true;
    }
    for (const [mindId, byPairing] of [...pendingModels.entries()]) {
      for (const [pairingId, entry] of [...byPairing.entries()]) {
        if (client !== undefined && entry.client !== client) continue;
        if (keep?.has(entry.model)) continue;
        byPairing.delete(pairingId);
        changed = true;
      }
      if (byPairing.size === 0) pendingModels.delete(mindId);
    }
    if (changed) options.modeled?.(null, null);
  };
  const WARM_LEASE_IDLE_MS = options.warmLeaseIdleMs ?? 65_000;
  type ConversationLease = ReturnType<NonNullable<OwnAiConversationsOptions["conversationLease"]>>;
  interface WarmLeaseEntry extends ScopedWarmLease {
    client: OwnAiClient;
    lease: ConversationLease;
  }
  const warmLeases = new Map<string, WarmLeaseEntry>();
  const retiringWarms = new Map<string, Promise<void>>();
  const closeLeaseEntry = async (entry: WarmLeaseEntry) => {
    clearLeaseTimer(entry);
    if (warmLeases.get(entry.key) === entry) warmLeases.delete(entry.key);
    await entry.lease.close().catch((error: unknown) => {
      options.log.warn("agents.ownAiConversation.leaseCloseFailed", {
        error: error instanceof Error ? error.name : "unknown",
      });
    });
  };
  const scheduleLeaseIdle = (entry: WarmLeaseEntry) =>
    scheduleWarmLeaseIdle(warmLeases, entry, WARM_LEASE_IDLE_MS, closeLeaseEntry);
  const closeWarmLeases = async (filter?: {
    pairingId?: string;
    client?: OwnAiClient;
    conversationId?: string;
    idleOnly?: boolean;
  }) => {
    const matching = [...warmLeases.values()].filter((entry) => {
      if (filter?.pairingId !== undefined && entry.pairingId !== filter.pairingId) return false;
      if (filter?.client !== undefined && entry.client !== filter.client) return false;
      if (filter?.conversationId !== undefined && entry.conversationId !== filter.conversationId) {
        return false;
      }
      return true;
    });
    const toClose: WarmLeaseEntry[] = [];
    let anyInUse = false;
    for (const entry of matching) {
      if (filter?.idleOnly && entry.inUse) {
        anyInUse = true;
        if (warmLeases.get(entry.key) === entry) warmLeases.delete(entry.key);
      } else {
        toClose.push(entry);
      }
    }
    const closeRunner = (client?: OwnAiClient, conversationId?: string) =>
      options.runner?.closeWarm?.(client, conversationId)?.catch((error: unknown) => {
        options.log.warn("agents.ownAiConversation.closeWarmFailed", {
          error: error instanceof Error ? error.name : "unknown",
        });
      }) ?? Promise.resolve();
    const runnerTasks: Promise<void>[] = [];
    if (filter?.pairingId !== undefined) {
      const closedKeys = new Set<string>();
      for (const entry of toClose) {
        const key = `${entry.client}\u0000${entry.conversationId}`;
        if (closedKeys.has(key)) continue;
        closedKeys.add(key);
        runnerTasks.push(closeRunner(entry.client, entry.conversationId));
      }
      if (filter.conversationId !== undefined) {
        const raw = filter.client ?? options.agentClient?.(filter.pairingId);
        const pairingClient = raw && isNoteConversationClient(raw) ? raw : undefined;
        if (pairingClient !== undefined) {
          const key = `${pairingClient}\u0000${filter.conversationId}`;
          if (!closedKeys.has(key)) {
            runnerTasks.push(closeRunner(pairingClient, filter.conversationId));
          }
        }
      }
    } else if (filter?.idleOnly) {
      const closedKeys = new Set<string>();
      for (const entry of toClose) {
        const key = `${entry.client}\u0000${entry.conversationId}`;
        if (closedKeys.has(key)) continue;
        closedKeys.add(key);
        runnerTasks.push(closeRunner(entry.client, entry.conversationId));
      }
    } else if (!anyInUse) {
      runnerTasks.push(closeRunner(filter?.client, filter?.conversationId));
    }
    await Promise.all([...toClose.map((entry) => closeLeaseEntry(entry)), ...runnerTasks]);
  };
  const isWarmSessionClient = (client: OwnAiClient) =>
    client === "claude-code" ||
    client === "codex" ||
    client === "opencode" ||
    client === "antigravity";
  const isPrewarmableAcpClient = (client: OwnAiClient) => client === "opencode";
  const getOrCreatePrewarmLease = (
    pairingId: string,
    client: OwnAiClient,
    conversationId: string,
    mindId: string,
  ): {
    entry: WarmLeaseEntry;
    warm: { server: AgentLaunch; leaseKey: string; instructions: string };
  } | null => {
    if (
      !options.conversationLease ||
      !options.runner?.closeWarm ||
      !isPrewarmableAcpClient(client) ||
      options.lifetime.aborted
    ) {
      return null;
    }
    const instructions = convFiles.conversationInstructions(
      options.language?.() ?? null,
      options.conversationFiles,
    );
    const key = warmLeaseKey(pairingId, client, conversationId, mindId);
    const existing = warmLeases.get(key);
    if (existing) {
      if (existing.inUse) return null;
      scheduleLeaseIdle(existing);
      return {
        entry: existing,
        warm: {
          server: existing.lease.launch,
          leaseKey: existing.lease.id,
          instructions,
        },
      };
    }
    const lease = options.conversationLease(pairingId, { conversationId, mindId });
    const entry: WarmLeaseEntry = {
      key,
      pairingId,
      client,
      conversationId,
      mindId,
      lease,
      inUse: false,
      idleTimer: null,
    };
    warmLeases.set(key, entry);
    scheduleLeaseIdle(entry);
    return {
      entry,
      warm: { server: lease.launch, leaseKey: lease.id, instructions },
    };
  };
  const acquireWarmLease = (
    pairingId: string,
    client: OwnAiClient,
    conversationId: string,
    mindId: string,
  ): { entry: WarmLeaseEntry | null; retiring: Promise<void> | null } => {
    if (
      !options.conversationLease ||
      !options.runner?.closeWarm ||
      !isWarmSessionClient(client) ||
      options.lifetime.aborted
    ) {
      return { entry: null, retiring: null };
    }
    const retired = retireStaleWarmLeases(
      [...warmLeases.values()],
      retiringWarms,
      { pairingId, client, conversationId, mindId },
      closeLeaseEntry,
      () => options.runner?.closeWarm?.(client, conversationId) ?? Promise.resolve(),
    );
    if (retired.busy) return { entry: null, retiring: null };
    const { retiring } = retired;
    const key = warmLeaseKey(pairingId, client, conversationId, mindId);
    const existing = warmLeases.get(key);
    if (existing) {
      if (existing.inUse) return { entry: null, retiring };
      clearLeaseTimer(existing);
      existing.inUse = true;
      return { entry: existing, retiring };
    }
    const lease = options.conversationLease(pairingId, { conversationId, mindId });
    const entry: WarmLeaseEntry = {
      key,
      pairingId,
      client,
      conversationId,
      mindId,
      lease,
      inUse: true,
      idleTimer: null,
    };
    warmLeases.set(key, entry);
    return { entry, retiring };
  };
  options.lifetime.addEventListener(
    "abort",
    () => {
      void closeWarmLeases();
    },
    { once: true },
  );
  const dropClientState = (client?: OwnAiClient, opts?: { replaced?: boolean }) => {
    if (client !== undefined) {
      preflightReady.delete(client);
      modelsChecked.delete(client);
      listed.delete(client);
      for (const conversationId of [...ranOn.keys()]) {
        const row = conversationById(conversationId);
        if (row && options.agentClient?.(row.pairing_id) === client) {
          ranOn.delete(conversationId);
        }
      }
    } else {
      preflightReady.clear();
      modelsChecked.clear();
      listed.clear();
      ranOn.clear();
    }
    if (opts?.replaced) dropStoredModelsForClient(client);
    void closeWarmLeases({ ...(client !== undefined && { client }), idleOnly: true });
  };
  const invalidatePreflight = (client?: OwnAiClient) => {
    dropClientState(client);
    options.runner?.invalidatePreflight?.(client);
  };
  const offers = (client: OwnAiClient | null, model: string) =>
    (client === null ? [...listed.values()].flat() : (listed.get(client) ?? [])).some(
      (each) => each.value === model,
    );
  const wasOffered = (client: OwnAiClient, model: string) =>
    previouslyOffered.get(client)?.has(model) === true;
  const resolveExplicitModel = (
    client: OwnAiClient,
    requested: string | undefined,
  ): string | undefined => {
    if (requested === undefined) return undefined;
    if (offers(client, requested)) return requested;
    if (wasOffered(client, requested)) return undefined;
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  };
  const resolveStoredModel = (
    mindId: string,
    conversationId: string | null,
    pairingId: string,
    client: OwnAiClient,
  ): string | undefined => {
    const stored = storedModelFor(mindId, conversationId, pairingId);
    if (stored === null) return undefined;
    const currentList = listed.get(client);
    if (
      currentList &&
      currentList.length > 0 &&
      !currentList.some((each) => each.value === stored)
    ) {
      if (conversationId !== null) chosenModels.delete(conversationId);
      else pendingModels.get(mindId)?.delete(pairingId);
      options.modeled?.(conversationId, mindId);
      return undefined;
    }
    return stored;
  };
  /**
   * The permission mode the User chose by the input, by conversation: it holds for that
   * conversation only and is written nowhere, the agent's settings least (#3765, #3731).
   */
  const chosenModes = new Map<string, string>();
  /**
   * The mode a run started with none chosen named, by conversation: the User's own setting, as far
   * as IncarnaMind has seen since it started. Unknown, the input names no mode.
   */
  const ownModes = new Map<string, string>();
  /** The User's own setting as last seen for each pairing, for a blank new conversation. */
  const lastOwnMode = new Map<string, string>();
  /** A mode chosen on a blank new conversation before its first turn, by pairing. */
  const pendingModes = new Map<string, string>();
  /** The choice before the one a running request was last told, given back if it refuses that one. */
  const modeBefore = new Map<string, string | undefined>();
  /** Tells the conversation's running request of a mode chosen while it runs, by conversation. */
  const modeHears = new Map<string, (mode: string, restore?: boolean) => void>();
  /** Why the AI refused the mode chosen for a conversation, by its own code, until another is chosen. */
  const refusedModes = new Map<string, string>();
  /** Ends the wait for the running request's answer to a mode chosen now, by conversation. */
  const modeAnswers = new Map<string, () => void>();
  /** Conversations dropped back to 48,000-byte parts after seeing the program truncate one of our Tool results (#4043). */
  const fallbackPartBound = new Set<string>();
  const { db } = options;
  /** Active runs, keyed by conversationId: at most one run per conversation at a time. */
  const running = new Map<string, Running>();
  /** Turns saved in storage whose preflight checks (install, consent, sign-in) are still pending. */
  const preflighting = new Map<string, Preflighting>();
  /** Multi-candidate default-pairing discovery in flight per Note, keeping follow-ups in FIFO order. */
  const discoveringByMind = new Map<string, Promise<void>>();
  const preflightEvent = (p: Preflighting, rest: Partial<NoteTurnEvent> = {}): NoteTurnEvent => ({
    conversationId: p.conversationId,
    mindId: p.mindId,
    turnId: p.turnId,
    pairingId: p.pairing.id,
    state: "working",
    doing: null,
    problem: null,
    reply: "",
    citations: [],
    checkDoc: null,
    startedAt: p.startedAt,
    applied: [],
    waiting: [],
    made: [],
    fresh: false,
    renewed: false,
    quiet: false,
    model: null,
    steps: [],
    documentsFound: 0,
    questions: [],
    mode: null,
    modeNew: false,
    queued: [],
    held: heldIds(p.conversationId),
    askedIn: askers.get(p.turnId) ?? null,
    ...rest,
  });
  /** Per-conversation live session state shared across reads and checks (#4050). */
  const sessions = createConversationSessions();
  const notePromptDisclosures = (
    conversationId: string,
    meeting: OwnAiLiveMeeting | null,
    folder: AgentNoteFolderParts | null = null,
  ) => {
    if (meeting) {
      if (
        typeof meeting.documentId === "string" &&
        meeting.documentId !== "" &&
        !isLibraryDocumentId(meeting.documentId)
      ) {
        sessions.noteRead(conversationId, [meeting.documentId]);
      } else if (
        !meeting.stopped &&
        (meeting.transcript !== null || meeting.unconfirmed.some((each) => each.text.trim() !== ""))
      ) {
        sessions.markUnknown(conversationId);
      }
    }
    if (folder?.unreadDocumentIds && folder.unreadDocumentIds.length > 0) {
      sessions.noteRead(
        conversationId,
        folder.unreadDocumentIds.filter((id) => id !== "" && !isLibraryDocumentId(id)),
      );
    }
  };
  /** Per-conversation, per-Note sentence numbering kept across turns for as long as the conversation lives (#4057). */
  const checkNumberings = new Map<string, Map<string, CheckNumbering>>();
  const checkNumberingFor = (conversationId: string, targetMindId: string): CheckNumbering => {
    let byMind = checkNumberings.get(conversationId);
    if (!byMind) {
      byMind = new Map();
      checkNumberings.set(conversationId, byMind);
    }
    let numbering = byMind.get(targetMindId);
    if (!numbering) {
      numbering = newCheckNumbering();
      byMind.set(targetMindId, numbering);
    }
    return numbering;
  };
  let checkRunSeq = 0;
  const hostedCandidates = (askable: readonly AgentPairing[]): AgentPairing[] => {
    const eligible = askable.filter((each) => canRun(each));
    const enabledList = options.isHostedEnabled
      ? eligible.filter((each) => options.isHostedEnabled?.(each) === true)
      : [];
    const enabledIds = new Set(enabledList.map((each) => each.id));
    const rest = eligible.filter(
      (each) =>
        !enabledIds.has(each.id) &&
        options.isHostedTakenBack?.(each) !== true &&
        options.isTickedOnly?.(each) !== true,
    );
    return [...enabledList, ...rest];
  };
  const isCandidateInstalled = async (
    client: OwnAiClient,
    alwaysCheckInstalled = false,
  ): Promise<{ installed: boolean; fresh: boolean }> => {
    const runner = options.runner;
    if (!runner) return { installed: false, fresh: false };
    if (preflightReady.has(client) && !alwaysCheckInstalled) {
      if (runner.preflightFresh) {
        const fresh = await runner.preflightFresh(client);
        if (fresh) return { installed: true, fresh: true };
        const stillInstalled = await runner.installed(client);
        if (stillInstalled) everInstalled.add(client);
        dropClientState(client, { replaced: stillInstalled });
        return { installed: stillInstalled, fresh: false };
      }
      everInstalled.add(client);
      return { installed: true, fresh: true };
    }
    const present = await runner.installed(client);
    if (present) everInstalled.add(client);
    if (!present && preflightReady.has(client)) {
      dropClientState(client, { replaced: false });
    }
    return { installed: present, fresh: false };
  };
  const availableHostedCandidates = async (
    askable: readonly AgentPairing[],
    alwaysCheckInstalled = true,
  ): Promise<AgentPairing[]> => {
    const candidates = hostedCandidates(askable);
    if (!options.runner || candidates.length === 0) return [];
    const clients = new Set<OwnAiClient>();
    for (const pairing of candidates) {
      const client = clientOf(pairing);
      if (client) clients.add(client);
    }
    const entries = await Promise.all(
      [...clients].map(async (client) => {
        const { installed } = await isCandidateInstalled(client, alwaysCheckInstalled);
        return [client, installed] as const;
      }),
    );
    const installed = new Map<OwnAiClient, boolean>(entries);
    return candidates.filter((pairing) => {
      const client = clientOf(pairing);
      return client !== null && installed.get(client) === true;
    });
  };
  const pickDefaultPairing = async (
    askable: readonly AgentPairing[],
  ): Promise<{
    pairing: AgentPairing;
    verifiedInstalled: boolean;
    verifiedFresh: boolean;
  } | null> => {
    const candidates = hostedCandidates(askable);
    if (!options.runner || candidates.length === 0) return null;
    const checked = new Map<OwnAiClient, { installed: boolean; fresh: boolean }>();
    for (const pairing of candidates) {
      const client = clientOf(pairing);
      if (!client) continue;
      let result = checked.get(client);
      if (!result) {
        result = await isCandidateInstalled(client, false);
        checked.set(client, result);
      }
      if (result.installed) {
        return { pairing, verifiedInstalled: true, verifiedFresh: result.fresh };
      }
    }
    return null;
  };
  const defaultPairing = async (
    askable: readonly AgentPairing[],
  ): Promise<AgentPairing | undefined> => (await pickDefaultPairing(askable))?.pairing;
  /** By conversation, oldest first: the messages sent while one of its requests ran (#3765). */
  const held = new Map<string, Held[]>();
  /** By turn, until it ends: the window that asked, while it is open (#3901). */
  const askers = new Map<string, string>();
  /** Requests whose window that asked has closed: none is left to apply their changes (#3901). */
  const windowless = new Set<string>();
  /**
   * The requests still being checked, by the window each came from: one whose window goes
   * meanwhile is asked by none (#3901).
   */
  const askingFrom = new Set<{ clientId: string; gone: boolean }>();
  const heldIds = (conversationId: string) =>
    (held.get(conversationId) ?? []).map((each) => each.turnId);
  const unhold = (conversationId: string, turnId: string): Held | null => {
    const list = held.get(conversationId) ?? [];
    const at = list.findIndex((each) => each.turnId === turnId);
    if (at === -1) return null;
    const [gone] = list.splice(at, 1);
    if (list.length === 0) held.delete(conversationId);
    return gone ?? null;
  };
  /**
   * No run can take the conversation's held messages now, or those `only` picks: each is kept as
   * never sent, and the conversation told changed, so a Note's Check waiting there ends (#4343).
   * Whether there was one, which the windows must then hear of. If that can't be written, they stay
   * held, and none goes by itself: Send now, Edit and Discard still reach each.
   */
  const heldUnsent = (conversationId: string, only: (each: Held) => boolean = () => true) => {
    const list = (held.get(conversationId) ?? []).filter(only);
    const ids = list.map((each) => each.turnId);
    if (ids.length === 0) return false;
    // Quitting, the database may be closed; the next start keeps them as never sent.
    if (options.lifetime.aborted) {
      held.delete(conversationId);
      return true;
    }
    try {
      db.run(
        `UPDATE own_ai_turns SET outcome = 'unsent', updated_at = ?
         WHERE outcome = 'waiting' AND id IN (${ids.map(() => "?").join(", ")})`,
        [options.now(), ...ids],
      );
    } catch (error) {
      options.log.warn("agents.ownAiConversation.unsentNotKept", {
        turnIds: ids.join(","),
        error: error instanceof Error ? error.name : "unknown",
      });
      for (const each of list) each.stays = true;
      return false;
    }
    for (const id of ids) {
      unhold(conversationId, id);
      askers.delete(id);
      windowless.delete(id);
    }
    options.changed?.(conversationId);
    return true;
  };
  /** By conversation, the end of its last request every window was told, while none runs. */
  const lastEnded = new Map<string, NoteTurnEvent>();
  /**
   * Every window hears at once of the conversation's held messages as they are now: through its
   * running request, or the end of its last one when none runs.
   */
  const toldHeld = (conversationId: string) => {
    const run = running.get(conversationId);
    if (run) {
      run.live.told();
      return;
    }
    const preflight = preflighting.get(conversationId);
    if (preflight && !preflight.stop.signal.aborted) {
      if (!options.lifetime.aborted) {
        try {
          options.turned(preflightEvent(preflight));
        } catch (error) {
          options.log.warn("agents.ownAiConversation.eventFailed", {
            error: error instanceof Error ? error.name : "unknown",
          });
        }
      }
      return;
    }
    const last = lastEnded.get(conversationId);
    if (last) tellEndAgain({ ...last, queued: [], held: heldIds(conversationId) });
  };
  /** Every window hears again of the conversation's last end, as it is now. */
  const tellEndAgain = (again: NoteTurnEvent) => {
    if (options.lifetime.aborted) return;
    lastEnded.set(again.conversationId, again);
    try {
      options.turned(again);
    } catch (error) {
      options.log.warn("agents.ownAiConversation.eventFailed", {
        error: error instanceof Error ? error.name : "unknown",
      });
    }
  };

  // A request left working when IncarnaMind last quit ended then, what it asked didn't run, and
  // one sent meanwhile that its AI hadn't taken never reached it.
  db.transaction(() => {
    db.run(
      "UPDATE own_ai_turns SET outcome = 'stopped', problem = COALESCE(problem, 'app-closed'), updated_at = ? WHERE outcome = 'working'",
      [options.now()],
    );
    db.run("UPDATE own_ai_turns SET outcome = 'unsent', updated_at = ? WHERE outcome = 'waiting'", [
      options.now(),
    ]);
    db.run(
      `UPDATE own_ai_questions SET answer = 'closed', updated_at = ?
       WHERE answer IS NULL AND deleted_at IS NULL`,
      [options.now()],
    );
  });

  const conversationById = (conversationId: string) =>
    db.get<ConversationRow>(
      `SELECT id, mind_id, pairing_id, session_id, title, renewed, anew FROM own_ai_conversations
       WHERE id = ? AND deleted_at IS NULL`,
      [conversationId],
    ) ?? null;

  const latestConversationId = (mindId: string, pairingId?: string): string | null =>
    activeNoteConversation.latestFor(db, mindId, pairingId);

  const touchNote = (conversationId: string, mindId: string, mindTitle: string, at: string) => {
    if (mindId === "") return;
    db.run(
      `INSERT INTO own_ai_conversation_notes
         (id, conversation_id, mind_id, mind_title, touched_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (conversation_id, mind_id) WHERE deleted_at IS NULL
       DO UPDATE SET
         mind_title = excluded.mind_title,
         touched_at = excluded.touched_at,
         updated_at = excluded.updated_at`,
      [options.newId(), conversationId, mindId, mindTitle, at, at, at],
    );
    db.run("UPDATE own_ai_conversations SET updated_at = ? WHERE id = ? AND deleted_at IS NULL", [
      at,
      conversationId,
    ]);
  };

  const insertTurn = (
    id: string,
    conversationId: string,
    mindId: string,
    mindTitle: string,
    request: string,
    selection: string,
    purposeJson: string | null,
    outcome: "waiting" | "working",
    at: string,
  ) =>
    db.transaction(() => {
      db.run(
        `INSERT INTO own_ai_turns
           (id, conversation_id, mind_id, mind_title, request, selection, purpose, outcome, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, conversationId, mindId, mindTitle, request, selection, purposeJson, outcome, at, at],
      );
      touchNote(conversationId, mindId, mindTitle, at);
    });

  /** Whether the conversation had a request before this one: its agent then holds it to resume. */
  const hasEarlierTurns = (conversationId: string, turnId: string) =>
    db.get<{ found: number }>(
      `SELECT 1 AS found FROM own_ai_turns
       WHERE conversation_id = ? AND id != ? AND deleted_at IS NULL LIMIT 1`,
      [conversationId, turnId],
    ) !== undefined;

  const drafts = createStreamedDrafts((event) => options.drafted?.(event));
  // Requests whose preflight checks still run, by conversationId (or mindId before a new one has an id).
  const checking = new Map<string, Set<AbortController>>();
  const stop = (key: string, reason?: typeof USER_STOP) => {
    drafts.clearConversation(key);
    const run = running.get(key);
    if (run) run.stop.abort(reason);
    const preflight = preflighting.get(key);
    if (preflight) preflight.stop.abort();
    for (const each of preflighting.values()) {
      if (each.mindId === key) each.stop.abort();
    }
    for (const each of checking.get(key) ?? []) each.abort();
  };

  const createConversation = (mindId: string, pairingId: string): ConversationRow => {
    const at = options.now();
    const row: ConversationRow = {
      id: typing.takeReserved(mindId) ?? options.newId(),
      mind_id: mindId,
      pairing_id: pairingId,
      session_id: options.newId(),
      title: null,
      renewed: 0,
      // Stays 1 until Claude Code actually begins the session, so a Stop before that lets the next
      // turn start fresh without triggering a lost-conversation retry (#3765, #3731).
      anew: 1,
    };
    db.run(
      `INSERT INTO own_ai_conversations (id, mind_id, pairing_id, session_id, anew, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?)`,
      [row.id, mindId, pairingId, row.session_id, at, at],
    );
    return row;
  };

  const earlierReadingOf = (
    conversationId: string,
    beforeTurnId: string,
    fromTurnId: string | null,
  ): EarlierReadingState => {
    const rows = db.all<{ id: string; read_versions: string; compacted: number }>(
      `SELECT id, read_versions, compacted
       FROM own_ai_turns
       WHERE conversation_id = ? AND deleted_at IS NULL
       ORDER BY created_at, rowid`,
      [conversationId],
    );
    let active = fromTurnId === null;
    const versionsByTurn: ReadVersion[][] = [];
    for (const row of rows) {
      if (row.id === beforeTurnId) break;
      if (!active) {
        if (row.id === fromTurnId) active = true;
        else continue;
      }
      if (row.compacted === 1) versionsByTurn.length = 0;
      const versions = parseReadVersions(row.read_versions);
      if (versions.length > 0) versionsByTurn.push(versions);
    }
    return earlierReadingFrom(versionsByTurn);
  };

  /**
   * Ends a turn: its record, and every window told. Not while IncarnaMind quits, when the database
   * may be closing: its next start settles the turn.
   */
  const endTurn = (
    turn: { conversationId: string; mindId: string; pairingId: string; turnId: string },
    outcome: Pick<NoteTurnEvent, "state" | "problem">,
    rest: Partial<Omit<NoteTurnEvent, "state" | "problem">> = {},
    usage?: {
      program: AiProgram;
      startedAt: string;
      wroteNote: boolean;
      madeNote: boolean;
      carriedCitations: boolean;
    },
    runRecord?: TurnRunRecord,
    waitingRequests?: ReadonlySet<string>,
    recordLastEnded = true,
    meetingWrite?: noteAskPurpose.MeetingWriteAccumulator,
    checkedThisNote = false,
  ): NoteTurnEvent | null => {
    if (options.lifetime.aborted) return null;
    const { reply, citations, storedCitations } = convFiles.resolveTurnReply(
      options,
      rest.reply,
      turn.pairingId,
      turn.mindId,
      tokensOfReply,
    );
    // Only immediate applied changes in this turn's Note count as "Changed N paragraphs": waiting
    // Proposals elsewhere or here are never called "Changed" (#3731).
    const appliedHere = (rest.applied ?? []).filter(
      (each) => each.mindId === turn.mindId && !(waitingRequests?.has(each.request) ?? false),
    );
    const changedCount = Math.max(
      0,
      appliedHere.reduce((sum, each) => sum + each.changed + each.added, 0),
    );
    const noteChanges = rest.noteChanges ?? [];
    const pairingClient = options.agentClient?.(turn.pairingId) ?? undefined;
    const problemDetail: StoredProblemDetail | null =
      outcome.problem !== null
        ? {
            agent: options.agentName(turn.pairingId),
            ...(pairingClient && { client: pairingClient }),
            ...(rest.limit && { limit: rest.limit }),
            ...(rest.versions && { versions: rest.versions }),
          }
        : null;
    const madeList = rest.made ?? [];
    const waitingList = rest.waiting ?? [];
    const resultMeta: StoredResultMeta | null =
      madeList.length > 0 || waitingList.length > 0 || rest.newest !== undefined
        ? {
            ...(madeList.length > 0 && { made: madeList }),
            ...(waitingList.length > 0 && { waiting: waitingList }),
            ...(rest.newest !== undefined && { newest: rest.newest }),
          }
        : null;
    const autoSeen =
      outcome.state === "stopped" &&
      changedCount === 0 &&
      madeList.length === 0 &&
      waitingList.length === 0
        ? options.now()
        : null;
    try {
      const turnModel = rest.model ?? null;
      const outcomeKind =
        outcome.state === "failed" ? "failed" : outcome.state === "stopped" ? "stopped" : "landed";
      persistFinishedTurn(db, {
        turnId: turn.turnId,
        outcome: outcomeKind,
        problem: outcome.problem,
        problemDetailJson: serializeProblemDetail(problemDetail),
        resultMetaJson: serializeResultMeta(resultMeta),
        seenAt: autoSeen,
        reply,
        replyCitations: storedCitations,
        mode: rest.mode ?? null,
        turnModel,
        changedCount,
        noteChanges,
        endedAtAsk: rest.endedAtAsk === true,
        ...(runRecord && { runRecord }),
        now: options.now(),
      });
      recordOwnAiTurnUses(
        options.recordAiUse,
        turn.mindId,
        options.agentName(turn.pairingId),
        turnModel,
        { outcome: outcomeKind, problem: outcome.problem },
        reply,
        rest,
        changedCount,
        noteChanges,
        (error) =>
          options.log.warn("agents.ownAiConversation.aiUseFailed", {
            error: error instanceof Error ? error.name : "unknown",
          }),
        checkedThisNote,
      );
      noteAskPurpose.notifyMeetingNotesTurnEnd(
        db,
        options.onMeetingNotesTurnEnd,
        turn,
        changedCount,
        noteChanges,
        meetingWrite,
      );
      if (options.outputs) {
        options.outputs.setTurnModel(turn.turnId, turnModel);
        const agent = options.agentName(turn.pairingId);
        for (const entry of noteChanges) {
          if (!entry.mindId) continue;
          options.outputs.recordNoteOutput({
            turnId: turn.turnId,
            conversationId: turn.conversationId,
            mindId: entry.mindId,
            title: entry.title || options.titleOf(entry.mindId),
            pairingId: turn.pairingId,
            agent,
            model: turnModel,
            created: Boolean(entry.created),
            changedCount: Math.max(0, entry.changed + entry.added),
            waitingCount: Math.max(0, entry.waiting),
            firstBlockId: entry.blockIds[0] ?? null,
            requests: entry.requests,
            snapshot: options.noteSnapshot?.(entry.mindId) ?? null,
          });
        }
      }
      const told: NoteTurnEvent = {
        ...turn,
        doing: null,
        startedAt: options.now(),
        applied: [],
        waiting: [],
        made: [],
        fresh: false,
        renewed: false,
        quiet: false,
        model: null,
        steps: [],
        documentsFound: 0,
        questions: [],
        mode: null,
        modeNew: false,
        queued: [],
        held: heldIds(turn.conversationId),
        askedIn: askers.get(turn.turnId) ?? null,
        ...(runRecord && {
          workedMs: Math.max(0, Math.round(runRecord.workedMs)),
          reading: runRecord.reading,
        }),
        ...rest,
        ...outcome,
        reply,
        citations,
        checkDoc: null,
      };
      askers.delete(turn.turnId);
      windowless.delete(turn.turnId);
      if (recordLastEnded) lastEnded.set(turn.conversationId, told);
      options.turned(told);
      options.changed?.(turn.conversationId);
      if (usage) {
        const endState =
          outcome.state === "failed"
            ? "failed"
            : outcome.state === "stopped"
              ? "stopped"
              : "landed";
        const elapsedMs = Math.max(0, Date.parse(options.now()) - Date.parse(usage.startedAt));
        options.onTurnEnded?.({
          where: "note_conversation",
          program: usage.program,
          outcome: conversationRequestOutcome(endState, outcome.problem),
          duration: durationBand(elapsedMs),
          wrote_note: usage.wroteNote,
          made_note: usage.madeNote,
          carried_citations: usage.carriedCitations || citations.length > 0,
        });
      }
      return told;
    } catch (error) {
      options.log.warn("agents.ownAiConversation.endFailed", {
        error: error instanceof Error ? error.name : "unknown",
      });
      return null;
    }
  };

  /**
   * Has the agent remove a deleted conversation's files; once it has, they no longer wait to be
   * removed at the next start.
   */
  async function purged(id: string): Promise<void> {
    fallbackPartBound.delete(id);
    try {
      const traceRemoved = await options.requestTraces?.remove(id);
      if (!options.runner) return;
      if (!(await options.runner.purge(id))) {
        options.log.warn("agents.ownAiConversation.notPurged", { conversationId: id });
        return;
      }
      if (traceRemoved === false || options.lifetime.aborted) return;
      db.run("UPDATE own_ai_conversations SET purge_pending = 0, updated_at = ? WHERE id = ?", [
        options.now(),
        id,
      ]);
    } catch (error) {
      options.log.warn("agents.ownAiConversation.purgeFailed", {
        conversationId: id,
        error: error instanceof Error ? error.name : "unknown",
        code: errorCodeOf(error),
      });
    }
  }

  /** Conversations currently inside `forget()`: stopped runs never hand on to queued/held turns. */
  const deleting = new Map<string, number>();
  const isDeleting = (conversationId: string) => (deleting.get(conversationId) ?? 0) > 0;
  /** Deleted conversations whose files the start is removing now. */
  const purgingPending = new Set<string>();

  /**
   * Deletes conversations, IncarnaMind's record and the agent's transcript alike: the agent is
   * asked to purge each one's working folder; one it can't be asked about goes in its own sweep.
   * When `recheck` is given (as for `dropPurged`), eligibility is re-evaluated inside the deletion
   * transaction after running turns settle so a conversation joined by a live Note meanwhile stays.
   */
  async function forget(
    rows: readonly Pick<ConversationRow, "id">[],
    recheck?: (ids: readonly string[]) => string[],
  ): Promise<string[]> {
    if (rows.length === 0) return [];
    // Mark as deleting before stopping so a stopped run's cleanup never starts a queued or held turn.
    const candidateIds = rows.map((row) => row.id);
    const idSet = new Set(candidateIds);
    for (const id of idSet) deleting.set(id, (deleting.get(id) ?? 0) + 1);
    let deletedIds: string[] = [];
    try {
      if (!recheck) {
        for (const id of idSet) held.delete(id);
      }
      const runsOn = () => [...running.values()].filter((each) => idSet.has(each.conversationId));
      const preflightsOn = () =>
        [...preflighting.values()].filter((each) => idSet.has(each.conversationId));
      // Until none runs: one begun as the others ended would write after the files are removed
      // (#3985). With `recheck`, one begun meanwhile is a live Note's, which keeps it (#3731).
      for (
        let going = [...runsOn(), ...preflightsOn()];
        going.length > 0;
        going = recheck ? [] : [...runsOn(), ...preflightsOn()]
      ) {
        for (const each of going) each.stop.abort();
        await Promise.all(going.map((each) => each.ended));
      }
      const at = options.now();
      const deletedTurnIds: string[] = [];
      deletedIds = db.transaction(() => {
        const targetIds = recheck ? recheck(candidateIds) : candidateIds;
        for (const id of targetIds) {
          for (const row of db.all<{ id: string }>(
            "SELECT id FROM own_ai_turns WHERE conversation_id = ? AND deleted_at IS NULL",
            [id],
          )) {
            deletedTurnIds.push(row.id);
          }
          // Its files stay to be removed until the purge says they are, whatever stops it first (#3985).
          db.run(
            `UPDATE own_ai_conversations SET title = NULL, deleted_at = ?, updated_at = ?, purge_pending = 1
             WHERE id = ? AND deleted_at IS NULL`,
            [at, at, id],
          );
          db.run(
            `UPDATE own_ai_conversation_notes SET mind_title = '', deleted_at = ?, updated_at = ?
             WHERE conversation_id = ? AND deleted_at IS NULL`,
            [at, at, id],
          );
          // What the User typed and selected, each reply, its stored citations and check doc, and
          // what the AI asked go; the rows stay as deletions to sync.
          db.run(
            `UPDATE own_ai_questions SET value = '', server = NULL, deleted_at = ?, updated_at = ?
             WHERE deleted_at IS NULL
               AND turn_id IN (SELECT id FROM own_ai_turns WHERE conversation_id = ?)`,
            [at, at, id],
          );
          db.run(
            `UPDATE own_ai_turns
             SET request = '', selection = '', reply = '', reply_citations = '[]',
                 check_doc = NULL, problem_detail = NULL, result_meta = NULL,
                 mind_title = '', note_changes = '[]', steps = '[]', worked_ms = NULL,
                 reading = NULL, read_versions = '[]', compacted = 0,
                 deleted_at = ?, updated_at = ?
             WHERE conversation_id = ? AND deleted_at IS NULL`,
            [at, at, id],
          );
          options.outputs?.deleteByConversation(id, at);
        }
        if (deletedTurnIds.length > 0) options.releaseReplyRetention?.(deletedTurnIds);
        activeNoteConversation.clear(db, options.newId, at, targetIds);
        return targetIds;
      });
      if (deletedTurnIds.length > 0) options.stopReplyChecks?.(deletedTurnIds);
      if (deletedIds.length > 0) options.outputs?.notify();
      for (const id of deletedIds) {
        for (const kept of [
          chosenModes,
          chosenModels,
          ownModes,
          modeBefore,
          refusedModes,
          ranOn,
          checkNumberings,
        ])
          kept.delete(id);
        fallbackPartBound.delete(id);
        held.delete(id);
        lastEnded.delete(id);
        sessions.delete(id);
      }
      for (const id of deletedIds) await closeWarmLeases({ conversationId: id });
      await filesCleanup.clearAndPurge(deletedIds, purged);
      return deletedIds;
    } finally {
      const deletedSet = new Set(deletedIds);
      for (const id of idSet) {
        const left = (deleting.get(id) ?? 1) - 1;
        if (left <= 0) deleting.delete(id);
        else deleting.set(id, left);
        if (left <= 0 && !deletedSet.has(id)) nextHeld(id);
      }
    }
  }

  async function ask(input: NoteRequestInput): Promise<NoteRequestStart> {
    if (!isRecord(input)) throw new InvalidInputError({ key: "error.agent.askRequest" });
    const mindId = words(input.mindId, 200);
    const clientId = input.clientId === undefined ? "" : words(input.clientId, 200);
    const from = clientId === "" ? null : { clientId, gone: false };
    if (from) askingFrom.add(from);
    try {
      return await askNow(input, mindId, () => (from && !from.gone ? from.clientId : null));
    } finally {
      if (from) askingFrom.delete(from);
    }
  }

  const parseFixRequest = (value: unknown): NoteFixRequest | null =>
    parseFixPayload(value, words, MAX_WORDS, MAX_QUOTE);

  const fixWordsFor = (pairingId: string, targetMindId: string, fix: NoteFixRequest): string =>
    formatFixRequest(
      fix,
      (each) => options.allowFixQuote?.(pairingId, targetMindId, each) === true,
      words,
      MAX_WORDS,
    );
  const syncFixRequest = (
    id: string,
    currentWords: string,
    fix: NoteFixRequest | undefined,
    pairingId: string,
    targetMindId: string,
    onlyWaiting = false,
  ): string =>
    fix
      ? syncFixRequestInDb(
          db,
          options.now,
          id,
          currentWords,
          fixWordsFor(pairingId, targetMindId, fix),
          onlyWaiting,
        )
      : currentWords;

  async function askNow(
    input: NoteRequestInput,
    mindId: string,
    askedIn: () => string | null,
    narrow?: SingleSentenceCheckScope,
  ): Promise<NoteRequestStart> {
    if (options.lifetime.aborted) return { kind: "link" };
    const fixInput = parseFixRequest(input.fix);
    const request = words(input.words, MAX_WORDS);
    if (request === "" && fixInput === null) {
      throw new InvalidInputError({ key: "error.agent.askRequest" });
    }
    const requestFor = (pairing: AgentPairing, targetMindId: string): string =>
      fixInput ? fixWordsFor(pairing.id, targetMindId, fixInput) : request;
    const quote = input.quote === undefined ? "" : words(input.quote, MAX_QUOTE);
    const caret = input.caret === undefined ? "" : words(input.caret, MAX_CARET);
    const selection = selectionOf(input.selection);
    const scope =
      input.scope === undefined ? undefined : (parseSearchScope(input.scope) ?? undefined);
    const pairingId = input.pairingId === undefined ? undefined : words(input.pairingId, 200);
    const model = input.model === undefined ? undefined : words(input.model, 100);
    const requestedConversation =
      input.conversationId === undefined
        ? undefined
        : input.conversationId === null
          ? null
          : words(input.conversationId, 200);
    if (input.intoRunning !== undefined && typeof input.intoRunning !== "boolean") {
      throw new InvalidInputError({ key: "error.agent.askRequest" });
    }
    const intoRunning = input.intoRunning === true;
    if (input.fixAsk !== undefined && typeof input.fixAsk !== "boolean") {
      throw new InvalidInputError({ key: "error.agent.askRequest" });
    }
    const fixAsk = input.fixAsk === true;
    const reviseProposal = parseReviseProposal(input.reviseProposal);
    const purpose = noteAskPurpose.parseNoteRequestPurpose(input.purpose);
    const purposeJson = noteAskPurpose.serializeNoteRequestPurpose(purpose);
    let meetingTemplate: NonNullable<OwnAiLiveMeeting["template"]> | undefined;
    if (input.mode !== undefined && !(NOTE_MODES as readonly string[]).includes(input.mode)) {
      throw new InvalidInputError({ key: "error.agent.askRequest" });
    }
    const requestedMode = input.mode;
    if (model !== undefined && CONTROL.test(model)) {
      throw new InvalidInputError({ key: "error.agent.askRequest" });
    }

    // A Check stays its own Note's wherever it waits (#4343); another request sent into a run of
    // another Note is a follow-up about that Note, as the input says while it runs (#3731).
    const into = (
      pairing: AgentPairing,
      conversationId: string,
      runningMindId: string,
    ): NoteRequestStart => {
      const heldMindId = purpose?.kind === "check" ? mindId : runningMindId;
      if (options.lifetime.aborted || options.heldBack(pairing, heldMindId))
        return { kind: "link" };
      const targetClient = clientOf(pairing);
      if (model !== undefined && !targetClient) {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      const queuedModel = targetClient
        ? model !== undefined
          ? resolveExplicitModel(targetClient, model)
          : resolveStoredModel(heldMindId, conversationId, pairing.id, targetClient)
        : undefined;
      if (isDeleting(conversationId) || (quote !== "" && !reviseProposal) || selection !== null)
        return { kind: "busy", pairing };
      const turnId = options.newId();
      const at = options.now();
      // By the time the AI takes a held request, the Check it was sent during may have ended.
      const checkAtSend = options.checkInProgress?.(heldMindId);
      const noteTitle = options.titleOf(heldMindId);
      const turnRequest = requestFor(pairing, heldMindId);
      insertTurn(
        turnId,
        conversationId,
        heldMindId,
        noteTitle,
        turnRequest,
        reviseProposal ? quote : "",
        purposeJson,
        "waiting",
        at,
      );
      held.set(conversationId, [
        ...(held.get(conversationId) ?? []),
        {
          turnId,
          conversationId,
          mindId: heldMindId,
          words: turnRequest,
          pairing,
          model: queuedModel,
          ...(scope && { scope }),
          ...(fixAsk && { fixAsk: true as const }),
          ...(fixInput !== null && { fix: fixInput }),
          ...(reviseProposal && { reviseProposal }),
          ...(purpose && { purpose }),
          ...(meetingTemplate && { meetingTemplate }),
          ...(checkAtSend && { checkAtSend }),
          editors: new Set(),
        },
      ]);
      const asker = askedIn();
      if (asker !== null) askers.set(turnId, asker);
      toldHeld(conversationId);
      options.changed?.(conversationId);
      const outside = options.noteScopeOutside?.(pairing.id, mindId);
      return noteStartResult("sent", pairing, conversationId, turnId, queuedModel ?? null, outside);
    };
    const runOnMind = (id: string): Running | undefined => {
      for (const each of running.values()) {
        if (each.mindId === id) return each;
      }
      return undefined;
    };
    const heldOnMind = (id: string): Held | undefined => {
      for (const list of held.values()) {
        const first = list[0];
        if (first && first.mindId === id) return first;
      }
      return undefined;
    };
    const joinOrBusy = (
      pairing: AgentPairing,
      conversationId: string,
      targetMindId: string,
    ): NoteRequestStart => {
      if (pairingId !== undefined && pairing.id !== pairingId) {
        return { kind: "busy", pairing };
      }
      if (targetMindId !== mindId && (!intoRunning || reviseProposal !== undefined)) {
        return { kind: "busy", pairing };
      }
      return into(pairing, conversationId, targetMindId);
    };
    const livePreflight = (entry: Preflighting | undefined): Preflighting | undefined =>
      entry && (!entry.stop.signal.aborted || isDeleting(entry.conversationId)) ? entry : undefined;
    const preflightOnMind = (id: string): Preflighting | undefined => {
      for (const each of preflighting.values()) {
        if (each.mindId === id && livePreflight(each)) return each;
      }
      return undefined;
    };
    const behind = (): NoteRequestStart | null => {
      if (typeof requestedConversation === "string") {
        const onConv =
          running.get(requestedConversation) ??
          livePreflight(preflighting.get(requestedConversation));
        if (onConv) return joinOrBusy(onConv.pairing, onConv.conversationId, onConv.mindId);
        const aheadConv = held.get(requestedConversation)?.[0];
        if (aheadConv)
          return joinOrBusy(aheadConv.pairing, requestedConversation, aheadConv.mindId);
        const onMind = runOnMind(mindId) ?? preflightOnMind(mindId);
        if (onMind) return { kind: "busy", pairing: onMind.pairing };
        const aheadMind = heldOnMind(mindId);
        if (aheadMind) return { kind: "busy", pairing: aheadMind.pairing };
        return null;
      }
      if (requestedConversation === null) {
        const onMind = runOnMind(mindId) ?? preflightOnMind(mindId);
        if (onMind) {
          return intoRunning
            ? joinOrBusy(onMind.pairing, onMind.conversationId, onMind.mindId)
            : { kind: "busy", pairing: onMind.pairing };
        }
        const aheadMind = heldOnMind(mindId);
        if (aheadMind) {
          return intoRunning
            ? joinOrBusy(aheadMind.pairing, aheadMind.conversationId, aheadMind.mindId)
            : { kind: "busy", pairing: aheadMind.pairing };
        }
        return null;
      }
      const onMind = runOnMind(mindId) ?? preflightOnMind(mindId);
      if (onMind) return joinOrBusy(onMind.pairing, onMind.conversationId, onMind.mindId);
      const aheadMind = heldOnMind(mindId);
      if (aheadMind)
        return joinOrBusy(aheadMind.pairing, aheadMind.conversationId, aheadMind.mindId);
      return null;
    };
    const { runner } = options;
    if (!runner) return { kind: "link" };
    const existing =
      typeof requestedConversation === "string" ? conversationById(requestedConversation) : null;
    const askable = options.askable(mindId);
    const checkKeys = new Set<string>(
      existing?.id && existing.id !== mindId ? [existing.id, mindId] : [existing?.id ?? mindId],
    );
    const stopped = new AbortController();
    const registerCheckKey = (key: string) => {
      checkKeys.add(key);
      const set = checking.get(key) ?? new Set<AbortController>();
      checking.set(key, set.add(stopped));
    };
    const releaseCheckKeys = () => {
      for (const key of checkKeys) {
        const set = checking.get(key);
        set?.delete(stopped);
        if (set?.size === 0) checking.delete(key);
      }
    };
    const startStoppedTurn = (resolvedPairing: AgentPairing | undefined): NoteRequestStart => {
      const targetPairing =
        resolvedPairing ??
        (existing ? askable.find((each) => each.id === existing.pairing_id) : undefined) ??
        hostedCandidates(askable)[0] ??
        askable[0];
      if (!targetPairing || options.lifetime.aborted) return { kind: "link" };
      let conversation: ConversationRow;
      if (requestedConversation === null) {
        conversation = createConversation(mindId, targetPairing.id);
      } else if (typeof requestedConversation === "string") {
        conversation =
          conversationById(requestedConversation) ?? createConversation(mindId, targetPairing.id);
      } else {
        const latestId = latestConversationId(mindId, targetPairing.id);
        conversation =
          (latestId && conversationById(latestId)) || createConversation(mindId, targetPairing.id);
      }
      const turnId = options.newId();
      const at = options.now();
      const noteTitle = options.titleOf(mindId);
      insertTurn(
        turnId,
        conversation.id,
        mindId,
        noteTitle,
        request,
        quote,
        purposeJson,
        "working",
        at,
      );
      const asker = askedIn();
      if (asker !== null) askers.set(turnId, asker);
      endTurn(
        { conversationId: conversation.id, mindId, pairingId: targetPairing.id, turnId },
        { state: "stopped", problem: null },
        {},
        (options.usageEnabled?.() ?? true)
          ? {
              program: aiProgramOf(targetPairing.client),
              startedAt: at,
              wroteNote: false,
              madeNote: false,
              carriedCitations: false,
            }
          : undefined,
        undefined,
        undefined,
        !running.has(conversation.id),
      );
      return {
        kind: "started",
        pairing: targetPairing,
        conversationId: conversation.id,
        turnId,
        model: null,
      };
    };

    for (const key of checkKeys) registerCheckKey(key);
    while (discoveringByMind.has(mindId)) {
      await discoveringByMind.get(mindId);
      if (stopped.signal.aborted) {
        releaseCheckKeys();
        return startStoppedTurn(undefined);
      }
    }
    if (purpose && noteAskPurpose.isMeetingNotesPurpose(purpose)) {
      meetingTemplate = (await options.meetingTemplate?.(mindId, purpose)) ?? undefined;
      if (stopped.signal.aborted) {
        releaseCheckKeys();
        return startStoppedTurn(undefined);
      }
    }
    const already = behind();
    if (already) {
      releaseCheckKeys();
      return already;
    }

    let verifiedInstalled: boolean | null = null;
    let verifiedFresh = false;
    let pairing: AgentPairing | undefined;
    let discoveryDone: PromiseWithResolvers<void> | null = null;
    const finishDiscovery = () => {
      if (!discoveryDone) return;
      const done = discoveryDone;
      discoveryDone = null;
      if (discoveringByMind.get(mindId) === done.promise) discoveringByMind.delete(mindId);
      done.resolve();
    };
    try {
      if (existing) {
        pairing = askable.find(
          (each) =>
            each.id === existing.pairing_id &&
            (pairingId === undefined || each.id === pairingId) &&
            canRun(each),
        );
      } else if (pairingId !== undefined) {
        pairing = askable.find((each) => each.id === pairingId && canRun(each));
      } else {
        const candidates = hostedCandidates(askable);
        if (candidates.length <= 1) {
          pairing = candidates[0];
        } else {
          discoveryDone = Promise.withResolvers<void>();
          discoveringByMind.set(mindId, discoveryDone.promise);
          const picked = await pickDefaultPairing(askable);
          if (picked) {
            pairing = picked.pairing;
            verifiedInstalled = true;
            verifiedFresh = picked.verifiedFresh;
          } else {
            pairing = candidates[0];
            if (pairing) verifiedInstalled = false;
          }
        }
      }
    } catch (error) {
      finishDiscovery();
      releaseCheckKeys();
      if (stopped.signal.aborted) return startStoppedTurn(pairing);
      throw error;
    }
    if (stopped.signal.aborted) {
      finishDiscovery();
      releaseCheckKeys();
      return startStoppedTurn(pairing);
    }
    const client = pairing ? clientOf(pairing) : null;
    if (!pairing || !client) {
      finishDiscovery();
      releaseCheckKeys();
      return { kind: "link" };
    }
    if (model !== undefined && !offers(client, model) && !wasOffered(client, model)) {
      finishDiscovery();
      releaseCheckKeys();
      throw new InvalidInputError({ key: "error.agent.askRequest" });
    }

    // Resolve or create the conversation and persist the turn synchronously before any preflight,
    // so queued follow-ups and reloads during preflight attach to the real stored conversation.
    let conversation: ConversationRow;
    if (requestedConversation === null) {
      conversation = createConversation(mindId, pairing.id);
    } else if (typeof requestedConversation === "string") {
      conversation = existing ?? createConversation(mindId, pairing.id);
    } else {
      const latestId = latestConversationId(mindId, pairing.id);
      conversation =
        (latestId && conversationById(latestId)) || createConversation(mindId, pairing.id);
    }
    const activeOnConv =
      running.get(conversation.id) ?? livePreflight(preflighting.get(conversation.id));
    if (activeOnConv) {
      finishDiscovery();
      releaseCheckKeys();
      return joinOrBusy(activeOnConv.pairing, activeOnConv.conversationId, activeOnConv.mindId);
    }
    const heldOnConv = held.get(conversation.id)?.[0];
    if (heldOnConv) {
      finishDiscovery();
      releaseCheckKeys();
      return joinOrBusy(heldOnConv.pairing, conversation.id, heldOnConv.mindId);
    }
    const activeOnMind = runOnMind(mindId) ?? preflightOnMind(mindId);
    if (activeOnMind) {
      finishDiscovery();
      releaseCheckKeys();
      return { kind: "busy", pairing: activeOnMind.pairing };
    }
    const waitingOnMind = heldOnMind(mindId);
    if (waitingOnMind) {
      finishDiscovery();
      releaseCheckKeys();
      return { kind: "busy", pairing: waitingOnMind.pairing };
    }

    const blank = requestedConversation === null || !hasEarlierTurns(conversation.id, "");
    const pending = requestedMode ?? pendingModes.get(pairing.id);
    if (blank) {
      if (pending !== undefined && !chosenModes.has(conversation.id)) {
        chosenModes.set(conversation.id, pending);
      }
      pendingModes.delete(pairing.id);
    }

    const turnId = options.newId();
    const at = options.now();
    const noteTitle = options.titleOf(mindId);
    const turnRequest = requestFor(pairing, mindId);
    insertTurn(
      turnId,
      conversation.id,
      mindId,
      noteTitle,
      turnRequest,
      quote,
      purposeJson,
      "working",
      at,
    );
    const initialAsker = askedIn();
    if (initialAsker !== null) askers.set(turnId, initialAsker);
    if (!checkKeys.has(conversation.id)) registerCheckKey(conversation.id);

    const done = Promise.withResolvers<void>();
    const preflight: Preflighting = {
      pairing,
      conversationId: conversation.id,
      mindId,
      turnId,
      startedAt: at,
      stop: stopped,
      ended: done.promise,
    };
    preflighting.set(conversation.id, preflight);
    finishDiscovery();
    if (!options.lifetime.aborted) {
      try {
        options.turned(preflightEvent(preflight));
      } catch (error) {
        options.log.warn("agents.ownAiConversation.eventFailed", {
          error: error instanceof Error ? error.name : "unknown",
        });
      }
      options.changed?.(conversation.id);
    }

    let preflightSettled = false;
    const failPreflight = (
      problem: NoteTurnProblem | null,
      versions?: { found: string; lowest: string },
    ): boolean => {
      if (preflightSettled) return false;
      preflightSettled = true;
      if (preflighting.get(conversation.id) === preflight) preflighting.delete(conversation.id);
      if (options.lifetime.aborted) {
        held.delete(conversation.id);
        askers.delete(turnId);
        windowless.delete(turnId);
        return false;
      }
      const askedBy = askedIn();
      askers.delete(turnId);
      windowless.delete(turnId);
      let hadQueued = false;
      try {
        hadQueued = heldUnsent(conversation.id);
        const pairingClient = options.agentClient?.(pairing.id) ?? client;
        const problemDetail: StoredProblemDetail | null =
          problem !== null
            ? {
                agent: options.agentName(pairing.id),
                client: pairingClient,
                ...(versions && { versions }),
              }
            : null;
        const now = options.now();
        db.run(
          `UPDATE own_ai_turns
           SET outcome = 'unsent', problem = ?, problem_detail = ?,
               seen_at = COALESCE(seen_at, ?), updated_at = ?
           WHERE id = ? AND deleted_at IS NULL`,
          [
            problem,
            serializeProblemDetail(problemDetail),
            problem === null ? now : null,
            now,
            turnId,
          ],
        );
      } finally {
        tellEndAgain(
          preflightEvent(preflight, {
            state: problem !== null ? "failed" : "stopped",
            problem,
            ...(versions && { versions }),
            held: heldIds(conversation.id),
            askedIn: askedBy,
          }),
        );
        options.changed?.(conversation.id);
      }
      return hadQueued;
    };

    const stopPreflight = (): NoteRequestStart => {
      if (options.lifetime.aborted) {
        failPreflight(null);
        return { kind: "link" };
      }
      preflightSettled = true;
      if (preflighting.get(conversation.id) === preflight) preflighting.delete(conversation.id);
      if (askedIn() === null) askers.delete(turnId);
      endTurn(
        { conversationId: conversation.id, mindId, pairingId: pairing.id, turnId },
        { state: "stopped", problem: null },
        { startedAt: at },
        (options.usageEnabled?.() ?? true)
          ? {
              program: aiProgramOf(pairing.client),
              startedAt: at,
              wroteNote: false,
              madeNote: false,
              carriedCitations: false,
            }
          : undefined,
        undefined,
        undefined,
        !running.has(conversation.id),
      );
      if (!running.has(conversation.id)) nextHeld(conversation.id);
      return { kind: "started", pairing, conversationId: conversation.id, turnId, model: null };
    };

    let explicitModel: string | undefined;
    let status: OwnAiStatus = { kind: "ready" };
    let reachable = true;
    let reachChecked = false;
    let wasWarm = false;
    const ensureSocket = async (): Promise<boolean> => {
      if (reachChecked) return reachable;
      reachChecked = true;
      if (!options.ensureReachable) return true;
      try {
        await options.ensureReachable();
      } catch (error) {
        if (!options.lifetime.aborted && !stopped.signal.aborted) {
          options.log.warn("agents.ownAiConversation.socketUnreachable", {
            path: "note",
            problem:
              error instanceof TranslatableError ? (error.wording?.key ?? "unknown") : "unknown",
            error: error instanceof Error ? error.name : "unknown",
          });
        }
        reachable = false;
      }
      return reachable;
    };
    const checkStatusWithOptionalWarm = async (
      activeRunner: OwnAiRunner,
      resolvedPairing: AgentPairing,
      resolvedClient: OwnAiClient,
    ): Promise<OwnAiStatus> => {
      let prewarm: ReturnType<typeof getOrCreatePrewarmLease> = null;
      const prewarmAbort = new AbortController();
      const abortPrewarm = () => prewarmAbort.abort();
      stopped.signal.addEventListener("abort", abortPrewarm, { once: true });
      options.lifetime.addEventListener("abort", abortPrewarm, { once: true });
      const offReach = options.onReachChange(() => {
        if (options.heldBack(resolvedPairing, mindId) !== null) prewarmAbort.abort();
      });
      try {
        if (
          stopped.signal.aborted ||
          options.lifetime.aborted ||
          options.heldBack(resolvedPairing, mindId) !== null
        ) {
          prewarmAbort.abort();
        }
        if (
          !prewarmAbort.signal.aborted &&
          isPrewarmableAcpClient(resolvedClient) &&
          options.conversationLease &&
          (await ensureSocket())
        ) {
          if (stopped.signal.aborted || prewarmAbort.signal.aborted) return { kind: "ready" };
          prewarm = getOrCreatePrewarmLease(
            resolvedPairing.id,
            resolvedClient,
            conversation.id,
            mindId,
          );
        }
        const warmArg =
          prewarm !== null
            ? {
                ...prewarm.warm,
                conversationKey: conversation.id,
                signal: prewarmAbort.signal,
              }
            : undefined;
        const checked = await activeRunner.status(resolvedClient, warmArg);
        if (
          (checked.kind !== "ready" ||
            stopped.signal.aborted ||
            prewarmAbort.signal.aborted ||
            options.heldBack(resolvedPairing, mindId) !== null) &&
          prewarm !== null &&
          !prewarm.entry.inUse
        ) {
          await closeLeaseEntry(prewarm.entry);
          const hasOtherLiveForConversation =
            running.has(conversation.id) ||
            [...warmLeases.values()].some((entry) => entry.conversationId === conversation.id);
          if (!hasOtherLiveForConversation) {
            await activeRunner.closeWarm?.(resolvedClient, conversation.id)?.catch(() => undefined);
          }
        }
        return checked;
      } finally {
        offReach();
        stopped.signal.removeEventListener("abort", abortPrewarm);
        options.lifetime.removeEventListener("abort", abortPrewarm);
      }
    };
    const problemPreflight = (
      problem: NoteTurnProblem,
      versions?: { found: string; lowest: string },
    ): NoteRequestStart => {
      const hadQueued = failPreflight(problem, versions);
      return {
        kind: "problem",
        pairing,
        problem,
        conversationId: conversation.id,
        turnId,
        ...(hadQueued && { hadQueued: true }),
        ...(versions && { versions }),
      };
    };
    const wasPreviouslyKnown = () =>
      everInstalled.has(client) ||
      everWarm.has(client) ||
      wasWarm ||
      options.isTickedOnly?.(pairing) === true;
    try {
      // Nothing of the User's agent is started, its `--version` included, before the consent.
      if (!preflightReady.has(client)) {
        const installed =
          verifiedInstalled !== null ? verifiedInstalled : await runner.installed(client);
        if (stopped.signal.aborted) return stopPreflight();
        const installDecision = decideOwnAiPreflight({
          installed,
          wasPreviouslyKnown: wasPreviouslyKnown(),
          mode: "ask",
        });
        if (installDecision.kind === "problem") {
          return problemPreflight(installDecision.problem, installDecision.versions);
        }
        if (installDecision.kind === "link") {
          failPreflight(null);
          return { kind: "link" };
        }
        everInstalled.add(client);
        explicitModel = resolveExplicitModel(client, model);
        if (!(await options.consented(pairing))) {
          if (stopped.signal.aborted) return stopPreflight();
          failPreflight(null);
          return { kind: "link" };
        }
        if (stopped.signal.aborted) return stopPreflight();
        status = await checkStatusWithOptionalWarm(runner, pairing, client);
        if (stopped.signal.aborted) return stopPreflight();
        if (status.kind === "ready") {
          preflightReady.add(client);
          everWarm.add(client);
        }
      } else {
        wasWarm = true;
        if (runner.preflightFresh && !verifiedFresh) {
          const fresh = await runner.preflightFresh(client);
          if (stopped.signal.aborted) return stopPreflight();
          if (!fresh) {
            const stillInstalled = await runner.installed(client);
            dropClientState(client, { replaced: stillInstalled });
            if (stopped.signal.aborted) return stopPreflight();
            const installDecision = decideOwnAiPreflight({
              installed: stillInstalled,
              wasPreviouslyKnown: true,
              mode: "ask",
            });
            if (installDecision.kind === "problem") {
              return problemPreflight(installDecision.problem, installDecision.versions);
            }
            explicitModel = resolveExplicitModel(client, model);
            if (!(await options.consented(pairing))) {
              if (stopped.signal.aborted) return stopPreflight();
              failPreflight(null);
              return { kind: "link" };
            }
            if (stopped.signal.aborted) return stopPreflight();
            status = await checkStatusWithOptionalWarm(runner, pairing, client);
            if (stopped.signal.aborted) return stopPreflight();
            if (status.kind === "ready") {
              preflightReady.add(client);
              everWarm.add(client);
            }
          } else {
            explicitModel = resolveExplicitModel(client, model);
            if (!(await options.consented(pairing))) {
              if (stopped.signal.aborted) return stopPreflight();
              failPreflight(null);
              return { kind: "link" };
            }
            if (stopped.signal.aborted) return stopPreflight();
            status = { kind: "ready" };
          }
        } else {
          explicitModel = resolveExplicitModel(client, model);
          if (!(await options.consented(pairing))) {
            if (stopped.signal.aborted) return stopPreflight();
            failPreflight(null);
            return { kind: "link" };
          }
          if (stopped.signal.aborted) return stopPreflight();
          status = { kind: "ready" };
        }
      }
      if (status.kind === "ready") {
        await ensureSocket();
        if (stopped.signal.aborted) return stopPreflight();
      }
      const stillInstalled = status.kind === "missing" ? await runner.installed(client) : true;
      if (stopped.signal.aborted) return stopPreflight();
      const statusDecision = decideOwnAiPreflight({
        installed: true,
        stillInstalled,
        wasPreviouslyKnown: wasPreviouslyKnown(),
        status,
        mode: "ask",
      });
      if (statusDecision.kind === "problem") {
        return problemPreflight(statusDecision.problem, statusDecision.versions);
      }
      if (
        statusDecision.kind === "link" ||
        options.lifetime.aborted ||
        !reachable ||
        options.heldBack(pairing, mindId)
      ) {
        failPreflight(null);
        return { kind: "link" };
      }
      if (preflighting.get(conversation.id) === preflight) preflighting.delete(conversation.id);
      if (stopped.signal.aborted) return stopPreflight();
      if (askedIn() === null) askers.delete(turnId);
      const effectiveModel =
        model !== undefined
          ? explicitModel
          : resolveStoredModel(
              mindId,
              blank && !chosenModels.has(conversation.id) ? null : conversation.id,
              pairing.id,
              client,
            );
      if (blank) {
        const byPairing = pendingModels.get(mindId);
        if (byPairing?.has(pairing.id)) {
          byPairing.delete(pairing.id);
          if (byPairing.size === 0) pendingModels.delete(mindId);
        }
        if (effectiveModel !== undefined && !chosenModels.has(conversation.id)) {
          chosenModels.set(conversation.id, {
            pairingId: pairing.id,
            client,
            model: effectiveModel,
          });
        }
      }
      const run = begin({
        mindId,
        pairing,
        turnId,
        conversation,
        request: turnRequest,
        quote,
        caret,
        selection,
        model: effectiveModel,
        ...(scope && { scope }),
        ...(fixAsk && { fixAsk: true as const }),
        ...(fixInput !== null && { fix: fixInput }),
        ...(reviseProposal && { reviseProposal }),
        ...(purpose && { purpose }),
        ...(narrow && { narrow }),
      });
      if (stopped.signal.aborted) run.stop.abort();
      options.changed?.(conversation.id);
      const outside = options.noteScopeOutside?.(pairing.id, mindId);
      return noteStartResult(
        "started",
        pairing,
        conversation.id,
        turnId,
        effectiveModel ?? null,
        outside,
      );
    } catch (error) {
      if (stopped.signal.aborted) return stopPreflight();
      failPreflight("failed");
      throw error;
    } finally {
      if (preflighting.get(conversation.id) === preflight) preflighting.delete(conversation.id);
      releaseCheckKeys();
      done.resolve();
    }
  }

  /** Runs the conversation for a request recorded as working. */
  function begin(first: {
    mindId: string;
    pairing: AgentPairing;
    turnId: string;
    conversation: ConversationRow;
    request: string;
    quote: string;
    caret: string;
    selection: SelectedInBlock[] | null;
    model: string | undefined;
    scope?: SearchScope;
    fixAsk?: true;
    fix?: NoteFixRequest;
    reviseProposal?: NoteReviseProposal;
    purpose?: NoteRequestPurpose;
    narrow?: SingleSentenceCheckScope;
    aborted?: true;
    checkAtSend?: OwnAiNoteCheck;
  }): Running {
    const { mindId, pairing, conversation } = first;
    const stop = new AbortController();
    if (first.aborted) stop.abort();
    const startedAt = options.now();
    let initialTracked = options.usageEnabled?.() ?? true;
    const live: Live = {
      turnId: () => first.turnId,
      questions: () => [],
      answer: () => undefined,
      now: () => null,
      send: () => undefined,
      takeBack: () => null,
      told: () => undefined,
      unsent: () => false,
      checkDocSaved: () => undefined,
      runRecord: () => undefined,
      landed: () => ({
        reply: "",
        applied: [],
        waiting: [],
        made: [],
        noteChanges: [],
        waitingRequests: new Set(),
      }),
      usage: () => ({
        startedAt,
        wroteNote: false,
        madeNote: false,
        carriedCitations: false,
        tracked: initialTracked,
      }),
      clearUsage: () => {
        initialTracked = false;
      },
    };
    const checkAtSend = first.checkAtSend ?? options.checkInProgress?.(mindId);
    const client = clientOf(pairing) ?? "claude-code";
    const store = selectConversationTraceStore(
      client,
      options.requestTraces,
      options.traceAllPrograms,
    );
    const trace = createRequestTraceChannel(
      {
        log: options.log,
        ...(store && { store }),
        conversationId: conversation.id,
        program: client,
        mode: chosenModes.get(conversation.id) ?? ownModes.get(conversation.id) ?? "default",
      },
      first.turnId,
      stop.signal,
    );
    const ended = converse({ ...first, stop, live, checkAtSend, trace }).catch((error: unknown) => {
      trace?.close("failed", traceError(error));
      // Whatever went wrong, the request doesn't stay working: the User can send it again, and
      // each sent or held meanwhile too. An earlier request already ended keeps its reply and state (#3815).
      options.log.warn("agents.ownAiConversation.broke", {
        error: error instanceof Error ? error.name : "unknown",
      });
      if (running.get(conversation.id)?.live === live) running.delete(conversation.id);
      const dropped = live.unsent();
      const heldDropped = !running.has(conversation.id) && heldUnsent(conversation.id);
      if (options.lifetime.aborted) return;
      const openId = live.turnId();
      if (openId !== null) {
        const snapshot = live.usage();
        const record = live.runRecord();
        const landed = live.landed();
        endTurn(
          { conversationId: conversation.id, mindId, pairingId: pairing.id, turnId: openId },
          { state: "failed", problem: "failed" },
          {
            reply: landed.reply,
            applied: landed.applied,
            waiting: landed.waiting,
            made: landed.made,
            noteChanges: landed.noteChanges,
            ...(record
              ? {
                  steps: record.steps.map((step) => ({ ...step })),
                  workedMs: Math.max(0, Math.round(record.workedMs)),
                  reading: record.reading,
                }
              : {}),
          },
          snapshot.tracked && (options.usageEnabled?.() ?? true)
            ? {
                program: aiProgramOf(pairing.client),
                startedAt: snapshot.startedAt,
                wroteNote: snapshot.wroteNote,
                madeNote: snapshot.madeNote,
                carriedCitations: snapshot.carriedCitations,
              }
            : undefined,
          record,
          landed.waitingRequests,
        );
      } else if (dropped || heldDropped) {
        toldHeld(conversation.id);
      }
    });
    const run: Running = { pairing, conversationId: conversation.id, mindId, stop, ended, live };
    running.set(conversation.id, run);
    return run;
  }

  /**
   * Sends a message still held as a request of its own, in a run begun now; when no run can take
   * it, the conversation's held messages are kept as never sent. False if either couldn't be
   * written: the message stays held, as it was.
   */
  function startHeld(conversationId: string, message: Held): boolean {
    if (isDeleting(conversationId)) return true;
    const conversation = conversationById(conversationId);
    const cannot = (each: Held) =>
      options.lifetime.aborted || options.heldBack(each.pairing, each.mindId) !== null;
    if (!conversation || cannot(message)) {
      // Only the messages of a Note the program can't run in now stay unsent; the rest still go (#4343).
      if (!heldUnsent(conversationId, (each) => !conversation || cannot(each))) return false;
      toldHeld(conversationId);
      nextHeld(conversationId);
      return true;
    }
    const wordsNow = message.fix
      ? fixWordsFor(message.pairing.id, message.mindId, message.fix)
      : message.words;
    message.words = wordsNow;
    try {
      db.run(
        "UPDATE own_ai_turns SET request = ?, outcome = 'working', updated_at = ? WHERE id = ? AND outcome = 'waiting'",
        [wordsNow, options.now(), message.turnId],
      );
    } catch (error) {
      options.log.warn("agents.ownAiConversation.heldNotStarted", {
        turnId: message.turnId,
        error: error instanceof Error ? error.name : "unknown",
      });
      return false;
    }
    unhold(conversationId, message.turnId);
    begin({
      mindId: message.mindId,
      pairing: message.pairing,
      turnId: message.turnId,
      conversation,
      request: wordsNow,
      quote: "",
      caret: "",
      selection: null,
      model: message.model,
      ...(message.scope && { scope: message.scope }),
      ...(message.fixAsk && { fixAsk: true as const }),
      ...(message.fix !== undefined && { fix: message.fix }),
      ...(message.reviseProposal && { reviseProposal: message.reviseProposal }),
      ...(message.purpose && { purpose: message.purpose }),
      ...(message.checkAtSend && { checkAtSend: message.checkAtSend }),
    });
    return true;
  }

  /**
   * With none of the conversation's requests running, its oldest held message goes; while that one
   * is being edited none goes, so they still go in the order sent. One whose start couldn't be
   * written stays held, its Send now there to try again; one that couldn't be kept as never sent
   * waits for the User.
   */
  function nextHeld(conversationId: string): void {
    if (running.has(conversationId) || isDeleting(conversationId)) return;
    const [first] = held.get(conversationId) ?? [];
    if (first && first.editors.size === 0 && !first.stays) startHeld(conversationId, first);
  }

  async function converse(turn: {
    mindId: string;
    pairing: AgentPairing;
    turnId: string;
    conversation: ConversationRow;
    request: string;
    quote: string;
    caret: string;
    selection: SelectedInBlock[] | null;
    model: string | undefined;
    scope?: SearchScope;
    fixAsk?: true;
    fix?: NoteFixRequest;
    reviseProposal?: NoteReviseProposal;
    purpose?: NoteRequestPurpose;
    narrow?: SingleSentenceCheckScope;
    checkAtSend: OwnAiNoteCheck | undefined;
    stop: AbortController;
    live: Live;
    trace: ReturnType<typeof createRequestTraceChannel> | undefined;
  }): Promise<void> {
    const { mindId, pairing, turnId, conversation, stop, trace } = turn;
    // `ask` runs only a pairing it has a client for.
    const client = clientOf(pairing) ?? "claude-code";
    const signal = AbortSignal.any([options.lifetime, stop.signal]);
    const checkRunPrefix = `conv-${++checkRunSeq}:`;
    const newTurnChecks = () =>
      createTurnChecks({
        acquireShare: options.acquireShare,
        peekShare: options.peekShare,
        numberingFor: (targetMindId) => checkNumberingFor(conversation.id, targetMindId),
        checkProgress: options.checkProgress,
        finalizeUnkept: options.finalizeUnkept,
        log: options.log,
      });
    const callStop = new AbortController();
    const callSignal = AbortSignal.any([signal, callStop.signal]);
    // The request its AI works on now: the first, then each sent meanwhile as its AI takes it; none
    // between a request's end and the taking of the next (#3765). Widened with `as`, as this and
    // `lastEnd` change in the callbacks below, which the compiler's narrowing doesn't follow.
    const initial = turn.live.usage();
    let latest = taking(turnId, initial.startedAt, initial.tracked, newTurnChecks(), turn.scope);
    latest.checkAtSend = turn.checkAtSend;
    if (turn.purpose?.kind === "check") latest.checked = false;
    let current = latest as Taken | null;
    // Sent meanwhile and not yet taken, oldest first, and how the run sends one to its AI; fix
    // requests store their structured `fix` and format strictly at delivery (#4059).
    const sent: (SentRequest & { words: string } & convFiles.SentFilesEntry & SentMeta)[] = [];
    const formatSentAtDelivery = (entry: (typeof sent)[number]) => {
      const wordsNow = syncFixRequest(entry.turnId, entry.words, entry.fix, pairing.id, mindId);
      entry.words = wordsNow;
      // About the whole Note, as the record keeps it: the selection was the first request's.
      const meeting = withMeetingTemplate(
        options.liveMeeting?.(mindId, noteAskPurpose.isMeetingNotesPurpose(entry.purpose)) ?? null,
        entry.meetingTemplate,
      );
      const s = resolvePromptScope(options, pairing.id, mindId, grant, false, false);
      notePromptDisclosures(conversation.id, meeting, s.disclosureParts);
      return (checkTask: string | undefined) =>
        convFiles.conversationPrompt(
          options.conversationFiles,
          options.titleOf(mindId),
          mindId,
          wordsNow,
          "",
          "",
          meeting,
          options.language?.() ?? null,
          options.checksWritten?.() ?? false,
          null,
          options.noteEmpty?.(mindId) ?? false,
          isSealedCheckClient(client),
          checkTask,
          s.searchScope,
          convFiles.sentFilesPromptOpts(filesHooks, conversation.id, entry),
        );
    };
    const filesHooks = options.conversationFiles;
    const turnFiles = convFiles.createTurnFilesSession(
      options,
      conversation.id,
      pairing.id,
      mindId,
      turn.scope,
    );
    const handing = createSentHanding<(typeof sent)[number]>({
      sent,
      client,
      prepare: formatSentAtDelivery,
      deliverCheck: () => grant.deliverPreloadedCheckTask,
      drawsChecks: () => !isSealedCheckClient(client) && !(options.noteEmpty?.(mindId) ?? false),
      drawCheck: async (again) => (await grant.prepareCheckTask?.(again)) ?? null,
      goesHere: (entry) =>
        entry.mindId === mindId && turnFiles.sameScope(entry.mindId, entry.scope),
      ...convFiles.sentFilesHooks(filesHooks, conversation.id, pairing.id, turnFiles.sameScope),
      log: options.log,
    });
    // What a change in the Note is held to and named by, as the grant reads it at each call: the
    // request its AI works on, which `take` moves on to one sent meanwhile, about the whole Note.
    const front: ConversationRun["front"] = {
      mindId,
      selection: turn.selection,
      words: turn.request,
      folder: null,
      ...(turn.fixAsk && { fixAsk: true as const }),
      ...(turn.purpose && { purpose: turn.purpose }),
      ...(noteAskPurpose.isMeetingNotesPurpose(turn.purpose) && { meetingNotes: true as const }),
      ...(turn.reviseProposal && { reviseProposal: turn.reviseProposal }),
    };
    let lastEnd = null as NoteTurnEvent | null;
    let lost: NoteTurnProblem | null = null;
    let answeredOn: string | null = null;
    const runSteps = createNoteRunSteps();
    // The agent's own steps by their call's id (with the turn they started in), what it asks that
    // waits on the User, its mode, and the latest text it read that the User didn't write (#3653).
    const ownSteps = new Map<string, { step: Extract<NoteStep, { kind: "own" }>; of: Taken }>();
    const waitingOn = new Map<
      string,
      {
        id: string;
        asked: OwnAiAsk;
        step: Extract<NoteStep, { kind: "own" }>;
        give(answer: NoteAnswer): void;
      }
    >();
    // Its answers are the AI's own.
    const questionOf = ({ id, asked }: { id: string; asked: OwnAiAsk }): NoteQuestion => {
      const forRequest = asked.forRequest ?? [];
      if (asked.options && asked.options.length > 0) {
        return {
          id,
          action: asked.action,
          answers: asked.options.map((each) => optionAnswerOf(each.id)),
          options: asked.options,
          suggested: [],
          forRequest: [],
        };
      }
      return {
        id,
        action: asked.action,
        answers: [
          "deny",
          ...(asked.suggested.length > 0 ? (["suggested"] as const) : []),
          ...(forRequest.length > 0 ? (["request"] as const) : []),
          "once",
        ],
        suggested: asked.suggested,
        forRequest,
      };
    };
    let mode: string | null = null;
    let modeNew = false;
    // The mode the run was started in, none for the User's own, and whether it has named its mode.
    let startedIn: string | undefined;
    let firstMode = true;
    // Claude Code keeps the system prompt a conversation began with: one begun before an update
    // that changed these instructions begins anew, once (#3653, #3847).
    const renewed = conversation.renewed === 1;
    // That, or a new conversation the User started that no request has begun with the AI (#3765),
    // stays so until Claude Code has begun the new session: a request stopped or failed before
    // that (a Stop as it starts, an update it needs) leaves it to the next request, which then
    // resumes no session Claude Code never kept.
    let unbegun = renewed || conversation.anew === 1;
    const begun = () => {
      if (!unbegun) return;
      unbegun = false;
      try {
        db.run(
          "UPDATE own_ai_conversations SET renewed = 0, anew = 0, updated_at = ? WHERE id = ?",
          [options.now(), conversation.id],
        );
      } catch (error) {
        options.log.warn("agents.ownAiConversation.begunNotKept", {
          error: error instanceof Error ? error.name : "unknown",
        });
      }
    };
    let fresh = false;
    let sessionStartTurnId: string | null = unbegun ? turnId : null;
    const safeFinalizeReading = (of: Taken, writingNow = false) =>
      convFiles.safeFinalizeTurnReading(options, pairing.id, mindId, {
        turnId: of.turnId,
        scope: of.scope,
        compacted: of.compacted,
        wroteNote:
          writingNow ||
          of.wroteNote ||
          of.applied.length > 0 ||
          of.waiting.size > 0 ||
          of.made.length > 0,
        tracker: of.tracker,
        earlier: () => earlierReadingOf(conversation.id, of.turnId, sessionStartTurnId),
        readingFlags: mirroredSteps.readingFlags(of),
      });
    const workedMsOf = (of: Taken): number => {
      const nowMs = Date.parse(options.now());
      const openWait = of.askingSince !== null ? Math.max(0, nowMs - of.askingSince) : 0;
      const elapsed = Math.max(0, nowMs - Date.parse(of.startedAt));
      return Math.max(0, elapsed - of.waitedMs - openWait);
    };
    const runRecordOf = (of: Taken): TurnRunRecord => {
      const { reading, readVersions } = safeFinalizeReading(of);
      return {
        steps: of.steps,
        workedMs: workedMsOf(of),
        reading,
        readVersions,
        compacted: of.compacted || (renewed && of.turnId === turnId),
      };
    };
    const coverageStatusOf = (of: Taken): { read: number; total: number } | null => {
      const { reading } = safeFinalizeReading(of, true);
      if (!reading || reading.kind === "open" || reading.total === null || reading.total <= 0) {
        return null;
      }
      return { read: reading.read, total: reading.total };
    };
    const passagesIn = (documentId: string) =>
      db.get<{ count: number }>(
        "SELECT COUNT(*) AS count FROM passages WHERE document_id = ? AND deleted_at IS NULL",
        [documentId],
      )?.count ?? 0;
    const firstPassageOf = (documentId: string) =>
      db.get<{ id: string }>(
        "SELECT id FROM passages WHERE document_id = ? AND deleted_at IS NULL ORDER BY position LIMIT 1",
        [documentId],
      )?.id;
    const previewOf = (of: Taken): { reply: string; citations: NoteCitation[] } => {
      const raw = of.written;
      if (raw === of.previewInput && !options.previewReplyCitations) return of.previewResult;
      const result = convFiles.previewTurnReply(
        options,
        raw,
        pairing.id,
        mindId,
        of.previewCache,
        tokensOfReply,
      );
      of.previewInput = raw;
      of.previewResult = result;
      return result;
    };
    const event = (
      of: Taken,
      rest: Partial<NoteTurnEvent> & Pick<NoteTurnEvent, "state">,
    ): NoteTurnEvent => {
      const live = rest.state === "working" ? previewOf(of) : null;
      return {
        conversationId: conversation.id,
        mindId,
        turnId: of.turnId,
        pairingId: pairing.id,
        doing: activeWholeCheck(of) ?? of.doing,
        problem: null,
        reply: live ? live.reply : of.written,
        citations: live ? live.citations : [],
        checkDoc: null,
        startedAt: of.startedAt,
        applied: of.applied,
        waiting: [...of.waiting.values()],
        made: of.made,
        noteChanges: noteChangesOf(of, mindId, (id, fallback) => options.titleOf(id) || fallback),
        fresh: false,
        // Said once, at the run's first request: the later ones continue the conversation it began.
        renewed: renewed && of.turnId === turnId,
        quiet,
        model: answeredOn,
        steps: of.steps.map((step) => ({ ...step })),
        documentsFound: of.found.size,
        questions: [...waitingOn.values()].map(questionOf),
        mode,
        modeNew,
        queued: sent.map((each) => each.turnId),
        held: heldIds(conversation.id),
        askedIn: askers.get(of.turnId) ?? null,
        ...rest,
      };
    };
    const tell = (each: NoteTurnEvent) => {
      if (
        each.state === "working" &&
        current &&
        each.turnId === current.turnId &&
        each.reply.trim() !== "" &&
        each.reply !== current.lastToldReply
      ) {
        current.lastToldReply = each.reply;
        current.lastReplyToldAt = performance.now();
      }
      try {
        options.turned(each);
      } catch (error) {
        options.log.warn("agents.ownAiConversation.eventFailed", {
          error: error instanceof Error ? error.name : "unknown",
        });
      }
    };
    let pending: ReturnType<typeof setTimeout> | null = null;
    let pendingAt = Number.POSITIVE_INFINITY;
    // Once the run has ended, a call of it that finishes late, or a word, tells no window anything:
    // the turn's end is the last they hear of it.
    let over = false;
    const tellEveryMs = options.tellMs ?? TELL_EVERY_MS;
    const flushWorking = () => {
      if (pending !== null) {
        clearTimeout(pending);
        pending = null;
      }
      pendingAt = Number.POSITIVE_INFINITY;
      if (!signal.aborted && !over && current) {
        tell(event(current, { state: "working" }));
      }
    };
    const tellWorking = (delayMs?: number) => {
      if (signal.aborted || over) return;
      if (delayMs === 0) {
        flushWorking();
        return;
      }
      const delay = delayMs ?? tellEveryMs;
      const targetAt = performance.now() + delay;
      if (pending !== null && pendingAt <= targetAt) return;
      if (pending !== null) clearTimeout(pending);
      pendingAt = targetAt;
      pending = setTimeout(flushWorking, delay);
    };
    // A clock that stands still while the computer sleeps: a sleep isn't the AI gone quiet.
    let heardAt = performance.now();
    let calls = 0;
    let compacting = false;
    let quiet = false;
    const heard = () => {
      heardAt = performance.now();
      if (!quiet) return;
      quiet = false;
      tellWorking();
    };
    const quietMs = options.quietMs ?? QUIET_MS;
    const listen = () =>
      setInterval(
        () => {
          if (
            quiet ||
            over ||
            signal.aborted ||
            calls > 0 ||
            compacting ||
            waitingOn.size > 0 ||
            current?.doing?.kind === "background"
          )
            return;
          if (performance.now() - heardAt < quietMs) return;
          quiet = true;
          if (current) tell(event(current, { state: "working" }));
        },
        Math.min(1_000, quietMs / 4),
      );
    const uiLanguage = () =>
      options.language?.() === LANGUAGE_NAMES["zh-CN"] ? ("zh-CN" as const) : ("en" as const);
    /**
     * What a streamed Tool input names while the call is on its way to IncarnaMind's server:
     * read-only live preview only, never mutating `readDocIds` or `named` so a rejected call can
     * neither inflate counts nor shift later server calls (#3677, #4046).
     */
    const namedIn = (
      tool: AgentToolName,
      input: Record<string, unknown>,
    ): {
      summary: string;
      readBatch?: NoteReadBatch;
      documentIds?: readonly string[];
    } | null => {
      const one = (summary: string | null) => (summary !== null ? { summary } : null);
      if (tool === "search") return one(typeof input.query === "string" ? input.query : null);
      if (tool === "create_mind") return one(typeof input.title === "string" ? input.title : null);
      if (tool === "hand_over_file" && typeof input.path === "string") {
        return one(handedTitleOf(input.path) || null);
      }
      if (tool === "read_mind" || tool === "propose_changes") {
        return one(input.mindId === mindId ? options.titleOf(mindId) : null);
      }
      if (tool !== "read_passages" || !options.readNamed) return null;
      const passageId = [input.passageId, input.from].find((each) => typeof each === "string");
      let ref: AgentReadNamedRef | null = null;
      if (typeof passageId === "string") ref = { passageId };
      else if (typeof input.documentId === "string") ref = { documentId: input.documentId };
      else if (Array.isArray(input.documentIds)) {
        const documentIds = input.documentIds.filter(
          (id): id is string => typeof id === "string" && id !== "",
        );
        if (documentIds.length > 0) ref = { documentIds };
      } else if (typeof input.folderId === "string") {
        ref = { folderId: input.folderId };
      }
      if (!ref) return null;
      const found = options.readNamed(pairing.id, ref);
      if (!found) return null;
      const lang = uiLanguage();
      return summarizeNoteRead(found.items, found.folder, (key, params) =>
        translate(lang, key, params),
      );
    };
    const checkingDoing = (of: Taken): NoteDoing | null => {
      const p = of.turnChecks.current();
      return p ? { kind: "checking", ...p } : null;
    };
    const activeWholeCheck = (of: Taken): NoteDoing | null => {
      const p = of.wholeCheck?.pending ? of.wholeCheck.check.progress() : undefined;
      return p ? { kind: "checking", ...p } : null;
    };
    const checkThisNote = (of: Taken, start: (mindId: string) => OwnAiNoteCheck) => {
      if (of.wholeCheck) return of.wholeCheck.check;
      const check = of.checkAtSend ?? start(mindId);
      const watched = { check, pending: true };
      of.wholeCheck = watched;
      const unwatch = check.watch(() => {
        if (current === of && of.wholeCheck === watched) {
          heard();
          tellWorking();
        }
      });
      const onAbort = () => {
        unwatch();
        if (check.startedBy === "conversation" || signal.reason === USER_STOP) check.stop();
      };
      signal.addEventListener("abort", onAbort, { once: true });
      void check.result.then((outcome) => {
        watched.pending = false;
        unwatch();
        signal.removeEventListener("abort", onAbort);
        if (current === of && of.wholeCheck === watched) {
          if (outcome.kind === "complete" && outcome.end.outcome === "landed") {
            of.landedOnNote = "checked";
            if (of.activeCalls.length === 0) {
              of.doing = { kind: "landed", what: "checked" };
              tellWorking(0);
            } else {
              tellWorking();
            }
          } else {
            tellWorking();
          }
        }
      });
      return check;
    };
    const readDocCount = (of: Taken, previewDocIds?: readonly string[]): number => {
      let extra = 0;
      let seen: Set<string> | null = null;
      const addUnique = (ids: readonly string[] | undefined) => {
        if (!ids) return;
        for (const id of ids) {
          if (of.readDocIds.has(id) || seen?.has(id)) continue;
          if (!seen) seen = new Set();
          seen.add(id);
          extra += 1;
        }
      };
      for (const each of of.activeCalls) {
        if (each.tool === "read_passages") addUnique(each.documentIds);
      }
      addUnique(previewDocIds);
      return of.readDocIds.size + extra;
    };
    const keepsDoing = (of: Taken) =>
      of.doing?.kind === "background" ||
      of.doing?.kind === "compacting" ||
      (of.doing?.kind === "said" && !of.calledSince);
    const hasActiveOwn = (of: Taken) =>
      of.steps.some((each) => each.kind === "own" && each.going && each.action.kind !== "other");
    const doingCall = (
      of: Taken,
      tool: AgentToolName,
      summary: string,
      readBatch?: NoteReadBatch,
      documentIds?: readonly string[],
      preview = false,
    ) => {
      let count: number;
      if (tool === "read_passages") {
        count = readDocCount(of, preview ? documentIds : undefined);
      } else if (preview) {
        const seen = of.named.get(tool);
        count = (seen?.size ?? 0) + (summary !== "" && !seen?.has(summary) ? 1 : 0);
      } else {
        const seen = of.named.get(tool) ?? new Set<string>();
        if (summary !== "") seen.add(summary);
        of.named.set(tool, seen);
        count = seen.size;
      }
      of.calledSince = true;
      of.landedOnNote = null;
      of.doing = (CHECKING_TOOLS.has(tool) ? checkingDoing(of) : null) ?? {
        kind: "call",
        tool,
        summary,
        count,
        ...(documentIds && documentIds.length > 0 && { documentIds }),
        ...(readBatch && { readBatch }),
      };
    };
    const outcomeOf = (
      of: Taken,
      end: OwnAiEnd,
    ): Pick<NoteTurnEvent, "state" | "problem" | "limit"> =>
      end.kind === "failed"
        ? {
            // What it made or changed stays: the request is told as landed, with why it stopped (#3955).
            state: landedIn(of) ? "landed" : "failed",
            problem: end.reason === "lost-conversation" ? "failed" : PROBLEM_OF[end.reason],
            ...(end.reason === "plan-limit" && end.limit && { limit: end.limit }),
          }
        : of.readOnly && of.applied.length === 0 && of.waiting.size === 0 && of.made.length === 0
          ? { state: "failed", problem: "read-only" }
          : of.keptYours && !landedIn(of)
            ? { state: "failed", problem: "kept-yours" }
            : of.newerVersion && !landedIn(of)
              ? { state: "failed", problem: "newer-version" }
              : of.checked === false && of.landedOnNote !== "checked"
                ? { state: "failed", problem: "no-marks" }
                : { state: "landed", problem: of.filesPrepareFailed ? "files-unavailable" : null };
    /**
     * How a request its AI answered itself ended: as `outcomeOf` has it, unless the AI wrote no
     * words and changed nothing, which the User is told rather than shown an empty reply (#3897).
     */
    const answeredOf = (
      of: Taken,
      end: OwnAiEnd,
    ): Pick<NoteTurnEvent, "state" | "problem" | "limit"> => {
      // Ended early after its words (#3955): what it changed lands with why, and with nothing
      // changed it failed, its words kept, so that sending it again never writes twice.
      if (end.kind === "finished" && end.endedBy !== undefined) {
        const problem = end.endedBy === "lost-conversation" ? "failed" : PROBLEM_OF[end.endedBy];
        const limit = end.endedBy === "plan-limit" ? end.endedLimit : undefined;
        return changedNothing(of) && end.endedAtAsk !== true
          ? { state: "failed", problem, ...(limit && { limit }) }
          : { state: "landed", problem, ...(limit && { limit }) };
      }
      const outcome = outcomeOf(of, end);
      if (outcome.state === "landed" && end.kind === "finished" && end.stoppedAnswering) {
        return end.reply.trim() === "" && changedNothing(of)
          ? { state: "failed", problem: "stalled" }
          : { state: "landed", problem: "stalled" };
      }
      if (outcome.state === "landed" && end.kind === "finished" && end.backgroundStopped) {
        return changedNothing(of) && end.endedAtAsk !== true
          ? { state: "failed", problem: "background-stopped" }
          : { state: "landed", problem: "background-stopped" };
      }
      if (
        outcome.state === "landed" &&
        end.kind === "finished" &&
        end.reply.trim() === "" &&
        end.endedAtAsk !== true &&
        changedNothing(of) &&
        end.backgroundNoReply === true
      )
        return { state: "failed", problem: "background-stopped" };
      return outcome.state === "landed" &&
        end.kind === "finished" &&
        end.reply.trim() === "" &&
        end.endedAtAsk !== true &&
        changedNothing(of)
        ? { state: "failed", problem: "no-reply" }
        : outcome;
    };
    /** Ends a request of the run: its record, and every window told. */
    const close = (
      of: Taken,
      outcome: Pick<NoteTurnEvent, "state" | "problem" | "limit">,
      reply: string,
      endedAtAsk = false,
      newest?: string,
    ) => {
      trace?.finish(of.turnId, outcome.state, { ...outcome, reply });
      const checkEnds = of.turnChecks.finish(!signal.aborted && !lost, checkRunPrefix);
      if (current === of) current = null;
      if (options.lifetime.aborted) {
        of.checks.clear();
        options.log.info("agents.ownAiConversation.endedAfterClose", {
          conversationId: conversation.id,
          turnId: of.turnId,
        });
        return;
      }
      if (outcome.state === "failed" || outcome.problem !== null) {
        options.log.warn("agents.ownAiConversation.ended", {
          problem: outcome.problem ?? "failed",
        });
      }
      const liveTitle = (id: string, fallback: string) => options.titleOf(id) || fallback;
      for (const item of of.made) item.title = liveTitle(item.mindId, item.title);
      for (const [id, item] of of.waiting) {
        of.waiting.set(id, { ...item, title: liveTitle(id, item.title) });
      }
      runSteps.settle(of.steps, outcome.state === "failed" ? "failed" : "stopped");
      const runRecord = runRecordOf(of);
      const told = event(of, {
        ...outcome,
        reply,
        doing: null,
        fresh: fresh && of.turnId === turnId,
        quiet: false,
        questions: [],
        workedMs: Math.max(0, Math.round(runRecord.workedMs)),
        reading: runRecord.reading,
        ...(endedAtAsk && outcome.state === "landed" && { endedAtAsk: true }),
        ...(newest !== undefined && reply !== "" && { newest: newest.trim() }),
      });
      const sendUsage = of.usageTracked && (options.usageEnabled?.() ?? true);
      const ended = endTurn(
        { conversationId: conversation.id, mindId, pairingId: pairing.id, turnId: of.turnId },
        outcome,
        told,
        sendUsage
          ? {
              program: aiProgramOf(pairing.client),
              startedAt: of.startedAt,
              wroteNote: of.wroteNote || of.applied.length > 0 || of.waiting.size > 0,
              madeNote: of.made.length > 0,
              carriedCitations: of.wroteCitations,
            }
          : undefined,
        runRecord,
        of.waitingRequests,
        true,
        of.meetingWrite,
        of.landedOnNote === "checked",
      );
      if (of.checks.size > 0 && sendUsage && !options.lifetime.aborted) {
        const endedAt = Date.parse(options.now());
        for (const [checkedId, entry] of of.checks) {
          const settled = checkEnds.get(checkedId);
          if (settled && settled.unkept > 0) entry.verdicts.addUnkept(settled.unkept);
          options.onCheckRun?.(
            checkRunFields({
              startedBy: "conversation",
              program: aiProgramOf(pairing.client),
              outcome:
                outcome.state === "stopped"
                  ? "stopped"
                  : entry.hadReport && outcome.state === "landed"
                    ? settled?.hasRemaining
                      ? "stopped"
                      : "done"
                    : "failed",
              durationMs: endedAt - entry.startedAt,
              verdicts: entry.verdicts.summary(),
            }),
          );
        }
      }
      of.checks.clear();
      lastEnd = ended ?? told;
    };
    // Requests whose AI took a later one while a call of theirs still ran, and their ends.
    const closingLater = new Set<Taken>();
    const pendingTurnEnds = new Set<PendingTurnEnd>();
    const closeLater = (of: Taken) => {
      const end = of.closing;
      of.closing = null;
      closingLater.delete(of);
      end?.();
    };
    /**
     * Its AI took a request sent meanwhile (#3765): the one before ends with no reply of its own,
     * the reply that comes next being the later one's, and what the run does is for this one now.
     */
    const take = (id: string) => {
      const at = sent.findIndex((each) => each.turnId === id);
      if (at === -1) return;
      const before = current;
      if (before) {
        const finishingBefore = replyWriting.hasActiveOrPending(before)
          ? replyWriting.finishOnTurnEnd(
              before,
              { kind: "finished", reply: "" },
              signal.aborted || Boolean(lost),
            )
          : null;
        const end = () => {
          const syntheticEnd: OwnAiEnd = { kind: "finished", reply: "" };
          const { outcome, reply } = replyWriting.finalizeTurn(
            before,
            syntheticEnd,
            (effective, used) =>
              used ? answeredOf(before, effective) : outcomeOf(before, effective),
            () => "",
          );
          close(before, outcome, reply);
        };
        if (finishingBefore) {
          trackPendingTurnEnd(
            pendingTurnEnds,
            finishingBefore,
            () => {
              if (before.calls > 0) {
                before.closing = end;
                closingLater.add(before);
              } else end();
            },
            end,
          );
        } else if (before.calls > 0) {
          before.closing = end;
          closingLater.add(before);
        } else end();
      }
      const [taken] = sent.splice(at, 1);
      trace?.take(id);
      if (taken) {
        front.selection = null;
        front.words = taken.words;
        if (taken.fixAsk) front.fixAsk = true;
        else delete front.fixAsk;
        if (taken.purpose) front.purpose = taken.purpose;
        else delete front.purpose;
        if (noteAskPurpose.isMeetingNotesPurpose(taken.purpose)) front.meetingNotes = true;
        else delete front.meetingNotes;
        if (taken.reviseProposal) front.reviseProposal = taken.reviseProposal;
        else delete front.reviseProposal;
      }
      latest = taking(
        id,
        options.now(),
        options.usageEnabled?.() ?? true,
        newTurnChecks(),
        taken?.scope,
      );
      latest.checkAtSend = taken?.checkAtSend;
      if (taken?.purpose?.kind === "check") latest.checked = false;
      if (taken?.filesUnavailable) latest.filesPrepareFailed = true;
      current = latest;
      try {
        db.run(
          "UPDATE own_ai_turns SET outcome = 'working', updated_at = ? WHERE id = ? AND outcome = 'waiting'",
          [options.now(), id],
        );
      } catch (error) {
        options.log.warn("agents.ownAiConversation.takenNotKept", {
          error: error instanceof Error ? error.name : "unknown",
        });
      }
      tell(event(current, { state: "working" }));
    };
    /** What was sent meanwhile and never taken: the run is over, so it didn't reach its AI. */
    const unsent = (): boolean => {
      const ids = sent.splice(0).map((each) => each.turnId);
      if (ids.length === 0 || options.lifetime.aborted) return ids.length > 0;
      try {
        db.run(
          `UPDATE own_ai_turns SET outcome = 'unsent', updated_at = ?
           WHERE outcome = 'waiting' AND id IN (${ids.map(() => "?").join(", ")})`,
          [options.now(), ...ids],
        );
      } catch (error) {
        options.log.warn("agents.ownAiConversation.unsentNotKept", {
          error: error instanceof Error ? error.name : "unknown",
        });
      }
      options.changed?.(conversation.id);
      return true;
    };
    /**
     * Once the run is over (#3765), what it hands on when `goesOn` and the AI can still be reached:
     * each message sent into it that its AI never took. Otherwise none: those, and every message
     * held for the Note, can't be sent now.
     */
    let heldCleared = false;
    const carried = (goesOn: boolean) => {
      if (isDeleting(conversation.id)) return [];
      const can = goesOn && !options.lifetime.aborted && options.heldBack(pairing, mindId) === null;
      if (!can) heldCleared = heldUnsent(conversation.id);
      // One sent from a Note the program can no longer run in stays, to be kept as never sent (#4343).
      const goes = sent.filter((each) => can && options.heldBack(pairing, each.mindId) === null);
      for (const each of goes) sent.splice(sent.indexOf(each), 1);
      return goes;
    };
    /** Sends on what the run handed on, in a run begun with the first; with none, the oldest held. */
    const handOn = (next: typeof sent) => {
      if (options.lifetime.aborted || isDeleting(conversation.id)) return;
      const [first, ...rest] = next;
      if (!first) {
        nextHeld(conversation.id);
        return;
      }
      const going = running.get(conversation.id);
      let carrying = going;
      if (!carrying) {
        let firstWords: string;
        try {
          firstWords = first.fix ? fixWordsFor(pairing.id, first.mindId, first.fix) : first.words;
        } catch (error) {
          options.log.warn("agents.ownAiConversation.carriedFormatFailed", {
            turnId: first.turnId,
            error: error instanceof Error ? error.name : "unknown",
          });
          sent.unshift(...next);
          unsent();
          nextHeld(conversation.id);
          return;
        }
        db.run(
          "UPDATE own_ai_turns SET request = ?, outcome = 'working', updated_at = ? WHERE id = ? AND outcome = 'waiting'",
          [firstWords, options.now(), first.turnId],
        );
        carrying = begin({
          mindId: first.mindId,
          pairing,
          turnId: first.turnId,
          conversation: conversationById(conversation.id) ?? conversation,
          request: firstWords,
          quote: "",
          caret: "",
          selection: null,
          model: turn.model,
          ...(first.scope && { scope: first.scope }),
          ...(first.fixAsk && { fixAsk: true as const }),
          ...(first.fix !== undefined && { fix: first.fix }),
          ...(first.reviseProposal && { reviseProposal: first.reviseProposal }),
          ...(first.purpose && { purpose: first.purpose }),
          ...(first.checkAtSend && { checkAtSend: first.checkAtSend }),
        });
      }
      for (const each of going ? next : rest) carrying.live.send(each.turnId, each.words, each);
    };
    const mirroredSteps = convFiles.createMirroredStepTracker<Taken>({
      files: options.conversationFiles,
      client,
      conversationId: conversation.id,
      pairingId: pairing.id,
      ownSteps,
      noteRead: (ids) => sessions.noteRead(conversation.id, ids),
      doingCall: (of, tool, summary, documentIds) =>
        doingCall(of, tool, summary, undefined, documentIds),
      keepsDoing,
      remainingDoing: (of) => remainingDoing(of),
    });
    const replyWriting = createReplyWritingController<Taken>({
      enabled: options.conversationFiles !== undefined,
      conversationId: conversation.id,
      drafts,
      resolveTarget: (targetMindId, version) =>
        options.draftTarget?.(pairing.id, targetMindId, front, version) ?? null,
      isStopped: () => signal.aborted || over || lost !== null,
      unshared: () => lost === "access",
      isLost: () => lost !== null,
      signal,
      hasLanded: landedIn,
      keepsDoing,
      hasActiveOwn,
      tellWorking,
      t: (key, params) => translate(uiLanguage(), key, params),
      onLandError: (error) => {
        options.log.warn("agents.ownAiConversation.replyWriteFailed", {
          conversationId: conversation.id,
          error: error instanceof Error ? error.name : "unknown",
        });
      },
      onDrainTimeout: () => callStop.abort(),
    });
    let activeGrant: ConversationTurnGrant | null = null;
    const progress = (step: OwnAiProgress) => {
      if (step.kind === "said" && trace && hasNonWhitespace(step.delta ?? step.text))
        trace.current()?.firstText();
      if (step.kind === "tool" && !step.done) trace?.current()?.firstTool();
      if (step.kind === "mode") trace?.mode(step.mode);
      if (
        step.kind === "own" &&
        swallowOwnToolDescriptionRead(step, ownSteps, (of) => {
          if (of === current && !keepsDoing(of)) of.doing = remainingDoing(of);
          tellWorking();
        })
      )
        return;
      // A title in the stream is a preview. Only the program's classified event can change read scope.
      if (step.kind === "own" && step.preview) {
        if (!current || signal.aborted || over) return;
        replyWriting.onOwnProgress(current, step);
        if (mirroredSteps.handleOwn(current, step)) {
          tellWorking();
          return;
        }
        if (step.state === "dropped") {
          const entry = ownSteps.get(step.id);
          if (entry && runSteps.dropTitled(entry.of.steps, entry.step)) {
            ownSteps.delete(step.id);
            tellWorking();
          }
          return;
        }
        runSteps.titled(ownStep(current, step.id, step.action).step, step);
        tellWorking();
        return;
      }
      if (!isAllowedProgressStep(step) && !mirroredSteps.isMirroredRead(step)) {
        sessions.markUnknown(conversation.id);
      }
      if (!over && BEGUN[step.kind]) begun();
      if (signal.aborted || over) return;
      heard();
      if (step.kind === "heard" || step.kind === "outside") return;
      if (step.kind === "taken") {
        take(step.id);
        return;
      }
      if (step.kind === "answered") {
        const answered =
          step.end.kind === "finished" && grant.discoverOnlyUnlisted?.() === true
            ? ({ kind: "failed", reason: "tools-unavailable" } as const)
            : step.end;
        if (shouldRecheckOwnAiPreflight(answered)) invalidatePreflight(client);
        const closing = current;
        if (closing) {
          const finish = () => {
            const { outcome, reply } = replyWriting.finalizeTurn(
              closing,
              answered,
              (effective) => answeredOf(closing, effective),
              () => (answered.kind === "finished" ? answered.reply.trim() : ""),
            );
            close(
              closing,
              outcome,
              reply,
              answered.kind === "finished" && answered.endedAtAsk === true,
              answered.kind === "finished" ? answered.newest : undefined,
            );
          };
          if (replyWriting.hasActiveOrPending(closing)) {
            current = null;
            trackPendingTurnEnd(
              pendingTurnEnds,
              replyWriting.finishOnTurnEnd(closing, answered, signal.aborted || Boolean(lost)),
              finish,
              finish,
            );
          } else {
            finish();
          }
        }
        return;
      }
      if (step.kind === "compacting" || step.kind === "compacted") {
        compacting = step.kind === "compacting";
        if (current) {
          if (step.kind === "compacted") {
            current.compacted = true;
            current.tracker.resetOnCompaction();
          }
          current.doing = compacting ? { kind: "compacting" } : remainingDoing(current);
        }
        tellWorking();
        return;
      }
      if (step.kind === "models") {
        modelsChecked.add(client);
        const offered = step.models.filter((each) => !CONTROL.test(each.value));
        if (offered.length > 0) {
          listed.set(client, offered);
          let seen = previouslyOffered.get(client);
          if (!seen) {
            seen = new Set<string>();
            previouslyOffered.set(client, seen);
          }
          for (const each of offered) seen.add(each.value);
          dropStoredModelsForClient(client, new Set(offered.map((each) => each.value)));
        }
        return;
      }
      if (step.kind === "modeRefused") {
        // The choice before it holds again, the one the run is still in, and the menu says why.
        if ((chosenModes.get(conversation.id) ?? ownModes.get(conversation.id)) === step.mode) {
          const before = modeBefore.get(conversation.id);
          if (before === undefined) chosenModes.delete(conversation.id);
          else chosenModes.set(conversation.id, before);
        }
        refusedModes.set(conversation.id, step.reason);
        modeAnswers.get(conversation.id)?.();
        options.moded(conversation.id, mindId);
        tellWorking();
        return;
      }
      if (step.kind === "mode") {
        if (firstMode) {
          firstMode = false;
          if (startedIn === undefined) {
            ownModes.set(conversation.id, step.mode);
            lastOwnMode.set(pairing.id, step.mode);
          } else if (step.mode !== startedIn && chosenModes.get(conversation.id) === startedIn) {
            // Started in another mode than the one asked, the choice didn't hold.
            chosenModes.delete(conversation.id);
            if (step.mode === "never") {
              ownModes.set(conversation.id, step.mode);
              lastOwnMode.set(pairing.id, step.mode);
            } else {
              refusedModes.set(conversation.id, "other");
            }
          }
        } else if (step.mode === "never" && chosenModes.get(conversation.id) === "default") {
          chosenModes.delete(conversation.id);
          ownModes.set(conversation.id, step.mode);
          lastOwnMode.set(pairing.id, step.mode);
        }
        modeAnswers.get(conversation.id)?.();
        if (mode !== step.mode) {
          mode = step.mode;
          modeNew =
            mode === "asks-next-request" ||
            db.get<{ found: number }>(
              `SELECT 1 AS found FROM own_ai_turns
               WHERE conversation_id = ? AND id != ? AND mode = ? AND deleted_at IS NULL LIMIT 1`,
              [conversation.id, turnId, mode],
            ) === undefined;
          options.moded(conversation.id, mindId);
          tellWorking();
        }
        return;
      }
      if (step.kind === "model") {
        answeredOn = step.model;
        ranOn.set(conversation.id, step.model);
        recordTurnModel(db, current?.turnId ?? turn.turnId, step.model);
        activeGrant?.setModel?.(step.model);
        tellWorking();
        return;
      }
      const now = current;
      if (!now) return;
      if (step.kind === "background") {
        now.written = step.reply;
        now.doing = {
          kind: "background",
          reply: step.reply,
          command: now.steps.some(
            (each) =>
              each.kind === "own" && each.action.kind === "command" && each.action.background,
          ),
        };
        tellWorking();
        return;
      }
      if (step.kind === "own") {
        replyWriting.onOwnProgress(now, step);
        if (mirroredSteps.handleOwn(now, step)) {
          tellWorking();
          return;
        }
        if (step.state === "dropped") return;
        const entry = ownStep(now, step.id, step.action);
        const taken = entry.step;
        runSteps.classified(taken);
        if (taken.action.kind === "other" || step.action.kind !== "other") {
          taken.action = step.action;
        }
        if (step.output !== undefined) taken.output = step.output;
        if (step.state === "refused") {
          taken.by = "refused";
          delete taken.going;
          if (entry.of === now && !keepsDoing(now)) now.doing = remainingDoing(now);
        } else if (step.state === "done" || step.state === "failed") {
          runSteps.finishOwn(taken, step.state === "failed");
          if (entry.of === now && !keepsDoing(now)) now.doing = remainingDoing(now);
        } else if (entry.of === now && step.state === "going") {
          now.calledSince = true;
          // A tool it names by its own name only ("ToolSearch") says nothing to the User: keep any
          // other running work on the line, else say it works.
          now.doing =
            step.action.kind === "other"
              ? remainingDoing(now)
              : { kind: "own", action: step.action };
        }
        tellWorking();
        return;
      }
      if (step.kind === "said") {
        if (step.delta !== undefined && replyWriting.isActive(now)) {
          if (step.delta !== "") replyWriting.onSaid(now, step.text, step.delta, step.partId);
          return;
        }
        if (!hasNonWhitespace(step.text)) return;
        if (replyWriting.onSaid(now, step.text, step.delta, step.partId)) return;
        // The words of one line grow as they come; a line that doesn't start as the last did is new.
        const last = now.steps.at(-1);
        if (last?.kind === "said" && step.text.startsWith(last.text)) last.text = step.text;
        else now.steps.push({ kind: "said", text: step.text });
        const wasSaid = now.doing?.kind === "said";
        now.written = step.text;
        now.doing = { kind: "said", text: "" };
        now.calledSince = false;
        const firstVisible = now.lastToldReply === "" && previewOf(now).reply.trim() !== "";
        const wait =
          firstVisible || !wasSaid
            ? 0
            : Math.max(0, now.lastReplyToldAt + STREAM_TELL_EVERY_MS - performance.now());
        tellWorking(wait);
        return;
      } else if (step.kind === "tool") {
        // Stream tool starts and inputs preview the call before IncarnaMind's server runs it
        // (without mutating `readDocIds`, `named` or `activeCalls`); once a server call is active,
        // `calling()` / `ended()` own the line, and `done` clears any stream-only preview (#4046).
        replyWriting.onToolProgress(now, step);
        if (!isAgentTool(step.name)) return;
        if (step.done) {
          const completed = step.id
            ? runSteps.finishCall(step.id, step.failed === true)
            : undefined;
          if (
            (completed === undefined ? !step.id : now.steps === completed) &&
            !keepsDoing(now) &&
            ((now.doing?.kind === "call" && now.doing.tool === step.name) ||
              (now.doing?.kind === "writing" && now.doing.tool === step.name))
          ) {
            now.doing = remainingDoing(now);
          }
          tellWorking();
          return;
        }
        const named =
          step.input && now.activeCalls.length === 0 ? namedIn(step.name, step.input) : null;
        if (step.id) {
          const call = runSteps.streamedCall(now.steps, step.id, step.name);
          if (call.going && named) Object.assign(call, named);
          tellWorking();
        }
        if (now.activeCalls.length > 0) {
          return;
        } else if (
          step.name === "propose_changes" &&
          (hasActiveOwn(now) ||
            (now.doing?.kind === "call" && now.doing.tool !== "propose_changes"))
        ) {
          return;
        } else if (!step.input) {
          doingCall(now, step.name, "", undefined, undefined, true);
        } else {
          // While the front Note already draws a live streamed draft for this call, keep the live
          // line on "Writing the change" rather than switching mid-stream (#4046).
          if (
            step.name === "propose_changes" &&
            drafts.hasActiveFor(conversation.id, front.mindId) &&
            step.input.mindId === front.mindId
          ) {
            now.doing = { kind: "writing", tool: "propose_changes", text: "" };
          } else if (named !== null) {
            doingCall(now, step.name, named.summary, named.readBatch, named.documentIds, true);
          }
        }
      } else if (step.kind === "draft") {
        if (options.draftTarget && !signal.aborted && !over) {
          const shown = drafts.applyDelta({
            conversationId: conversation.id,
            callId: step.callId,
            mindId: step.mindId,
            ...(step.version !== undefined ? { version: step.version } : {}),
            changes: step.changes,
            resolveTarget: (targetMindId, version) =>
              options.draftTarget?.(pairing.id, targetMindId, front, version) ?? null,
          });
          if (
            shown &&
            step.mindId === front.mindId &&
            !keepsDoing(now) &&
            now.activeCalls.length === 0 &&
            !hasActiveOwn(now) &&
            !(now.doing?.kind === "call" && now.doing.tool !== "propose_changes") &&
            (now.doing?.kind !== "writing" || now.doing.tool !== "propose_changes")
          ) {
            now.doing = { kind: "writing", tool: "propose_changes", text: "" };
            tellWorking();
          }
        }
        return;
      } else if (step.kind === "draftEnd") {
        drafts.clearCall(conversation.id, step.callId);
        if (
          !keepsDoing(now) &&
          now.doing?.kind === "writing" &&
          now.doing.tool === "propose_changes" &&
          !drafts.hasActiveFor(conversation.id, front.mindId)
        ) {
          now.doing = remainingDoing(now);
          tellWorking();
        }
        return;
      } else if (step.kind === "writing") {
        if (!isAgentTool(step.tool)) return;
        if (now.activeCalls.length > 0 || hasActiveOwn(now)) return;
        if (now.doing?.kind === "call" && now.doing.tool !== step.tool) return;
        if (now.doing?.kind === "call" && now.doing.tool === step.tool && now.doing.summary !== "")
          return;
        now.doing = { kind: "writing", tool: step.tool, text: "" };
      } else if (step.kind === "quoting") {
        // Only a Document the connection reaches: the quote is its own, from what it was given.
        const document = options
          .readNamed?.(pairing.id, { passageId: step.passageId })
          ?.items[0]?.name.trim();
        if (!document) return;
        now.doing = { kind: "quoting", document };
      } else if (step.kind === "thinking") {
        runSteps.thought(now.steps, step);
        if (!keepsDoing(now)) now.doing = remainingDoing(now);
      }
      tellWorking();
    };
    const remainingDoing = (of: Taken): NoteDoing | null => {
      const runningCall = of.activeCalls.at(-1);
      if (runningCall) {
        const count =
          runningCall.tool === "read_passages"
            ? readDocCount(of)
            : (of.named.get(runningCall.tool)?.size ?? 0);
        return (
          (CHECKING_TOOLS.has(runningCall.tool) ? checkingDoing(of) : null) ??
          activeCallDoing(runningCall, count)
        );
      }
      let otherGoing = false;
      for (let index = of.steps.length - 1; index >= 0; index -= 1) {
        const step = of.steps[index];
        if (step?.kind === "libraryIndex" && step.going) return { kind: "libraryIndex" };
        if (step?.kind === "own" && step.going) {
          if (step.action.kind !== "other") return { kind: "own", action: step.action };
          otherGoing = true;
        }
      }
      if (drafts.hasActiveFor(conversation.id, front.mindId) || replyWriting.isActive(of)) {
        return { kind: "writing", tool: "propose_changes", text: "" };
      }
      return (
        checkingDoing(of) ??
        (of.landedOnNote
          ? { kind: "landed", what: of.landedOnNote }
          : otherGoing
            ? null
            : { kind: "thinking" })
      );
    };
    /** The step of the agent's own call `id`, begun now in `of` if it wasn't heard yet. */
    const ownStep = (of: Taken, id: string | null, action: NoteAction) => {
      const known = id === null ? undefined : ownSteps.get(id);
      if (known) return known;
      const step: Extract<NoteStep, { kind: "own" }> = { kind: "own", action, going: true };
      runSteps.beginTiming(step);
      const entry = { step, of };
      if (id !== null) ownSteps.set(id, entry);
      of.steps.push(step);
      return entry;
    };
    const settle = (questionId: string, answer: NoteAnswered) => {
      try {
        db.run("UPDATE own_ai_questions SET answer = ?, updated_at = ? WHERE id = ?", [
          answer,
          options.now(),
          questionId,
        ]);
      } catch (error) {
        options.log.warn("agents.ownAiConversation.questionNotKept", {
          error: error instanceof Error ? error.name : "unknown",
        });
      }
    };
    /** A question of the agent's, waiting on the User until they answer or it is taken back. */
    const ask = (asked: OwnAiAsk, withdrawn: AbortSignal) =>
      new Promise<NoteAnswer>((resolve, reject) => {
        sessions.markUnknown(conversation.id);
        if (over || signal.aborted || withdrawn.aborted) {
          reject(new Error("The run is over."));
          return;
        }
        const id = options.newId();
        const of = current ?? latest;
        const { step } = ownStep(of, asked.step, asked.action);
        try {
          const at = options.now();
          db.run(
            `INSERT INTO own_ai_questions (id, turn_id, kind, value, server, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
              id,
              of.turnId,
              asked.action.kind,
              asked.action.value,
              asked.action.server ?? null,
              at,
              at,
            ],
          );
        } catch (error) {
          options.log.warn("agents.ownAiConversation.questionNotKept", {
            error: error instanceof Error ? error.name : "unknown",
          });
        }
        const gone = () => {
          if (!waitingOn.delete(id)) return;
          if (waitingOn.size === 0 && of.askingSince !== null) {
            of.waitedMs += Math.max(0, Date.parse(options.now()) - of.askingSince);
            of.askingSince = null;
          }
          // Closing IncarnaMind leaves it open, for its next start to say it didn't run; the run
          // that waits on it still ends.
          if (!options.lifetime.aborted) {
            step.by = "stopped";
            delete step.going;
            if (current === of && !keepsDoing(of)) of.doing = remainingDoing(of);
            settle(id, "stopped");
            tellWorking();
          }
          reject(new Error("The question was taken back."));
        };
        withdrawn.addEventListener("abort", gone, { once: true });
        if (of.askingSince === null) of.askingSince = Date.parse(options.now());
        waitingOn.set(id, {
          id,
          asked,
          step,
          give(answer) {
            withdrawn.removeEventListener("abort", gone);
            waitingOn.delete(id);
            if (waitingOn.size === 0 && of.askingSince !== null) {
              of.waitedMs += Math.max(0, Date.parse(options.now()) - of.askingSince);
              of.askingSince = null;
            }
            const recorded = recordedNoteAnswer(answer, asked.options);
            step.by = recorded;
            if (recorded === "deny") {
              delete step.going;
              if (current === of && !keepsDoing(of)) of.doing = remainingDoing(of);
            } else {
              runSteps.beginTiming(step, true);
            }
            settle(id, recorded);
            heard();
            tellWorking();
            resolve(answer);
          },
        });
        heard();
        // Every window hears it at once: the User may be looking at another Note.
        tell(event(of, { state: "working" }));
      });
    turn.live.turnId = () => current?.turnId ?? null;
    turn.live.questions = () => [...waitingOn.values()].map(questionOf);
    turn.live.now = () => (over ? null : current ? event(current, { state: "working" }) : lastEnd);
    turn.live.answer = (questionId, answer) => {
      const waiting = waitingOn.get(questionId);
      if (!waiting || over || signal.aborted || !questionOf(waiting).answers.includes(answer))
        return;
      waiting.give(answer);
    };
    turn.live.send = (id, sentWords, meta = {}) => {
      const entryMindId = meta.mindId ?? mindId;
      const checkAtSend = meta.checkAtSend ?? options.checkInProgress?.(entryMindId);
      const entry: (typeof sent)[number] = {
        turnId: id,
        words: sentWords,
        mindId: entryMindId,
        ...(meta.scope && { scope: meta.scope }),
        ...(meta.fixAsk && { fixAsk: true as const }),
        ...(meta.fix !== undefined && { fix: meta.fix }),
        ...(meta.reviseProposal && { reviseProposal: meta.reviseProposal }),
        ...(meta.purpose && { purpose: meta.purpose }),
        ...(meta.meetingTemplate && { meetingTemplate: meta.meetingTemplate }),
        ...(checkAtSend && { checkAtSend }),
      };
      sent.push(entry);
      handing.flush();
      turn.live.told();
    };
    turn.live.takeBack = (id, write) => (over ? null : handing.takeBack(id, turn.live.told, write));
    // Every window hears at once of a message sent or held, while the request before still runs
    // or after it ended.
    turn.live.told = () => {
      if (over) return;
      if (current) tell(event(current, { state: "working" }));
      else if (lastEnd) {
        lastEnd = {
          ...lastEnd,
          queued: sent.map((each) => each.turnId),
          held: heldIds(conversation.id),
        };
        tell(lastEnd);
      }
    };
    turn.live.unsent = () => unsent();
    turn.live.checkDocSaved = (id, bytes) => {
      if (over || !lastEnd || lastEnd.turnId !== id) return;
      lastEnd = { ...lastEnd, checkDoc: new Uint8Array(bytes) };
    };
    turn.live.runRecord = () => {
      const of = current ?? latest;
      runSteps.settle(of.steps, "failed");
      return runRecordOf(of);
    };
    turn.live.landed = () =>
      landedSnapshotOf(
        current ?? latest,
        mindId,
        (id, fallback) => options.titleOf(id) || fallback,
      );
    turn.live.usage = () => {
      const of = current ?? latest;
      return {
        startedAt: of.startedAt,
        wroteNote: of.wroteNote || of.applied.length > 0 || of.waiting.size > 0,
        madeNote: of.made.length > 0,
        carriedCitations: of.wroteCitations,
        tracked: of.usageTracked,
      };
    };
    turn.live.clearUsage = () => {
      latest.usageTracked = false;
      latest.checks.clear();
      if (current) {
        current.usageTracked = false;
        current.checks.clear();
      }
      for (const of of closingLater) {
        of.usageTracked = false;
        of.checks.clear();
      }
    };
    // A file it hands over is taken only from the conversation's own folder (#3653).
    let folder: string | null = null;
    try {
      folder = (await options.runner?.folder?.(conversation.id)) ?? null;
    } catch (error) {
      options.log.warn("agents.ownAiConversation.folderUnknown", {
        error: error instanceof Error ? error.name : "unknown",
      });
    }
    // Local mode, a Stop or access taken back can come while the folder is looked up: then no
    // grant is made and nothing starts. From the grant to the run nothing waits.
    if (!options.lifetime.aborted) lost ??= options.heldBack(pairing, mindId);
    if (lost || signal.aborted) {
      over = true;
      callStop.abort();
      if (running.get(conversation.id)?.live === turn.live) running.delete(conversation.id);
      const next = carried(lost === null);
      unsent();
      endTurn(
        { conversationId: conversation.id, mindId, pairingId: pairing.id, turnId },
        lost ? { state: "failed", problem: lost } : { state: "stopped", problem: null },
        {},
        latest.usageTracked && (options.usageEnabled?.() ?? true)
          ? {
              program: aiProgramOf(pairing.client),
              startedAt: latest.startedAt,
              wroteNote: false,
              madeNote: false,
              carriedCitations: false,
            }
          : undefined,
      );
      handOn(next);
      return;
    }
    front.folder = folder;
    // What a call did goes to the request the run was on as the call started: the AI may take one
    // sent meanwhile before the call ends (#3765).
    const heardCall = (of: Taken, call: RunCall, started?: Extract<NoteStep, { kind: "call" }>) => {
      if (signal.aborted || over) return;
      if (
        call.tool === "check_this_note" &&
        (of.wholeCheck?.pending || runSteps.hasRecordedCall(of.steps, "check_this_note"))
      ) {
        if (started) runSteps.discardCall(of.steps, started);
        return;
      }
      if (of.checked === false && checkCameBack(call)) of.checked = true;
      if (call.outcome === "refused" && call.problem === "read-only") of.readOnly = true;
      if (call.outcome === "refused" && call.writeProblem === "keep-yours") of.keptYours = true;
      if (isNewerVersionWriteCall(call, mindId)) of.newerVersion = true;
      if (call.outcome === "done" && call.effects.some((each) => each.action === "write"))
        of.wrote = true;
      if (call.outcome === "done" && call.tool === "create_mind") {
        if ((call.documentIds?.length ?? 0) > 0) of.wroteCitations = true;
        const wrote = call.effects.find(
          (each) => each.action === "write" && each.scope.kind === "mind",
        );
        const createdId = wrote?.scope.kind === "mind" ? wrote.scope.mindId : "";
        if (createdId !== "") {
          of.made.push({ mindId: createdId, title: call.summary });
          recordNoteChange(of, { mindId: createdId, title: call.summary, created: true });
          touchNote(conversation.id, createdId, call.summary, options.now());
          options.changed?.(conversation.id);
        }
      }
      if (call.outcome === "done" && call.tool === "propose_changes") {
        of.wroteNote = true;
        if ((call.documentIds?.length ?? 0) > 0) of.wroteCitations = true;
      }
      if (
        call.outcome === "done" &&
        call.tool === "check_mind_yourself" &&
        ((call.count ?? 0) > 0 || (call.checkReport?.verdicts.length ?? 0) > 0) &&
        of.usageTracked &&
        (options.usageEnabled?.() ?? true)
      ) {
        const target = call.effects.find(({ scope }) => scope.kind === "mind")?.scope;
        const checkedId =
          call.checkReport?.mindId ??
          (target?.kind === "mind" && target.mindId !== "" ? target.mindId : null);
        if (checkedId !== null) {
          let entry = of.checks.get(checkedId);
          if (!entry) {
            entry = {
              startedAt: Date.parse(options.now()),
              verdicts: createCheckVerdictTracker(),
              hadReport: false,
            };
            of.checks.set(checkedId, entry);
          }
          if (call.checkReport) {
            entry.verdicts.record(call.checkReport.verdicts);
            if (call.checkReport.finished) {
              of.checks.delete(checkedId);
              if (!options.lifetime.aborted) {
                options.onCheckRun?.(
                  checkRunFields({
                    startedBy: "conversation",
                    program: aiProgramOf(pairing.client),
                    outcome: "done",
                    durationMs: Date.parse(options.now()) - entry.startedAt,
                    verdicts: entry.verdicts.summary(),
                  }),
                );
              }
            }
          }
        }
      }
      if (
        call.outcome === "done" &&
        call.tool === "report_check" &&
        call.checkReport &&
        of.usageTracked &&
        (options.usageEnabled?.() ?? true)
      ) {
        const { mindId: checkedId, verdicts, finished, stopped, unkept } = call.checkReport;
        let entry = of.checks.get(checkedId);
        if (!entry) {
          entry = {
            startedAt: Date.parse(of.startedAt),
            verdicts: createCheckVerdictTracker(),
            hadReport: false,
          };
          of.checks.set(checkedId, entry);
        }
        entry.hadReport = true;
        entry.verdicts.record(verdicts);
        if (finished || stopped) {
          if (unkept > 0) entry.verdicts.addUnkept(unkept);
          of.checks.delete(checkedId);
          if (!options.lifetime.aborted) {
            options.onCheckRun?.(
              checkRunFields({
                startedBy: "conversation",
                program: aiProgramOf(pairing.client),
                outcome: finished ? "done" : "stopped",
                durationMs: Date.parse(options.now()) - entry.startedAt,
                verdicts: entry.verdicts.summary(),
              }),
            );
          }
        }
      }
      if (
        call.outcome === "done" &&
        (call.tool === "publish_canvas" || call.tool === "update_canvas") &&
        call.canvasId
      ) {
        options.outputs?.recordTargetOutput({
          kind: "canvas",
          targetId: call.canvasId,
          versionNumber: call.canvasVersion ?? null,
          title: call.summary,
          pairingId: pairing.id,
          agent: pairing.name,
          model: answeredOn ?? turn.model ?? null,
          conversationId: conversation.id,
          turnId: of.turnId,
        });
      }
      if (
        call.outcome === "done" &&
        (call.tool === "save_as_word" || call.tool === "hand_over_file") &&
        call.fileId
      ) {
        options.outputs?.recordTargetOutput({
          kind: call.tool === "save_as_word" ? "word" : "file",
          targetId: call.fileId,
          versionNumber: call.fileVersion ?? call.handed?.version ?? null,
          title: call.handed?.title ?? call.summary,
          pairingId: pairing.id,
          agent: pairing.name,
          model: answeredOn ?? turn.model ?? null,
          conversationId: conversation.id,
          turnId: of.turnId,
          savedPath: call.saved?.path ?? null,
        });
      }
      if (call.outcome === "done" && call.tool === "propose_changes") {
        for (const { scope } of call.effects) {
          if (scope.kind !== "mind") continue;
          if (call.count) {
            let addedWaiting = call.count;
            if (call.changeRequest) of.waitingRequests.add(call.changeRequest);
            if (call.heldRequests) {
              for (const held of call.heldRequests) {
                if (!of.waitingRequests.has(held.request)) {
                  of.waitingRequests.add(held.request);
                  addedWaiting += held.count;
                }
              }
            }
            const was = of.waiting.get(scope.mindId);
            of.waiting.set(scope.mindId, {
              mindId: scope.mindId,
              title: call.summary,
              count: (was?.count ?? 0) + addedWaiting,
            });
            if (scope.mindId !== mindId) {
              touchNote(conversation.id, scope.mindId, call.summary, options.now());
              options.changed?.(conversation.id);
            }
            recordNoteChange(of, {
              mindId: scope.mindId,
              title: call.summary,
              ...(call.changeRequest && { request: call.changeRequest }),
              waiting: addedWaiting,
              ...(call.blockIds && { blockIds: call.blockIds }),
            });
          } else if (call.changeCounts) {
            if (scope.mindId === mindId) {
              delete of.checkAtSend;
              delete of.wholeCheck;
            } else {
              touchNote(conversation.id, scope.mindId, call.summary, options.now());
              options.changed?.(conversation.id);
            }
            recordNoteChange(of, {
              mindId: scope.mindId,
              title: call.summary,
              ...(call.changeRequest && { request: call.changeRequest }),
              counts: call.changeCounts,
              ...(call.changeFilled && { filled: true as const }),
              ...(call.blockIds && { blockIds: call.blockIds }),
            });
          }
        }
      }
      const ids = call.documentIds ?? [];
      const uniqueIds = [...new Set(ids)];
      if (call.tool === "read_passages") {
        if (call.outcome === "done") {
          for (const id of uniqueIds) of.readDocIds.add(id);
        }
      } else if (call.summary !== "") {
        const seen = of.named.get(call.tool) ?? new Set<string>();
        seen.add(call.summary);
        of.named.set(call.tool, seen);
      }
      of.calledSince = true;
      if (call.outcome === "done" && (call.tool === "search" || call.tool === "read_passages")) {
        for (const id of uniqueIds) of.found.add(id);
      }
      const read =
        call.tool === "read_passages" &&
        call.outcome === "done" &&
        !call.readBatch &&
        uniqueIds.length === 1
          ? uniqueIds[0]
          : undefined;
      const mind = call.effects.find(({ scope }) => scope.kind === "mind")?.scope;
      const other = mind?.kind === "mind" && mind.mindId !== mindId ? mind.mindId : undefined;
      if (call.outcome === "done") {
        if (call.reads && call.reads.length > 0) {
          for (const readItem of call.reads) of.tracker.recordRead(readItem);
        }
        if (call.declared) of.tracker.recordDeclared(call.declared);
        if (call.tool === "search") {
          of.tracker.recordSearchCall(uniqueIds);
        } else if (call.tool === "list_minds") {
          if (call.touchedDocuments) of.tracker.recordListedDocuments();
        } else if (
          call.tool === "read_passages" ||
          call.tool === "read_deck" ||
          call.tool === "cite" ||
          call.tool === "check_citations" ||
          call.tool === "show_citation" ||
          (call.tool === "run_analysis" && call.touchedDocuments)
        ) {
          of.tracker.recordDocumentTool();
        } else if (
          call.tool === "read_mind" ||
          call.tool === "propose_changes" ||
          call.tool === "create_mind" ||
          call.tool === "check_mind" ||
          call.tool === "check_mind_yourself" ||
          call.tool === "report_check" ||
          call.tool === "publish_canvas" ||
          call.tool === "update_canvas"
        ) {
          of.tracker.recordNoteTool(
            other !== undefined || call.tool === "publish_canvas" || call.tool === "update_canvas",
          );
        }
      }
      if (read) {
        const priorRead = of.readOf.get(read) ?? 0;
        const sofar = priorRead + (call.count ?? 0);
        of.readOf.set(read, sofar);
        const total = passagesIn(read);
        const part = total > 0 && sofar < total ? Math.round((sofar / total) * 100) : undefined;
        const step: Extract<NoteStep, { kind: "call" }> = {
          kind: "call",
          tool: call.tool,
          summary: call.summary,
          documentId: read,
          ...(typeof call.durationMs === "number" && { durationMs: call.durationMs }),
          ...(part !== undefined && { part }),
          ...(part !== undefined && call.readCursor?.next && { next: call.readCursor.next }),
        };
        const row = runSteps.recordedCall(of.steps, step, started);
        of.unconfirmedReads.push({
          step: row,
          documentId: read,
          priorRead,
          total,
          ...(call.readCursor?.restart !== undefined && {
            continuation: call.readCursor.restart,
          }),
        });
      } else if (call.tool === "start_writing" && call.outcome === "done") {
        if (started) {
          const at = of.steps.indexOf(started);
          if (at >= 0) of.steps.splice(at, 1);
        }
      } else {
        const step: Extract<NoteStep, { kind: "call" }> = {
          kind: "call",
          tool: call.tool,
          summary: call.summary,
          done: call.outcome === "done",
          ...(typeof call.durationMs === "number" && { durationMs: call.durationMs }),
          ...(call.writeProblem && { writeProblem: call.writeProblem }),
          ...(call.tool === "read_passages" &&
            call.outcome === "done" && { documentIds: uniqueIds }),
          ...(call.readBatch && { readBatch: call.readBatch }),
          ...(other && call.outcome === "done" && { mindId: other }),
          ...(other && call.tool === "propose_changes" && call.count && { waiting: call.count }),
          ...(other &&
            call.tool === "propose_changes" &&
            call.changeRequest && { requests: [call.changeRequest] }),
          ...(other &&
            call.tool === "propose_changes" &&
            call.blockIds &&
            call.blockIds.length > 0 && { blockIds: call.blockIds }),
          ...(call.saved && call.outcome === "done" && { file: call.saved }),
          ...(call.handed && call.outcome === "done" && { handed: call.handed }),
          ...(call.canvasId && call.outcome === "done" && { canvasId: call.canvasId }),
          ...(call.canvasVersion &&
            call.outcome === "done" && { canvasVersion: call.canvasVersion }),
          ...(call.fileId && call.outcome === "done" && { fileId: call.fileId }),
          ...(call.fileVersion && call.outcome === "done" && { fileVersion: call.fileVersion }),
        };
        const row = runSteps.recordedCall(of.steps, step, started);
        if (call.tool === "read_passages" && call.outcome === "done") {
          of.unconfirmedReads.push({
            step: row,
            priorRead: 0,
            total: 0,
            ...(call.readCursor?.restart !== undefined && {
              continuation: call.readCursor.restart,
            }),
          });
        }
      }
      const targetMindId = mind?.kind === "mind" ? mind.mindId : null;
      if (applyCallLandedUpdate(of, call, targetMindId, mindId) && current === of) {
        if (pending !== null) {
          clearTimeout(pending);
          pending = null;
        }
        tell(event(of, { state: "working" }));
      } else {
        tellWorking();
      }
    };
    let { session_id: sessionId } = conversation;
    const renewId = () => {
      sessionId = options.newId();
      db.run("UPDATE own_ai_conversations SET session_id = ?, updated_at = ? WHERE id = ?", [
        sessionId,
        options.now(),
        conversation.id,
      ]);
    };
    if (unbegun) renewId();
    const hadEarlier = hasEarlierTurns(conversation.id, turnId);
    const willResume = !unbegun && hadEarlier;
    sessions.begin(conversation.id, hadEarlier || renewed);
    // Only this run's own calls and changes: another run of the connection, or the User's own
    // session of it, tells nothing here.
    const hears: ConversationHears = {
      ...(trace && { requestTrace: trace.current }),
      checkRunPrefix,
      calling: (tool, starting) => {
        const taken =
          (tool === "propose_changes" ? replyWriting.activeLandingTurn() : null) ?? current;
        const of = taken ?? latest;
        const startCheck = options.checkThisNote;
        const active: ActiveCall = {
          tool,
          summary: starting?.summary ?? "",
          ...(starting?.readBatch && { readBatch: starting.readBatch }),
          ...(starting?.documentIds && { documentIds: starting.documentIds }),
        };
        const started = runSteps.startedCall(of.steps, tool);
        Object.assign(started, active);
        calls += 1;
        of.calls += 1;
        of.activeCalls.push(active);
        heard();
        doingCall(of, tool, active.summary, active.readBatch, active.documentIds);
        tellWorking();
        return {
          own: of.own,
          // Applied in the Note while a request works on it: never between one's end and the next.
          asked: (change) => {
            of.applied.push(change);
            recordNoteChange(of, {
              mindId: change.mindId,
              title: options.titleOf(change.mindId),
              request: change.request,
              counts: {
                changed: change.changed,
                added: change.added,
                removed: change.removed ?? 0,
                tables: change.tables,
                tablesRemoved: change.tablesRemoved ?? 0,
              },
              ...(change.filled && { filled: true as const }),
              ...(change.blockIds && { blockIds: change.blockIds }),
            });
          },
          stopped: () => signal.aborted || over,
          signal: callSignal,
          unshared: () => lost === "access",
          ...(taken && startCheck && { checkThisNote: () => checkThisNote(taken, startCheck) }),
          applies: () => !windowless.has(of.turnId),
          checkShare: (targetMindId, create) => of.turnChecks.share(targetMindId, create),
          peekShare: (targetMindId) => of.turnChecks.peekShare(targetMindId),
          checkNumbering: (targetMindId) => of.turnChecks.numbering(targetMindId),
          onShareTask: (targetMindId, task) => of.turnChecks.claim(targetMindId, task),
          onCheckRepeated: (targetMindId, detail) => of.turnChecks.repeated(targetMindId, detail),
          landingDraft: (targetMindId, requestId, callId) => {
            drafts.landing(conversation.id, targetMindId, requestId, callId);
          },
          clearDraft: (targetMindId, callId) => {
            drafts.clearForCall(conversation.id, targetMindId, callId);
          },
          meetingWrite: (info) =>
            noteAskPurpose.recordMeetingWrite(db, options.onMeetingNotesTurnEnd, turn, of, info),
          coverageStatus: () => coverageStatusOf(of),
          analysisPhase: analysisPhaseHandler(tool, active, started, () => {
            if (!signal.aborted && !over && current === of && !keepsDoing(of)) {
              of.doing = remainingDoing(of);
              tellWorking(0);
            }
          }),
          called: (call) => heardCall(of, call, started),
          ended: () => {
            if (!signal.aborted) delete started.going;
            calls -= 1;
            of.calls -= 1;
            const at = of.activeCalls.lastIndexOf(active);
            if (at >= 0) of.activeCalls.splice(at, 1);
            heard();
            if (of.calls === 0) closeLater(of);
            // Its result goes back to the AI, which works on its next step: the line never names
            // as going on a call that has ended, and restores any sibling call still running.
            if (current === of && !keepsDoing(of)) {
              of.doing = remainingDoing(of);
              tellWorking();
            }
          },
        };
      },
      called: (call) => heardCall(current ?? latest, call),
      noteDocumentsRead: (ids) => sessions.noteRead(conversation.id, ids),
      markReadsUnknown: () => sessions.markUnknown(conversation.id),
      sessionReads: () => sessions.reads(conversation.id),
      preloadChecks: () =>
        buildPreloadChecks(
          (current ?? latest).turnChecks,
          () => signal.aborted || over,
          callSignal,
          () => lost === "access",
        ),
      ...convFiles.filesTurnHears(filesHooks, conversation.id),
      ...replyWriting.hearsFor(() => current ?? latest),
      ...(turn.narrow && { narrow: turn.narrow }),
    };
    const sealedCheck = isSealedCheckClient(client);
    const { entry: warmEntry, retiring: retiringWarm } = acquireWarmLease(
      pairing.id,
      client,
      conversation.id,
      mindId,
    );
    const leaseKey = warmEntry?.lease.id;
    const grant = warmEntry
      ? {
          launch: warmEntry.lease.launch,
          ...warmEntry.lease.beginTurn(front, hears),
        }
      : options.conversationGrant(pairing.id, front, hears);
    activeGrant = grant;
    grant.setModel?.(answeredOn ?? null);
    // Unbind warm MCP authority the moment Stop fires, not only after the graceful stop window ends.
    const onStopUnbind = () => {
      void grant.end().catch(() => undefined);
    };
    if (warmEntry !== null) {
      if (signal.aborted) onStopUnbind();
      else signal.addEventListener("abort", onStopUnbind, { once: true });
    }
    // Every window hears it started: one that sends another meanwhile sends it into this run.
    if (current) tell(event(current, { state: "working" }));
    const offReach = options.onReachChange(() => {
      if (!options.lifetime.aborted) lost ??= options.heldBack(pairing, mindId);
      if (lost) {
        stop.abort();
        return;
      }
      if (current && current.written.trim() !== "") tellWorking(0);
    });
    // Each run is given what waits to be taken: a run begun anew after a lost conversation too.
    const meanwhile = handing.begin;
    // The mode a run starts in, the one the input shows, and how it hears one chosen as it runs.
    const modesFor = (start: string | undefined) => {
      startedIn = start;
      firstMode = true;
      return {
        ...(start !== undefined && { start }),
        hear(listener: (mode: string, restore?: boolean) => void) {
          modeHears.set(conversation.id, listener);
          // One chosen in its first moments, before it could hear it, is told now: the User's own
          // setting too, for a run started in a mode chosen before.
          const chosen = chosenModes.get(conversation.id);
          const restoring = chosen === undefined && start !== undefined;
          const wanted = chosen ?? (restoring ? ownModes.get(conversation.id) : undefined);
          if (
            (restoring && (wanted !== undefined || client !== "claude-code")) ||
            (wanted !== undefined && wanted !== (mode ?? start))
          ) {
            modeBefore.set(conversation.id, start);
            listener(wanted ?? "", restoring);
          }
          return () => {
            if (modeHears.get(conversation.id) === listener) {
              modeHears.delete(conversation.id);
              modeAnswers.get(conversation.id)?.();
            }
          };
        },
      };
    };
    const isMeetingNotes = noteAskPurpose.isMeetingNotesPurpose(turn.purpose);
    let preloadedCheckTask: string | undefined;
    let checkPreloadAttempted = false;
    let preloadedMeetingTranscript: string | undefined;
    let transcriptPreloadAttempted = false;
    let resolvedMeetingTemplate: OwnAiLiveMeeting["template"] | undefined;
    /** `only`: what goes in it, else what was prepared that the program takes whole. */
    const promptForTurn = (resume: boolean, recordDelivery = false, only?: RequestPreloads) => {
      const wordsNow = syncFixRequest(turnId, turn.request, turn.fix, pairing.id, mindId);
      turn.request = wordsNow;
      const live = withMeetingTemplate(
        options.liveMeeting?.(mindId, isMeetingNotes) ?? null,
        resolvedMeetingTemplate,
      );
      const ok = !resume && !fallbackPartBound.has(conversation.id);
      const s = resolvePromptScope(options, pairing.id, mindId, grant, ok, !filesHooks);
      const requestWith = (preloads: RequestPreloads, record?: boolean) => {
        const meeting = attachDeliveredMeetingTranscript(
          live,
          preloads.transcript ? preloadedMeetingTranscript : undefined,
          grant.deliverPreloadedMeetingTranscript,
          record === true,
          current ?? latest,
        );
        const prompt = convFiles.conversationPrompt(
          options.conversationFiles,
          options.titleOf(mindId),
          mindId,
          wordsNow,
          turn.reviseProposal ? "" : turn.quote,
          turn.caret,
          meeting,
          options.language?.() ?? null,
          options.checksWritten?.() ?? false,
          s.folderParts,
          options.noteEmpty?.(mindId) ?? false,
          sealedCheck,
          preloads.offer
            ? checkTaskAtDelivery(preloadedCheckTask, grant.deliverPreloadedCheckTask, record)
            : undefined,
          s.searchScope,
          turnFiles.opts(),
        );
        return { meeting, prompt };
      };
      const ready = { transcript: !!preloadedMeetingTranscript, offer: !!preloadedCheckTask };
      const sent = fittingRequest(
        client,
        turnFiles.instructions(),
        ready,
        requestWith,
        recordDelivery,
        only,
      );
      notePromptDisclosures(conversation.id, sent.meeting, s.disclosureParts);
      return sent.prompt;
    };
    const runOnce = async (resume: boolean, sid: string) => {
      if (signal.aborted) {
        return { kind: "failed" as const, reason: "other" as const };
      }
      if (resolvedMeetingTemplate === undefined && isMeetingNotes) {
        resolvedMeetingTemplate =
          (turn.purpose && (await options.meetingTemplate?.(mindId, turn.purpose))) ?? null;
        if (signal.aborted) return { kind: "failed" as const, reason: "other" as const };
      }
      if (!transcriptPreloadAttempted) {
        transcriptPreloadAttempted = true;
        preloadedMeetingTranscript = await prepareMeetingTranscriptForTurn(
          turn,
          isMeetingNotes,
          () => options.liveMeeting?.(mindId, true) ?? null,
          grant.prepareMeetingTranscript,
        );
        if (signal.aborted) return { kind: "failed" as const, reason: "other" as const };
      }
      await turnFiles.prepare(mindId, turn.scope, () => {
        latest.filesPrepareFailed = true;
      });
      if (signal.aborted) return { kind: "failed" as const, reason: "other" as const };
      if (
        !checkPreloadAttempted &&
        !sealedCheck &&
        turn.quote === "" &&
        !turn.reviseProposal &&
        !(options.noteEmpty?.(mindId) ?? false) &&
        (Boolean(turn.narrow) ||
          turn.purpose?.kind === "check" ||
          looksLikeWholeNoteCheck(turn.request))
      ) {
        checkPreloadAttempted = true;
        const prepared = await grant.prepareCheckTask?.(
          turn.purpose?.kind === "check" && turn.purpose.again === true,
        );
        if (signal.aborted) return { kind: "failed" as const, reason: "other" as const };
        if (prepared) preloadedCheckTask = prepared;
      }
      const wantModels = !modelsChecked.has(client);
      const toolsFailedController = new AbortController();
      let toolsFailedMidRun = false;
      const stopToolsWatch = grant.onToolsUnavailable?.(() => {
        toolsFailedMidRun = true;
        toolsFailedController.abort();
      });
      const runSignal = stopToolsWatch
        ? AbortSignal.any([signal, toolsFailedController.signal])
        : signal;
      return options.runner
        ? options.runner
            .run({
              client,
              server: grant.launch,
              ...(leaseKey !== undefined && { leaseKey }),
              ...(grant.waitForToolsListed && { waitForToolsListed: grant.waitForToolsListed }),
              ...(grant.toolsAlive && { toolsAlive: grant.toolsAlive }),
              tools: "all",
              ...(options.conversationFiles && { conversationFiles: true }),
              own: { ask: trace ? traceQuestion(trace, ask) : ask, meanwhile },
              ...(trace && { trace }),
              instructions: turnFiles.instructions(),
              prompt: promptForTurn(resume, false),
              buildPrompt: () => promptForTurn(resume, false),
              ...((turn.fix !== undefined ||
                preloadedCheckTask !== undefined ||
                preloadedMeetingTranscript !== undefined) && {
                deliverPrompt: deliveryOf((record, only) => promptForTurn(resume, record, only)),
              }),
              onProgramVersion: (reported) =>
                grant.setProgramVersion?.(fallbackPartBound.has(conversation.id) ? null : reported),
              onPartDelivery: (verified) =>
                grant.setPartDelivery?.(!fallbackPartBound.has(conversation.id) && verified),
              onDeliverySettled: () => {
                (current ?? latest)?.unconfirmedReads.splice(0);
              },
              onOutputTruncated: (keptFraction) => {
                fallbackPartBound.add(conversation.id);
                grant.setProgramVersion?.(null);
                grant.setPartDelivery?.(false);
                sessions.markUnknown(conversation.id);
                current?.tracker.markOutputTruncated();
                const of = current ?? latest;
                if (!of) return;
                const cut = of.unconfirmedReads.splice(0);
                const rewound = new Set<string>();
                for (const entry of cut) {
                  if (entry.documentId !== undefined && !rewound.has(entry.documentId)) {
                    rewound.add(entry.documentId);
                    if (entry.priorRead > 0) of.readOf.set(entry.documentId, entry.priorRead);
                    else of.readOf.delete(entry.documentId);
                  }
                  const keptPct =
                    keptFraction !== undefined && keptFraction > 0 && keptFraction < 1
                      ? Math.max(1, Math.min(99, Math.round(keptFraction * 100)))
                      : undefined;
                  const existing =
                    entry.step.part !== undefined && entry.step.part > 0 && entry.step.part < 100
                      ? entry.step.part
                      : undefined;
                  entry.step.part =
                    keptPct !== undefined
                      ? existing !== undefined
                        ? Math.min(existing, keptPct)
                        : keptPct
                      : existing !== undefined
                        ? existing
                        : entry.total > 1 && entry.priorRead > 0
                          ? Math.max(
                              1,
                              Math.min(99, Math.round((entry.priorRead / entry.total) * 100)),
                            )
                          : 1;
                  const next =
                    entry.continuation ??
                    entry.step.next ??
                    (entry.documentId ? firstPassageOf(entry.documentId) : undefined);
                  if (next !== undefined) entry.step.next = next;
                }
                if (cut.length === 0) of.readOf.clear();
                if (current === of && !signal.aborted && !over) {
                  if (pending !== null) {
                    clearTimeout(pending);
                    pending = null;
                  }
                  tell(event(of, { state: "working" }));
                }
              },
              conversation: { key: conversation.id, sessionId: sid, resume },
              ...(turn.model !== undefined && { model: turn.model }),
              ...(options.runner?.choosesModes(client) && {
                modes: modesFor(chosenModes.get(conversation.id)),
              }),
              ...(wantModels && { listModels: true }),
              progress,
              signal: runSignal,
            })
            .then((result) => {
              if (
                !signal.aborted &&
                (toolsFailedMidRun ||
                  (result.kind === "finished" && grant.discoverOnlyUnlisted?.() === true))
              ) {
                return { kind: "failed" as const, reason: "tools-unavailable" as const };
              }
              if (result.kind === "finished" && wantModels) {
                modelsChecked.add(client);
              }
              if (!signal.aborted && shouldRecheckOwnAiPreflight(result)) {
                invalidatePreflight(client);
              }
              return result;
            })
            .catch((error: unknown) => {
              if (!signal.aborted && toolsFailedMidRun) {
                return { kind: "failed" as const, reason: "tools-unavailable" as const };
              }
              trace?.current()?.record("error", traceError(error));
              if (!signal.aborted) {
                invalidatePreflight(client);
                options.log.warn("agents.ownAiConversation.runFailed", {
                  error: error instanceof Error ? error.name : "unknown",
                });
              }
              return { kind: "failed" as const, reason: "other" as const };
            })
            .finally(() => {
              stopToolsWatch?.();
              handing.end();
            })
        : Promise.resolve({ kind: "failed" as const, reason: "other" as const });
    };

    let end: OwnAiEnd | undefined;
    let listening: ReturnType<typeof setInterval> | undefined;
    try {
      listening = listen();
      if (retiringWarm && !signal.aborted) await waitOrAbort(retiringWarm, signal);
      if (!signal.aborted) {
        end = await runOnce(willResume, sessionId);
        if (end.kind === "finished" && !signal.aborted) begun();
        if (end.kind === "failed" && end.reason === "lost-conversation" && !signal.aborted) {
          // Claude Code's own sweep, or the User, removed it: a new one starts, under a new id.
          replyWriting.discardAll();
          drafts.clearConversation(conversation.id);
          fresh = true;
          sessionStartTurnId = turnId;
          if (current) {
            current.compacted = true;
            current.tracker.resetOnCompaction();
          }
          sessions.restart(conversation.id);
          renewId();
          end = await runOnce(false, sessionId);
        }
        if (current && end) {
          void replyWriting.finishOnTurnEnd(current, end, signal.aborted || Boolean(lost));
        }
      }
    } finally {
      if (!signal.aborted && !lost) {
        try {
          if (!(await replyWriting.drainPending(pendingTurnEnds, signal))) {
            options.log.warn("agents.ownAiConversation.replyDrainTimedOut", {
              conversationId: conversation.id,
            });
          }
        } catch (error) {
          options.log.warn("agents.ownAiConversation.replyDrainFailed", {
            conversationId: conversation.id,
            error: error instanceof Error ? error.name : "unknown",
          });
        }
      } else {
        await replyWriting.cancelInFlight();
      }
      if (!signal.aborted && !lost && current && current.lastToldReply === "") {
        try {
          if (previewOf(current).reply.trim() !== "") flushWorking();
        } catch (error) {
          options.log.warn("agents.ownAiConversation.finalPreviewFailed", {
            conversationId: conversation.id,
            turnId: current.turnId,
            error: error instanceof Error ? error.name : "unknown",
          });
        }
      }
      over = true;
      drafts.clearConversation(conversation.id);
      callStop.abort();
      signal.removeEventListener("abort", onStopUnbind);
      clearInterval(listening);
      offReach();
      if (pending !== null) clearTimeout(pending);
      pending = null;
      try {
        await grant.end();
      } catch (error) {
        options.log.warn("agents.ownAiConversation.grantEndFailed", {
          error: error instanceof Error ? error.name : "unknown",
        });
      }
      if (warmEntry !== null) {
        warmEntry.inUse = false;
        const runnerRetainedWarm =
          options.runner?.hasWarm?.(client, conversation.id, warmEntry.lease.id) === true;
        const keepWarm =
          !lost &&
          !options.lifetime.aborted &&
          options.heldBack(pairing, mindId) === null &&
          warmLeases.get(warmEntry.key) === warmEntry &&
          ((end !== undefined &&
            end.kind === "finished" &&
            !signal.aborted &&
            !end.backgroundStopped &&
            !end.endedAtAsk &&
            (options.runner?.hasWarm === undefined || runnerRetainedWarm)) ||
            (stop.signal.aborted && runnerRetainedWarm));
        if (keepWarm) {
          scheduleLeaseIdle(warmEntry);
        } else {
          await closeLeaseEntry(warmEntry);
          if (!(retiringWarm && end === undefined)) {
            await options.runner?.closeWarm?.(client, conversation.id)?.catch(() => undefined);
          }
        }
      }
      if (running.get(conversation.id)?.live === turn.live) running.delete(conversation.id);
      // A call that never ended keeps no request from its end.
      for (const of of closingLater) closeLater(of);
      current?.turnChecks.finish(!signal.aborted && !lost, checkRunPrefix);
    }
    const finalEnd = end ?? { kind: "failed" as const, reason: "other" as const };
    // A message sent into the run that its AI never took isn't refused once the reply ends or the
    // User stops it: the next run begins with it (#3765). Failed or held back, it stays never sent.
    const next = carried(
      !lost &&
        (finalEnd.kind === "finished" ||
          stop.signal.aborted ||
          (finalEnd.kind === "failed" && finalEnd.handOnQueued === true && !signal.aborted)),
    );
    // What its AI never took is kept as such before the last end is told: every window reads the
    // conversation again on that.
    const neverTaken = unsent();
    if (current) {
      const finishedTurn = current;
      const { outcome, reply } = replyWriting.finalizeTurn(finishedTurn, finalEnd, (effective) =>
        lost
          ? ({ state: "failed", problem: lost } as const)
          : signal.aborted && !(finalEnd.kind === "finished" && finalEnd.backgroundStopped)
            ? ({ state: "stopped", problem: null } as const)
            : answeredOf(finishedTurn, effective),
      );
      close(
        finishedTurn,
        outcome,
        reply,
        !lost && !signal.aborted && finalEnd.kind === "finished" && finalEnd.endedAtAsk === true,
        finalEnd.kind === "finished" ? finalEnd.newest : undefined,
      );
    } else if (
      (neverTaken || next.length > 0 || heldCleared) &&
      lastEnd &&
      !options.lifetime.aborted
    ) {
      tell({ ...lastEnd, queued: [], held: heldIds(conversation.id) });
    }
    trace?.close(signal.aborted ? "stopped" : finalEnd.kind, finalEnd);
    handOn(next);
  }

  const hydrateTurns = (
    rows: readonly TurnRow[],
    pairingIdByConversation: ReadonlyMap<string, string>,
  ): NoteTurn[] => {
    if (rows.length === 0) return [];
    const statusOf = options.noteStatus();
    const turnIds = rows.map((row) => row.id);
    const closed = new Map<string, NoteAction[]>();
    for (const each of db.all<{
      turn_id: string;
      kind: NoteAction["kind"];
      value: string;
      server: string | null;
    }>(
      `SELECT q.turn_id, q.kind, q.value, q.server FROM own_ai_questions q
       WHERE q.turn_id IN (${turnIds.map(() => "?").join(", ")})
         AND q.answer = 'closed' AND q.deleted_at IS NULL
       ORDER BY q.created_at, q.rowid`,
      turnIds,
    )) {
      const action: NoteAction = {
        kind: each.kind,
        value: each.value,
        ...(each.server !== null && { server: each.server }),
      };
      closed.set(each.turn_id, [...(closed.get(each.turn_id) ?? []), action]);
    }
    // One look at every token per (pairing, originating Note), so turns asked on an example Note
    // hydrate with that Note's example lending while other Notes stay strictly within pairing scope.
    const foundByScope = new Map<string, Map<string, NoteCitation>>();
    const scopeKey = (pairingId: string, mindId: string) => `${pairingId}\0${mindId}`;
    const groups = new Map<string, { pairingId: string; mindId: string; rows: TurnRow[] }>();
    for (const row of rows) {
      const pairingId = pairingIdByConversation.get(row.conversation_id) ?? "";
      const key = scopeKey(pairingId, row.mind_id);
      let group = groups.get(key);
      if (!group) {
        group = { pairingId, mindId: row.mind_id, rows: [] };
        groups.set(key, group);
      }
      group.rows.push(row);
    }
    for (const [key, group] of groups) {
      const stored = new Map<string, NoteCitation>();
      for (const row of group.rows) {
        for (const each of parseReplyCitations(row.reply_citations, options.log)) {
          stored.set(each.token, each);
        }
      }
      const tokens = [...new Set(group.rows.flatMap((row) => tokensOfReply(row.reply)))];
      foundByScope.set(
        key,
        new Map(
          options
            .citationsOf(
              group.pairingId,
              tokens,
              stored.size > 0 ? stored : undefined,
              group.mindId || undefined,
            )
            .map((cited) => [cited.token, cited]),
        ),
      );
    }
    const holding = new Set<string>();
    for (const row of rows) {
      if (row.outcome !== "waiting") continue;
      for (const each of held.get(row.conversation_id) ?? []) holding.add(each.turnId);
    }
    const parsedByTurn = new Map<string, NoteTurnChange[]>();
    const legacyRowsByConv = new Map<string, TurnRow[]>();
    const isFinished = (outcome: NoteTurn["outcome"]) =>
      outcome === "landed" || outcome === "stopped" || outcome === "failed";
    for (const row of rows) {
      const parsed = parseNoteChanges(row.note_changes, options.log);
      parsedByTurn.set(row.id, parsed);
      if (parsed.length === 0 && isFinished(row.outcome)) {
        const list = legacyRowsByConv.get(row.conversation_id) ?? [];
        list.push(row);
        legacyRowsByConv.set(row.conversation_id, list);
      }
    }
    // Pre-migration-178 turns recorded no proposal request ids: only a single-turn conversation can
    // tie other Notes in own_ai_conversation_notes to that turn, with name and Open and no count.
    const derivedByTurn = new Map<string, NoteTurnChange[]>();
    if (legacyRowsByConv.size > 0) {
      const candidateConvIds = [...legacyRowsByConv.entries()]
        .filter(([, turns]) => turns.length === 1)
        .map(([convId]) => convId);
      if (candidateConvIds.length > 0) {
        const singleTurnConvs = new Set<string>();
        for (const row of db.all<{ conversation_id: string; count: number }>(
          `SELECT conversation_id, COUNT(*) AS count
           FROM own_ai_turns
           WHERE conversation_id IN (${candidateConvIds.map(() => "?").join(", ")})
             AND deleted_at IS NULL
           GROUP BY conversation_id`,
          candidateConvIds,
        )) {
          if (row.count === 1) singleTurnConvs.add(row.conversation_id);
        }
        if (singleTurnConvs.size > 0) {
          const singleIds = [...singleTurnConvs];
          for (const each of db.all<{
            conversation_id: string;
            mind_id: string;
            mind_title: string;
          }>(
            `SELECT conversation_id, mind_id, mind_title
             FROM own_ai_conversation_notes
             WHERE conversation_id IN (${singleIds.map(() => "?").join(", ")})
               AND deleted_at IS NULL
             ORDER BY touched_at, rowid`,
            singleIds,
          )) {
            const singleTurn = legacyRowsByConv.get(each.conversation_id)?.[0];
            if (!singleTurn || each.mind_id === "" || each.mind_id === singleTurn.mind_id) continue;
            const noteInfo = statusOf(each.mind_id, each.mind_title);
            const list = derivedByTurn.get(singleTurn.id) ?? [];
            if (list.some((card) => card.mindId === each.mind_id)) continue;
            list.push({
              mindId: each.mind_id,
              title: noteInfo.title,
              changed: 0,
              added: 0,
              removed: 0,
              tablesAdded: 0,
              tablesRemoved: 0,
              waiting: 0,
              requests: [],
              blockIds: [],
            });
            derivedByTurn.set(singleTurn.id, list);
          }
        }
      }
    }
    const hydrateCard = (card: NoteTurnChange): NoteTurnChange => {
      const noteInfo = statusOf(card.mindId, card.title);
      if (noteInfo.deleted || !options.mindBlocks) {
        return { ...card, title: noteInfo.title };
      }
      const hasLanded =
        card.changed > 0 ||
        card.added > 0 ||
        card.removed > 0 ||
        card.tablesAdded > 0 ||
        card.tablesRemoved > 0;
      const wReqs = card.waitingRequests ?? (hasLanded ? [] : card.requests);
      if (wReqs.length === 0) {
        return { ...card, title: noteInfo.title };
      }
      try {
        const reqSet = new Set(wReqs);
        const live = options.mindBlocks(card.mindId, (blocks) => {
          const liveWaiting = pendingProposals(blocks).filter((ref) =>
            reqSet.has(ref.request),
          ).length;
          const doc = blocks.doc;
          const accepted = doc
            ? wReqs.reduce((sum, req) => sum + decisionsOn(doc, req).accepted, 0)
            : 0;
          return { liveWaiting, accepted };
        });
        return {
          ...card,
          title: noteInfo.title,
          changed: card.changed + live.accepted,
          waiting: live.liveWaiting,
          ...(live.accepted > 0 && { accepted: live.accepted }),
          ...(card.waitingRequests && { waitingRequests: card.waitingRequests }),
        };
      } catch {
        return { ...card, title: noteInfo.title };
      }
    };
    return rows.map((row) => {
      const pairingId = pairingIdByConversation.get(row.conversation_id) ?? "";
      const found = foundByScope.get(scopeKey(pairingId, row.mind_id));
      const now = running.get(row.conversation_id);
      const note = statusOf(row.mind_id, row.mind_title);
      const steps = parseTurnSteps(row.steps);
      let reading = parseTurnReading(row.reading);
      if (reading && options.liveDocuments && pairingId !== "") {
        const refreshIds = [
          ...new Set([
            ...reading.documents.map((doc) => doc.documentId),
            ...(reading.alsoRead ?? []).map((doc) => doc.documentId),
            ...(reading.unreadable ?? []).map((doc) => doc.documentId),
          ]),
        ];
        if (refreshIds.length > 0) {
          const lookup = options.liveDocuments(pairingId, row.mind_id, refreshIds);
          const nameOf = (documentId: string): string | null =>
            lookup.readable.get(documentId)?.name ??
            lookup.unreadable.get(documentId)?.name ??
            null;
          if (lookup.readable.size > 0 || lookup.unreadable.size > 0) {
            reading = {
              ...reading,
              documents: reading.documents.map((doc) => {
                const name = nameOf(doc.documentId);
                return name !== null ? { ...doc, name } : doc;
              }),
              ...(reading.alsoRead && {
                alsoRead: reading.alsoRead.map((doc) => {
                  const name = nameOf(doc.documentId);
                  return name !== null ? { ...doc, name } : doc;
                }),
              }),
              ...(reading.unreadable && {
                unreadable: reading.unreadable.map((doc) => {
                  const name = nameOf(doc.documentId);
                  return name !== null ? { ...doc, name } : doc;
                }),
              }),
            };
          }
        }
      }
      const detail = parseProblemDetail(row.problem_detail, options.log);
      const storedPurpose = noteAskPurpose.parseStoredNoteRequestPurpose(row.purpose);
      const client = detail.client ?? options.agentClient?.(pairingId) ?? undefined;
      const agent = detail.agent ?? (pairingId ? options.agentName(pairingId) : undefined);
      return {
        id: row.id,
        mindId: row.mind_id,
        mindTitle: note.title,
        mindDeleted: note.deleted,
        request: row.request,
        quote: row.selection,
        reply: row.reply,
        outcome: row.outcome === "waiting" && holding.has(row.id) ? "held" : row.outcome,
        problem: (row.problem as NoteTurnProblem | null) ?? null,
        at: row.created_at,
        citations: tokensOfReply(row.reply).flatMap((token) => {
          const cited = found?.get(token);
          return cited ? [cited] : [];
        }),
        checkDoc: toCheckDoc(row.check_doc),
        questions:
          row.outcome === "working" && now?.live.turnId() === row.id ? now.live.questions() : [],
        closed: closed.get(row.id) ?? [],
        mode: row.mode,
        changedCount: row.changed_count,
        ...(steps.length > 0 && { steps }),
        ...(row.worked_ms !== null && { workedMs: row.worked_ms }),
        ...(reading !== null && { reading }),
        ...(() => {
          const parsed = parsedByTurn.get(row.id) ?? [];
          if (parsed.length > 0) {
            return { noteChanges: parsed.map(hydrateCard) };
          }
          const derived = derivedByTurn.get(row.id);
          if (!derived || derived.length === 0) return {};
          const cards =
            row.changed_count > 0 &&
            row.mind_id !== "" &&
            !derived.some((each) => each.mindId === row.mind_id)
              ? [
                  {
                    mindId: row.mind_id,
                    title: note.title,
                    changed: row.changed_count,
                    added: 0,
                    removed: 0,
                    tablesAdded: 0,
                    tablesRemoved: 0,
                    waiting: 0,
                    requests: [],
                    blockIds: [],
                  },
                  ...derived,
                ]
              : derived;
          return { noteChanges: cards };
        })(),
        ...(row.ended_at_ask === 1 && { endedAtAsk: true }),
        ...(pairingId && { pairingId }),
        ...(client && { client }),
        ...(agent && { agent }),
        ...(row.model !== null && { model: row.model }),
        ...(detail.limit && { limit: detail.limit }),
        ...(detail.versions && { versions: detail.versions }),
        ...(storedPurpose && { purpose: storedPurpose }),
        seenAt: row.seen_at,
      };
    });
  };

  const filesCleanup = convFiles.conversationFilesCleanup(db, options);
  const typing = convFiles.createConversationFilesTyping(db, options, {
    runsOn: async (mindId) => (await availableHostedCandidates(options.askable(mindId)))[0] ?? null,
    latestConversationId,
    busy: (id) => running.has(id) || preflighting.has(id) || held.has(id),
  });
  return {
    ask,
    askNarrow: (input: NoteRequestInput, narrow: SingleSentenceCheckScope) =>
      askNow(input, input.mindId, () => null, narrow),
    modeFor: (conversationId: string, pairingId: string) =>
      chosenModes.get(conversationId) ?? pendingModes.get(pairingId),

    /**
     * The installed hosted Note candidates for `mindId` (or any Note when null), ordered
     * identically to `askInNote` so the Note composer and its controls match the core's selection.
     */
    hostedCandidates(mindId: string | null): Promise<AgentPairing[]> {
      return availableHostedCandidates(options.askable(mindId));
    },

    /**
     * The connection a request from this Note would run on in the background, as its input runs
     * one, starting nothing (#3762): set up for Claude Code or Codex, reading the Note, its
     * command on this computer. Null for none. The consent is asked, where it must be, by the
     * request itself.
     */
    async runsOn(mindId: string): Promise<AgentPairing | null> {
      return (await availableHostedCandidates(options.askable(mindId), true))[0] ?? null;
    },

    stop(conversationId: string): void {
      stop(conversationId, USER_STOP);
    },

    /** The conversation's running request as it is now, for a window opened while it runs; null for none. */
    now(conversationId: string): NoteTurnEvent | null {
      const active = running.get(conversationId)?.live.now();
      if (active) return active;
      const preflight = preflighting.get(conversationId);
      return preflight ? preflightEvent(preflight) : null;
    },

    activeConversationIds: (): ReadonlySet<string> =>
      new Set([...running.keys(), ...preflighting.keys(), ...held.keys()]),

    /** Every request currently running in any own-AI conversation, for a window opening mid-run (#3731). */
    runningTurns(): NoteTurnEvent[] {
      const active: NoteTurnEvent[] = [];
      for (const run of running.values()) {
        const current = run.live.now();
        if (current) active.push(current);
      }
      for (const preflight of preflighting.values()) {
        if (!running.has(preflight.conversationId)) active.push(preflightEvent(preflight));
      }
      return active;
    },

    unseenTurns(): NoteUnseenTurn[] {
      const rows = db.all<TurnRow & { pairing_id: string }>(
        `SELECT t.id, t.conversation_id, t.mind_id, t.mind_title, t.request, t.selection, t.purpose,
                t.reply, t.reply_citations, t.check_doc, t.outcome, t.problem, t.problem_detail,
                t.result_meta, t.seen_at, t.mode, t.changed_count, t.ended_at_ask, t.created_at,
                c.pairing_id
         FROM own_ai_turns t
         JOIN own_ai_conversations c ON c.id = t.conversation_id AND c.deleted_at IS NULL
         WHERE t.deleted_at IS NULL
           AND t.seen_at IS NULL
           AND t.mind_id != ''
           AND (
             t.outcome IN ('landed', 'failed')
             OR (t.outcome = 'stopped' AND (t.changed_count > 0 OR t.problem = 'app-closed'))
             OR (t.outcome = 'unsent' AND t.problem IS NOT NULL)
           )
         ORDER BY t.updated_at DESC, t.rowid DESC`,
      );
      if (rows.length === 0) return [];
      const statusOf = options.noteStatus();
      const seenMinds = new Set<string>();
      const out: NoteUnseenTurn[] = [];
      for (const row of rows) {
        if (seenMinds.has(row.mind_id)) continue;
        const note = statusOf(row.mind_id, row.mind_title);
        if (note.deleted) continue;
        seenMinds.add(row.mind_id);
        const detail = parseProblemDetail(row.problem_detail, options.log);
        const meta = parseResultMeta(row.result_meta, options.log);
        const client = detail.client ?? options.agentClient?.(row.pairing_id) ?? undefined;
        const agent = detail.agent ?? options.agentName(row.pairing_id);
        const made = (meta.made ?? []).map((each) => ({
          mindId: each.mindId,
          title: statusOf(each.mindId, each.title).title || each.title,
        }));
        const waiting = (meta.waiting ?? []).map((each) => ({
          mindId: each.mindId,
          title: statusOf(each.mindId, each.title).title || each.title,
          count: each.count,
        }));
        const state: NoteUnseenTurn["state"] =
          row.outcome === "landed" ? "landed" : row.outcome === "stopped" ? "stopped" : "failed";
        const purpose = noteAskPurpose.parseStoredNoteRequestPurpose(row.purpose);
        out.push({
          conversationId: row.conversation_id,
          turnId: row.id,
          mindId: row.mind_id,
          mindTitle: note.title,
          pairingId: row.pairing_id,
          agent,
          ...(client && { client }),
          state,
          request: row.request,
          quote: row.selection,
          ...(purpose && { purpose }),
          reply: row.reply,
          ...(meta.newest !== undefined && { newest: meta.newest }),
          problem: (row.problem as NoteTurnProblem | null) ?? null,
          ...(detail.limit && { limit: detail.limit }),
          ...(detail.versions && { versions: detail.versions }),
          changed: row.changed_count,
          waiting,
          made,
          ...(row.ended_at_ask === 1 && { endedAtAsk: true }),
          at: row.created_at,
        });
      }
      return out;
    },

    markSeen(target: { mindId?: string; turnId?: string }): void {
      if (options.lifetime.aborted) return;
      const at = options.now();
      let found = false;
      if (target.turnId) {
        found =
          db.get<{ found: number }>(
            `SELECT 1 AS found FROM own_ai_turns
             WHERE id = ? AND deleted_at IS NULL AND seen_at IS NULL
               AND outcome IN ('landed', 'stopped', 'failed', 'unsent')
             LIMIT 1`,
            [target.turnId],
          ) !== undefined;
        if (found) {
          db.run(
            `UPDATE own_ai_turns SET seen_at = ?, updated_at = ?
             WHERE id = ? AND deleted_at IS NULL AND seen_at IS NULL
               AND outcome IN ('landed', 'stopped', 'failed', 'unsent')`,
            [at, at, target.turnId],
          );
        }
      } else if (target.mindId) {
        found =
          db.get<{ found: number }>(
            `SELECT 1 AS found FROM own_ai_turns
             WHERE mind_id = ? AND deleted_at IS NULL AND seen_at IS NULL
               AND outcome IN ('landed', 'stopped', 'failed', 'unsent')
             LIMIT 1`,
            [target.mindId],
          ) !== undefined;
        if (found) {
          db.run(
            `UPDATE own_ai_turns SET seen_at = ?, updated_at = ?
             WHERE mind_id = ? AND deleted_at IS NULL AND seen_at IS NULL
               AND outcome IN ('landed', 'stopped', 'failed', 'unsent')`,
            [at, at, target.mindId],
          );
        }
      }
      if (found) options.changed?.();
    },

    /** Every active streamed Note draft right now, for a window or Note opened mid-write (#4046). */
    noteDrafts(): NoteDraftSnapshot[] {
      return drafts.snapshots();
    },

    /** Answers what the agent asks in the conversation's running request; one no longer waiting does nothing. */
    answer(conversationId: string, questionId: string, answer: NoteAnswer): void {
      running.get(conversationId)?.live.answer(questionId, answer);
    },

    /**
     * Removes a request of the conversation that was never sent, or a message held for it or sent
     * into its run that its AI hasn't taken, which then is never sent, as a deletion to sync (#3765).
     */
    discard(conversationId: string, turnId: string): boolean {
      const at = options.now();
      const write = (waiting: boolean) =>
        discardTurn(db, options.log, { conversationId, turnId, at, waiting });
      const waiting = (held.get(conversationId) ?? []).some((each) => each.turnId === turnId);
      // One sent into its run leaves it only once its deletion is written, for a second try (#4343).
      const live = waiting ? undefined : running.get(conversationId)?.live;
      const taken = live?.takeBack(turnId, () => write(true)) ?? null;
      if (!(taken ?? write(waiting))) return false;
      options.changed?.(conversationId);
      if (!waiting && taken === null) return true;
      unhold(conversationId, turnId);
      askers.delete(turnId);
      windowless.delete(turnId);
      toldHeld(conversationId);
      // The oldest gone, the next may go now, if no request runs.
      nextHeld(conversationId);
      return true;
    },

    /**
     * Brings back a discarded "Not sent" message in its original place, for Undo (#3815).
     * Leaves the conversation's History order untouched, as `discard` does.
     */
    restoreDiscarded(
      conversationId: string,
      turnId: string,
      request: string,
    ): RestoreDiscardedResult {
      const text = words(request, MAX_WORDS);
      if (text === "") throw new InvalidInputError({ key: "error.agent.askRequest" });
      if (!conversationById(conversationId)) return "gone";
      const row = db.get<{ mind_id: string; outcome: string; deleted_at: string | null }>(
        `SELECT mind_id, outcome, deleted_at FROM own_ai_turns
         WHERE id = ? AND conversation_id = ?`,
        [turnId, conversationId],
      );
      if (!row) return "gone";
      if (row.deleted_at === null) return "already-restored";
      if (row.outcome !== "unsent") return "gone";
      const at = options.now();
      const mindTitle = options.titleOf(row.mind_id);
      try {
        db.run(
          `UPDATE own_ai_turns
           SET request = ?, mind_title = ?, deleted_at = NULL, updated_at = ?
           WHERE id = ? AND conversation_id = ? AND outcome = 'unsent' AND deleted_at IS NOT NULL`,
          [text, mindTitle, at, turnId, conversationId],
        );
      } catch (error) {
        options.log.warn("agents.ownAiConversation.notRestored", {
          turnId,
          error: error instanceof Error ? error.name : "unknown",
        });
        throw error;
      }
      options.changed?.(conversationId);
      return "restored";
    },

    /**
     * Sends a message held for the conversation at once (#3765): into the request running, as a
     * message sent into it is, its AI taking it at its next step; as a request of its own when
     * none runs. Not while its editor is open in a window: its words may still change there.
     */
    sendNow(conversationId: string, turnId: string): void {
      const message = (held.get(conversationId) ?? []).find((each) => each.turnId === turnId);
      if (!message) return;
      if (message.editors.size > 0)
        throw new TranslatableError({ key: "error.noteAsk.heldEditing" });
      const run = running.get(conversationId);
      if (run) {
        const wordsNow = syncFixRequest(
          turnId,
          message.words,
          message.fix,
          message.pairing.id,
          message.mindId,
          true,
        );
        message.words = wordsNow;
        unhold(conversationId, turnId);
        run.live.send(message.turnId, wordsNow, message);
      } else if (!startHeld(conversationId, message))
        throw new TranslatableError({ key: "error.noteAsk.heldNotSent" });
    },

    editHeld: (input: NoteHeldEditInput) =>
      editHeldMessage(
        {
          db,
          now: options.now,
          log: options.log,
          clean: (value) => {
            const kept = words(value, MAX_WORDS);
            if (kept === "") throw new InvalidInputError({ key: "error.agent.askRequest" });
            return kept;
          },
          held: (conversationId) => held.get(conversationId) ?? [],
          ...(options.changed && { changed: options.changed }),
          told: toldHeld,
          next: nextHeld,
        },
        input,
      ),

    /**
     * A window closed, crashed or began again: each editor it had open is closed, as by Cancel, and
     * no request it asked has a window to apply its changes any more (#3901).
     */
    windowGone(clientId: string): void {
      for (const each of askingFrom) {
        if (each.clientId === clientId) each.gone = true;
      }
      // Ended, but not yet applied there: every window hears that no window will.
      for (const last of [...lastEnded.values()]) {
        if (last.askedIn === clientId) tellEndAgain({ ...last, askedIn: null });
      }
      const left = new Set<string>();
      for (const [turnId, asker] of askers) {
        if (asker !== clientId) continue;
        askers.delete(turnId);
        windowless.add(turnId);
        left.add(turnId);
      }
      for (const run of running.values()) {
        const activeId = run.live.turnId();
        if (activeId !== null && left.has(activeId)) run.live.told();
      }
      for (const preflight of preflighting.values()) {
        if (!left.has(preflight.turnId) || options.lifetime.aborted) continue;
        try {
          options.turned(preflightEvent(preflight));
        } catch (error) {
          options.log.warn("agents.ownAiConversation.eventFailed", {
            error: error instanceof Error ? error.name : "unknown",
          });
        }
      }
      for (const [conversationId, list] of [...held]) {
        if (list.filter((each) => each.editors.delete(clientId)).length === 0) continue;
        toldHeld(conversationId);
        nextHeld(conversationId);
      }
    },

    /** The conversation's turns, as IncarnaMind keeps them, oldest first. */
    turns(conversationId: string): NoteTurn[] {
      const conversation = conversationById(conversationId);
      if (!conversation) return [];
      const rows = db.all<TurnRow>(
        `SELECT id, conversation_id, mind_id, mind_title, request, selection, reply, reply_citations, check_doc, outcome, problem, problem_detail, result_meta, seen_at, mode, purpose, model, changed_count, note_changes, ended_at_ask, steps, worked_ms, reading, created_at, updated_at
         FROM own_ai_turns WHERE conversation_id = ? AND deleted_at IS NULL
         ORDER BY created_at, rowid`,
        [conversation.id],
      );
      return hydrateTurns(rows, new Map([[conversation.id, conversation.pairing_id]]));
    },

    /** All turns asked from `mindId` across live conversations, oldest first (#3731). */
    turnsForMind(mindId: string): NoteTurn[] {
      const rows = db.all<TurnRow & { pairing_id: string }>(
        `SELECT t.id, t.conversation_id, t.mind_id, t.mind_title, t.request, t.selection, t.reply, t.reply_citations, t.check_doc, t.outcome, t.problem, t.problem_detail, t.result_meta, t.seen_at, t.mode, t.purpose, t.model, t.changed_count, t.note_changes, t.ended_at_ask, t.steps, t.worked_ms, t.reading, t.created_at, t.updated_at, c.pairing_id
         FROM own_ai_turns t
         JOIN own_ai_conversations c ON c.id = t.conversation_id AND c.deleted_at IS NULL
         WHERE t.mind_id = ? AND t.deleted_at IS NULL
         ORDER BY t.created_at, t.rowid`,
        [mindId],
      );
      const pairings = new Map(rows.map((row) => [row.conversation_id, row.pairing_id]));
      return hydrateTurns(rows, pairings);
    },

    /**
     * Lightweight lookup of the Note a turn `turnForCheck` gives was asked in, with no Citation
     * check (#3889): a turn kept when the run's limit stopped its background work too (#3976).
     */
    mindIdOfTurn(turnId: string): string | null {
      const row = db.get<{ mind_id: string }>(
        `SELECT t.mind_id
         FROM own_ai_turns t
         JOIN own_ai_conversations c ON c.id = t.conversation_id AND c.deleted_at IS NULL
         WHERE t.id = ? AND t.deleted_at IS NULL
           AND (t.outcome = 'landed' OR (t.outcome = 'failed' AND t.problem = 'background-stopped'))`,
        [turnId],
      );
      return row?.mind_id || null;
    },

    /** One landed turn for checking its reply through the Note check engine (#3889). */
    turnForCheck(turnId: string): {
      turnId: string;
      conversationId: string;
      mindId: string;
      pairingId: string;
      reply: string;
      citations: NoteCitation[];
      checkDoc: Uint8Array | null;
    } | null {
      const row = db.get<
        Pick<
          TurnRow,
          | "id"
          | "conversation_id"
          | "mind_id"
          | "reply"
          | "reply_citations"
          | "check_doc"
          | "outcome"
          | "problem"
        > & { pairing_id: string }
      >(
        `SELECT t.id, t.conversation_id, t.mind_id, t.reply, t.reply_citations, t.check_doc,
                t.outcome, t.problem, c.pairing_id
         FROM own_ai_turns t
         JOIN own_ai_conversations c ON c.id = t.conversation_id AND c.deleted_at IS NULL
         WHERE t.id = ? AND t.deleted_at IS NULL`,
        [turnId],
      );
      const checkable =
        row !== undefined &&
        (row.outcome === "landed" ||
          (row.outcome === "failed" && row.problem === "background-stopped")) &&
        row.reply.trim() !== "";
      if (!checkable) return null;
      const stored = new Map(
        parseReplyCitations(row.reply_citations, options.log).map((each) => [each.token, each]),
      );
      const tokens = tokensOfReply(row.reply);
      const live =
        tokens.length > 0
          ? options.citationsOf(
              row.pairing_id,
              tokens,
              stored.size > 0 ? stored : undefined,
              row.mind_id || undefined,
            )
          : [];
      const byToken = new Map(live.map((each) => [each.token, each]));
      return {
        turnId: row.id,
        conversationId: row.conversation_id,
        mindId: row.mind_id,
        pairingId: row.pairing_id,
        reply: row.reply,
        citations: tokens.flatMap((token) => {
          const cited = byToken.get(token);
          return cited ? [cited] : [];
        }),
        checkDoc: toCheckDoc(row.check_doc),
      };
    },

    /** Persists the reply's Yjs check document after marks or check settings are written (#3889). */
    saveCheckDoc(turnId: string, bytes: Uint8Array): void {
      const row = db.get<{ conversation_id: string }>(
        "SELECT conversation_id FROM own_ai_turns WHERE id = ? AND deleted_at IS NULL",
        [turnId],
      );
      if (!row) return;
      db.run(
        "UPDATE own_ai_turns SET check_doc = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
        [bytes, options.now(), turnId],
      );
      running.get(row.conversation_id)?.live.checkDocSaved(turnId, bytes);
      const last = lastEnded.get(row.conversation_id);
      if (last && last.turnId === turnId)
        tellEndAgain({ ...last, checkDoc: new Uint8Array(bytes) });
      options.changed?.(row.conversation_id);
    },

    /** Every live conversation that has at least one turn, newest first (#3731). */
    list(): NoteConversationSummary[] {
      const rows = db.all<{
        id: string;
        pairing_id: string;
        title: string | null;
        first_request: string;
        last_at: string;
      }>(
        `SELECT c.id, c.pairing_id, c.title,
                (SELECT t1.request FROM own_ai_turns t1
                 WHERE t1.conversation_id = c.id AND t1.deleted_at IS NULL
                 ORDER BY t1.created_at ASC, t1.rowid ASC LIMIT 1) AS first_request,
                MAX(t.created_at) AS last_at
         FROM own_ai_conversations c
         JOIN own_ai_turns t ON t.conversation_id = c.id AND t.deleted_at IS NULL
         WHERE c.deleted_at IS NULL
         GROUP BY c.id
         ORDER BY last_at DESC, c.updated_at DESC, MAX(t.rowid) DESC, c.rowid DESC`,
      );
      if (rows.length === 0) return [];
      const statusOf = options.noteStatus();
      const ids = rows.map((row) => row.id);
      const notesByConversation = new Map<string, NoteConversationNote[]>();
      for (const each of db.all<{
        conversation_id: string;
        mind_id: string;
        mind_title: string;
      }>(
        `SELECT conversation_id, mind_id, mind_title
         FROM own_ai_conversation_notes
         WHERE conversation_id IN (${ids.map(() => "?").join(", ")}) AND deleted_at IS NULL
         ORDER BY touched_at DESC, rowid DESC`,
        ids,
      )) {
        const note = statusOf(each.mind_id, each.mind_title);
        const list = notesByConversation.get(each.conversation_id) ?? [];
        list.push({ mindId: each.mind_id, title: note.title, deleted: note.deleted });
        notesByConversation.set(each.conversation_id, list);
      }
      return rows.map((row) => {
        const client = options.agentClient?.(row.pairing_id) ?? null;
        return {
          id: row.id,
          pairingId: row.pairing_id,
          agent: options.agentName(row.pairing_id),
          ...(client !== null && { client }),
          title: row.title,
          firstRequest: row.first_request ?? "",
          notes: notesByConversation.get(row.id) ?? [],
          updatedAt: row.last_at,
          running: running.has(row.id) || preflighting.has(row.id),
        };
      });
    },

    /** The newest live conversation that touched `mindId` (for `pairingId` when given), or null (#3731). */
    latestFor(mindId: string, pairingId?: string): string | null {
      return latestConversationId(mindId, pairingId);
    },

    activeByPairing: () => activeNoteConversation.read(db),

    selectActive: (pairingId: string, conversationId: string | null) =>
      activeNoteConversation.set(db, options.newId, options.now(), pairingId, conversationId),

    /** Sets the conversation's user-chosen name; a blank name changes nothing (#3731). */
    rename(conversationId: string, title: string): void {
      const cleaned = words(title, 200);
      if (cleaned === "") return;
      db.run(
        "UPDATE own_ai_conversations SET title = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
        [cleaned, options.now(), conversationId],
      );
      options.changed?.(conversationId);
    },

    /** Permanently deletes one conversation from IncarnaMind and purges the agent's transcript (#3731). */
    async remove(conversationId: string): Promise<void> {
      const row = conversationById(conversationId);
      if (!row) return;
      await forget([row]);
      options.changed?.(conversationId);
    },

    /**
     * The models the agent offers for a request from this Note, and the model and mode of
     * `conversationId` (or the agent's default for a blank new conversation): asking starts nothing.
     */
    async models(
      mindId: string,
      conversationId?: string | null,
    ): Promise<{
      pairingId: string | null;
      client?: AgentClientId | null;
      models: readonly OwnAiModel[];
      chosenModel: string | null;
      ran: string | null;
      mode: string | null;
      chosen: boolean;
      refused: string | null;
      offeredModes?: readonly NoteMode[];
    }> {
      if (
        listed.size === 0 &&
        chosenModels.size === 0 &&
        pendingModels.size === 0 &&
        ownModes.size === 0 &&
        chosenModes.size === 0 &&
        pendingModes.size === 0 &&
        lastOwnMode.size === 0
      ) {
        return {
          pairingId: null,
          models: [],
          chosenModel: null,
          ran: null,
          mode: null,
          chosen: false,
          refused: null,
        };
      }
      const existing = typeof conversationId === "string" ? conversationById(conversationId) : null;
      const run = typeof conversationId === "string" ? running.get(conversationId) : undefined;
      const askable = options.askable(mindId);
      const pairing =
        run?.pairing ??
        (existing
          ? askable.find((each) => each.id === existing.pairing_id && canRun(each))
          : undefined) ??
        (await defaultPairing(askable));
      const client = pairing && clientOf(pairing);
      if (client && preflightReady.has(client) && options.runner?.preflightFresh) {
        const fresh = await options.runner.preflightFresh(client);
        if (!fresh) {
          const stillInstalled = await options.runner.installed(client);
          dropClientState(client, { replaced: stillInstalled });
        }
      }
      if (!pairing || !client || options.heldBack(pairing, mindId))
        return {
          pairingId: null,
          models: [],
          chosenModel: null,
          ran: null,
          mode: null,
          chosen: false,
          refused: null,
        };
      const models = listed.get(client) ?? [];
      const targetId =
        existing?.id ??
        (conversationId === undefined ? latestConversationId(mindId, pairing.id) : null);
      const stored = storedModelFor(mindId, conversationId === null ? null : targetId, pairing.id);
      const chosenModel =
        models.length === 0
          ? stored
          : stored !== null && models.some((each) => each.value === stored)
            ? stored
            : null;
      // An agent whose modes the input doesn't choose (#3765) has a picker of models alone.
      const picks = options.runner?.choosesModes(client) === true;
      const offeredModes = picks
        ? (options.runner?.offeredModes?.(client) ?? NOTE_MODES)
        : undefined;
      if (conversationId === null) {
        const pending = picks ? pendingModes.get(pairing.id) : undefined;
        return {
          pairingId: pairing.id,
          ...(client !== "claude-code" && { client }),
          models,
          chosenModel,
          ran: null,
          mode: picks ? (pending ?? lastOwnMode.get(pairing.id) ?? null) : null,
          chosen: picks && pending !== undefined,
          refused: null,
          ...(offeredModes && offeredModes.length < NOTE_MODES.length && { offeredModes }),
        };
      }
      const chosen = picks && targetId ? chosenModes.get(targetId) : undefined;
      const liveRun = targetId ? running.get(targetId) : undefined;
      // What the next request starts in, and the running one is in: the choice, else the User's
      // own setting as the running request or one before named it, else nothing known.
      const own =
        liveRun?.live.now()?.mode ??
        (targetId ? ownModes.get(targetId) : undefined) ??
        lastOwnMode.get(pairing.id);
      return {
        pairingId: pairing.id,
        ...(client !== "claude-code" && { client }),
        models,
        chosenModel,
        ran: (targetId && ranOn.get(targetId)) ?? null,
        mode: picks ? (chosen ?? own ?? null) : null,
        chosen: picks && chosen !== undefined,
        refused: picks ? ((targetId && refusedModes.get(targetId)) ?? null) : null,
        ...(offeredModes && offeredModes.length < NOTE_MODES.length && { offeredModes }),
      };
    },

    async chooseModel(
      mindId: string,
      conversationId: string | null,
      model: string | null,
    ): Promise<void> {
      const cleaned = model === null ? null : words(model, 100);
      if (cleaned !== null && (cleaned === "" || CONTROL.test(cleaned))) {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      const askable = options.askable(mindId);
      let pairing: AgentPairing | undefined;
      if (conversationId === null) {
        pairing = await defaultPairing(askable);
      } else {
        const conversation = conversationById(conversationId);
        if (!conversation) return;
        pairing =
          running.get(conversation.id)?.pairing ??
          askable.find((each) => each.id === conversation.pairing_id && canRun(each));
      }
      const client = pairing && clientOf(pairing);
      if (!pairing || !client) return;
      if (cleaned !== null && !offers(client, cleaned)) {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      if (conversationId === null) {
        if (cleaned === null) {
          const byPairing = pendingModels.get(mindId);
          if (byPairing) {
            byPairing.delete(pairing.id);
            if (byPairing.size === 0) pendingModels.delete(mindId);
          }
        } else {
          let byPairing = pendingModels.get(mindId);
          if (!byPairing) {
            byPairing = new Map();
            pendingModels.set(mindId, byPairing);
          }
          byPairing.set(pairing.id, { client, model: cleaned });
        }
      } else if (cleaned === null) {
        chosenModels.delete(conversationId);
      } else {
        chosenModels.set(conversationId, { pairingId: pairing.id, client, model: cleaned });
      }
      options.modeled?.(conversationId, mindId);
    },

    /**
     * Chooses the AI's permission mode for the conversation, by the input (#3765, #3731): its next
     * request starts in it, and a request running now is told at once. Null goes back to the User's
     * own settings for the AI. Writes nothing to the AI's own settings; every window hears of it.
     */
    async chooseMode(
      mindId: string,
      conversationId: string | null,
      mode: string | null,
    ): Promise<void> {
      const askable = options.askable(mindId);
      const offeredFor = (targetClient: OwnAiClient): readonly string[] =>
        options.runner?.offeredModes?.(targetClient) ?? NOTE_MODES;
      if (conversationId === null) {
        const pairing = await defaultPairing(askable);
        const client = pairing && clientOf(pairing);
        if (!pairing || !client || !options.runner?.choosesModes(client)) return;
        if (mode !== null && !offeredFor(client).includes(mode)) return;
        if (mode === null) pendingModes.delete(pairing.id);
        else pendingModes.set(pairing.id, mode);
        options.moded(null, mindId);
        return;
      }
      const conversation = conversationById(conversationId);
      if (!conversation) return;
      const pairing =
        running.get(conversation.id)?.pairing ??
        askable.find((each) => each.id === conversation.pairing_id && canRun(each));
      const client = pairing && clientOf(pairing);
      if (!client || !options.runner?.choosesModes(client)) return;
      if (mode !== null && !offeredFor(client).includes(mode)) return;
      const before = chosenModes.get(conversation.id);
      refusedModes.delete(conversation.id);
      if (mode === null) chosenModes.delete(conversation.id);
      else chosenModes.set(conversation.id, mode);
      options.moded(conversation.id, mindId);
      const told =
        mode ?? ownModes.get(conversation.id) ?? lastOwnMode.get(conversation.pairing_id);
      const hear = modeHears.get(conversation.id);
      if (!hear || (told === undefined && (mode !== null || client === "claude-code"))) return;
      modeBefore.set(conversation.id, before);
      // A request running now answers at once, switched or not: what the input shows next is true.
      modeAnswers.get(conversation.id)?.();
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          if (modeAnswers.get(conversation.id) === done) modeAnswers.delete(conversation.id);
          resolve();
        };
        const timer = setTimeout(done, MODE_ANSWER_MS);
        modeAnswers.set(conversation.id, done);
        hear(told ?? "", mode === null);
      });
    },

    /**
     * Deletes conversations whose Notes have all been deleted for good: a conversation another
     * non-purged Note shares stays; one that touched only purged Note(s) goes with them,
     * transcript included (#3731, ADR-0034).
     */
    async dropPurged(): Promise<void> {
      if (options.runner || options.requestTraces) {
        const pending = db.all<{ id: string }>(
          "SELECT id FROM own_ai_conversations WHERE purge_pending = 1",
        );
        for (const { id } of pending) {
          if (options.lifetime.aborted) break;
          if (purgingPending.has(id) || isDeleting(id)) continue;
          purgingPending.add(id);
          try {
            await purged(id);
          } finally {
            purgingPending.delete(id);
          }
        }
      }
      if (options.lifetime.aborted) return;
      const purgedOnlyClause = `
        c.deleted_at IS NULL
        AND (
          (
            EXISTS (
              SELECT 1 FROM own_ai_conversation_notes n
              JOIN minds m ON m.id = n.mind_id
              WHERE n.conversation_id = c.id
                AND n.deleted_at IS NULL
                AND m.purged_at IS NOT NULL
            )
            AND NOT EXISTS (
              SELECT 1 FROM own_ai_conversation_notes n
              LEFT JOIN minds m ON m.id = n.mind_id
              WHERE n.conversation_id = c.id
                AND n.deleted_at IS NULL
                AND (m.id IS NULL OR m.purged_at IS NULL)
            )
          )
          OR (
            NOT EXISTS (
              SELECT 1 FROM own_ai_conversation_notes n
              WHERE n.conversation_id = c.id AND n.deleted_at IS NULL
            )
            AND c.mind_id IN (SELECT id FROM minds WHERE purged_at IS NOT NULL)
          )
        )`;
      const doomed = db.all<{ id: string }>(
        `SELECT c.id FROM own_ai_conversations c WHERE ${purgedOnlyClause}`,
      );
      if (doomed.length === 0) return;
      const deleted = await forget(doomed, (ids) => {
        if (ids.length === 0) return [];
        return db
          .all<{ id: string }>(
            `SELECT c.id FROM own_ai_conversations c
             WHERE c.id IN (${ids.map(() => "?").join(", ")})
               AND ${purgedOnlyClause}`,
            [...ids],
          )
          .map((row) => row.id);
      });
      if (deleted.length > 0) options.changed?.();
    },

    /**
     * Stops active and queued turns for a pairing whose Note switch was turned off or consent
     * revoked, keeping every saved conversation, reply, and Citation with zero purge calls.
     */
    async stopPairing(pairingId: string, stopOpts?: { skipFilesClear?: boolean }): Promise<void> {
      for (const [conversationId, queued] of [...held.entries()]) {
        const removed = queued.filter((each) => each.pairing.id === pairingId);
        if (removed.length === 0) continue;
        const remaining = queued.filter((each) => each.pairing.id !== pairingId);
        const ids = removed.map((each) => each.turnId);
        if (!options.lifetime.aborted) {
          try {
            db.run(
              `UPDATE own_ai_turns SET outcome = 'unsent', updated_at = ?
               WHERE outcome = 'waiting' AND id IN (${ids.map(() => "?").join(", ")})`,
              [options.now(), ...ids],
            );
          } catch (error) {
            options.log.warn("agents.ownAiConversation.unsentNotKept", {
              turnIds: ids.join(","),
              error: error instanceof Error ? error.name : "unknown",
            });
            for (const each of removed) each.stays = true;
            continue;
          }
        }
        if (remaining.length === 0) held.delete(conversationId);
        else held.set(conversationId, remaining);
        for (const id of ids) {
          askers.delete(id);
          windowless.delete(id);
        }
        toldHeld(conversationId);
        options.changed?.(conversationId);
      }
      const active = [...running.values()].filter((each) => each.pairing.id === pairingId);
      const pending = [...preflighting.values()].filter((each) => each.pairing.id === pairingId);
      await closeWarmLeases({ pairingId });
      for (const each of active) each.stop.abort();
      for (const each of pending) each.stop.abort();
      await Promise.all([
        ...active.map((each) => each.ended),
        ...pending.map((each) => each.ended),
      ]);
      await closeWarmLeases({ pairingId });
      await filesCleanup.clearAfterStop(pairingId, stopOpts?.skipFilesClear);
    },

    /** Drops chosen, pending, and remembered mode picks for a pairing (e.g. custom program changed). */
    resetPairingModes(pairingId: string): void {
      lastOwnMode.delete(pairingId);
      pendingModes.delete(pairingId);
      const rows = db.all<{ id: string; mind_id: string }>(
        "SELECT id, mind_id FROM own_ai_conversations WHERE pairing_id = ?",
        [pairingId],
      );
      for (const row of rows) {
        chosenModes.delete(row.id);
        ownModes.delete(row.id);
        modeBefore.delete(row.id);
        refusedModes.delete(row.id);
        options.moded(row.id, row.mind_id);
      }
      options.moded(null, "");
    },

    /** Deletes a connection's conversations once the connection is removed. */
    async forgetPairing(pairingId: string): Promise<void> {
      for (const [conversationId, run] of running) {
        if (run.pairing.id === pairingId) stop(conversationId);
      }
      for (const [conversationId, preflight] of preflighting) {
        if (preflight.pairing.id === pairingId) stop(conversationId);
      }
      lastOwnMode.delete(pairingId);
      pendingModes.delete(pairingId);
      for (const [conversationId, entry] of [...chosenModels.entries()]) {
        if (entry.pairingId === pairingId) chosenModels.delete(conversationId);
      }
      for (const [mindId, byPairing] of [...pendingModels.entries()]) {
        byPairing.delete(pairingId);
        if (byPairing.size === 0) pendingModels.delete(mindId);
      }
      await closeWarmLeases({ pairingId });
      await forget(
        db.all<{ id: string }>(
          "SELECT id FROM own_ai_conversations WHERE pairing_id = ? AND deleted_at IS NULL",
          [pairingId],
        ),
      );
      await filesCleanup.clearOwnedByPairing(pairingId);
      activeNoteConversation.dropPairing(db, options.newId, options.now(), pairingId);
      options.changed?.();
    },

    /** Closes warm turn-gated leases and underlying warm processes (e.g. Local mode or shutdown). */
    closeWarm(client?: OwnAiClient, conversationId?: string): Promise<void> {
      return closeWarmLeases({
        ...(client !== undefined && { client }),
        ...(conversationId !== undefined && { conversationId }),
      });
    },

    pairingsWithConversations: typing.pairingsWithConversations,
    typed: typing.typed,

    clearUsage(): void {
      for (const run of running.values()) run.live.clearUsage();
    },

    ...filesCleanup,

    invalidatePreflight,
  };
}

export type OwnAiConversations = ReturnType<typeof createOwnAiConversations>;

/** A conversation's request running. */
interface Running {
  pairing: AgentPairing;
  conversationId: string;
  /** The Note the running turn started on: mid-run follow-ups stay on it (#3731). */
  mindId: string;
  stop: AbortController;
  ended: Promise<void>;
  live: Live;
}

interface Preflighting {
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
interface TurnRunRecord {
  steps: readonly NoteStep[];
  workedMs: number;
  reading: NoteTurnReading | null;
  readVersions: readonly ReadVersion[];
  compacted: boolean;
}

interface SentMeta {
  /** The Note it was asked from, when not the run's own. */
  mindId?: string;
  scope?: SearchScope;
  fixAsk?: true;
  fix?: NoteFixRequest;
  reviseProposal?: NoteReviseProposal;
  purpose?: NoteRequestPurpose;
  meetingTemplate?: NonNullable<OwnAiLiveMeeting["template"]>;
  checkAtSend?: OwnAiNoteCheck;
}

interface Live {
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
interface Held extends SentMeta {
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
}
