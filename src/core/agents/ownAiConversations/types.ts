import type * as Y from "yjs";
import type { Logger, OwnAiClient, OwnAiRunner } from "../../adapters";
import type { AiOutputs } from "../../aiOutputs";
import type { CheckNumbering, CheckShare } from "../../answers/checks/judgedOutside";
import type {
  AgentClientId,
  AgentLaunch,
  AgentPairing,
  AskedSentence,
  Citation,
  NoteCitation,
  NoteDraftEvent,
  NoteRequestPurpose,
  NoteTurnEvent,
  NoteTurnLimit,
  RecordAiUseInput,
  SearchScope,
} from "../../api";
import type { Database } from "../../storage";
import type { UsageEventFields } from "../../usageEvents";
import type { AgentNoteFolderParts, AgentReadNamed, AgentReadNamedRef } from "../access";
import type { ConversationHears, ConversationRun } from "../askedChecks";
import type * as convFiles from "../conversationFilesTurn";
import type { ScopedWarmLease } from "../conversationLease";
import type * as noteAskPurpose from "../noteAskPurpose";
import type { NoteCheckShareLease } from "../noteCheckShares";
import type { OwnAiLiveMeeting } from "../noteRequestPrompt";
import type { NoteScopeReaders } from "../noteSearchScope";
import type { OwnAiNoteCheck } from "../ownRun";
import type { ConversationPreloadHooks } from "../preloadMeetingTranscript";
import type { LiveDocumentLookup } from "../readCoverage";
import type { NoteWritePlace } from "../replyWritingMarker";
import type { ReplyWritingLandControl, ReplyWritingLandResult } from "../replyWritingTypes";
import type { RequestTraceStore } from "../requestTrace";
import type { DraftTargetResolver } from "../streamedDrafts";

export interface ConversationTurnGrant extends Partial<ConversationPreloadHooks> {
  waitForToolsListed?(signal: AbortSignal, fresh?: boolean): Promise<void>;
  onToolsUnavailable?(listener: () => void): () => void;
  discoverOnlyUnlisted?(): boolean;
  toolsAlive?(): boolean;
  setProgramVersion?(version: string | null): void;
  programVersion?(): string | null;
  setModel?(model: string | null): void;
  setPartDelivery?(verified: boolean): void;
  landReplyWriting?(
    mindId: string,
    paragraph: NoteWritePlace,
    text: string,
    callId: string,
    control?: ReplyWritingLandControl,
  ): Promise<ReplyWritingLandResult>;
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
  fixQuoteVerifiable?(mindId: string, sentence: AskedSentence): boolean;
  /** Whether a Document's quote may be sent to `pairingId` for `mindId` under walls and reach (#822). */
  allowDocumentQuote?(pairingId: string, mindId: string, documentId: string | undefined): boolean;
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
  /** As `AgentAccess.examplesNotShared`, said in the request where the Library comes as files. */
  examplesNotShared?(pairingId: string, mindId: string): string | null;
  /** Resolves a streamed `propose_changes` call's target mode and paragraph anchors (#4046). */
  draftTarget?(
    pairingId: string,
    mindId: string,
    front: Pick<ConversationRun["front"], "mindId" | "selection" | "reviseProposal">,
    version?: string,
    versionlessInsert?: boolean,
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
  /** Whether any AI can be asked about this Note by its link, in its own app. */
  linkable?(mindId: string): boolean;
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

export interface ConversationRow {
  id: string;
  mind_id: string;
  pairing_id: string;
  session_id: string;
  title: string | null;
  renewed: number;
  /** Legacy flag from #3765 for conversations started anew before #3731. */
  anew: number;
  chosen_mode: string | null;
}

export interface StoredProblemDetail {
  agent?: string;
  client?: AgentClientId;
  limit?: NoteTurnLimit;
  versions?: { found: string; lowest: string };
}

export type ConversationLease = ReturnType<
  NonNullable<OwnAiConversationsOptions["conversationLease"]>
>;

export interface WarmLeaseEntry extends ScopedWarmLease {
  client: OwnAiClient;
  lease: ConversationLease;
}
