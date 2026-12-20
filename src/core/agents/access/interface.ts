import type { AgentToolName, Citation, NoteCitation } from "../../api";
import type { ConversationRun } from "../askedChecks";
import type { AgentCanvasText, CanvasesInput } from "../canvases";
import type { ProposeDeckChangesInput, ReadDeckToolInput } from "../deckEdits";
import type { AgentHandedFile } from "../handedFiles";
import type { AgentMindText, AgentReadMindInput } from "../mcpReadMind";
import type { AgentPreloadAccess } from "../preloadMeetingTranscript";
import type { AgentReadManyPassagesResult } from "../readOnePassage";
import type { NoteWritePlace } from "../replyWritingMarker";
import type { ReplyWritingLandControl, ReplyWritingLandResult } from "../replyWritingTypes";
import type { ResultBound } from "../resultBound";
import type { DraftTargetResolver } from "../streamedDrafts";
import type { AgentWordFile, SaveAsWordInput } from "../wordFiles";
import type { AgentAnalysed } from "../workings";
import type {
  AgentCheckMindInput,
  AgentCheckTask,
  AgentCheckYourselfInput,
  AgentMindCheck,
  AgentReported,
  AgentReportInput,
  AgentThisNoteCheck,
} from "./checkTypes";
import type {
  AgentCreated,
  AgentCreateInput,
  AgentMindList,
  AgentProposed,
  AgentProposeInput,
} from "./noteTypes";
import type {
  AgentAnalysisInput,
  AgentCanvasTold,
  AgentCheckedCitation,
  AgentCheckInput,
  AgentCheckResult,
  AgentCiteInput,
  AgentCiteResult,
  AgentNoteFolderParts,
  AgentPartResult,
  AgentPhraseResult,
  AgentReadInput,
  AgentReadNamed,
  AgentReadNamedRef,
  AgentReadRequest,
  AgentReadRequestInput,
  AgentReadResult,
  AgentSearchInput,
  AgentSearchResult,
  AgentShowInput,
  AgentShown,
  AgentToldCitations,
  PersistedReplyCitations,
} from "./readTypes";

/** Everything an outside agent can do: the methods of the core interface every transport uses. */
export interface AgentAccess extends AgentPreloadAccess {
  requestTrace?(): import("../requestTrace").RequestTrace | undefined;
  /** Result-size bound for the connected AI program (#3941). */
  readonly resultBound?: ResultBound;
  /** Notes the sentence handles a Tool's result, as sent, showed the AI (#4131). */
  shown?(text: string): void;
  /** The bound of a part of many Documents' text for the connected AI program (#3970). */
  readonly partBound?: ResultBound;
  /** Tools advertised on `tools/list` for this connection when narrower than all Tools (#4043). */
  readonly allowedTools?: readonly AgentToolName[];
  /** True when a Note conversation receives Documents as files in `library/` (#4392). */
  readonly conversationFiles?: boolean;
  /** Mirrored subfolder name active for this conversation when different from `library` (#4392). */
  readonly libraryDir?: string;
  /** Returns a one-line refusal pointing to the mirrored folder if `name` is withheld (#4392). */
  readonly withheldToolRefusal?: (name: string) => string | null;
  /** Flushes any active reply-stream writing before MCP tool dispatch, even for unoffered tools (#4392). */
  readonly beforeMcpToolCall?: (tool?: string) => Promise<void>;
  /**
   * The Folder a Note is in as the request from its conversation names it, with the parts its
   * Documents' whole text is read in, counted now for `cited`; null for a Folder not reached.
   */
  noteFolderParts(mindId: string): AgentNoteFolderParts | null;
  folderParts(folderId: string): AgentNoteFolderParts | null;
  /**
   * The line search and list_minds add when the built-in examples are lent only inside the example
   * Note and this pairing reaches no Documents of its own (#3918); else null.
   */
  examplesNotShared(): string | null;
  /**
   * Resolves a streamed `propose_changes` call's target Note mode and paragraph anchors (#4046);
   * returns null when the pairing cannot write to `mindId`.
   */
  draftTarget(
    mindId: string,
    front: Pick<ConversationRun["front"], "mindId" | "selection" | "reviseProposal">,
    version?: string,
    versionlessInsert?: boolean,
  ): DraftTargetResolver | null;
  search(input: AgentSearchInput, signal?: AbortSignal): Promise<AgentSearchResult>;
  /** `search` with `phrases`: each sentence holding one, in every Document in scope (#3970). */
  searchPhrases(input: AgentSearchInput, signal?: AbortSignal): Promise<AgentPhraseResult>;
  readPassages(input: AgentReadInput): Promise<AgentReadResult>;
  /** `read_passages` with `passageIds`: read several Passages in one bounded call (#3989). */
  readPassageList(input: AgentReadInput): Promise<AgentReadResult | AgentReadManyPassagesResult>;
  /** `read_passages` with `folderId` or `documentIds`: one part of many Documents (#3970). */
  readParts(input: AgentReadInput): Promise<AgentPartResult>;
  cite(input: AgentCiteInput): Promise<AgentCiteResult>;
  checkCitations(input: AgentCheckInput): Promise<AgentCheckResult>;
  /**
   * Checks `tokens` for this pairing against their live Documents without admitting a call or
   * recording activity (for Note replies, #3677, #3889). A token is rechecked only when its
   * Document's content hash changes; `stored` carries reply-local unconfirmed Citations persisted
   * on the turn.
   */
  citationsNow(
    tokens: readonly string[],
    stored?: ReadonlyMap<string, NoteCitation>,
  ): { report: AgentCheckedCitation; citation: Citation | null }[];
  /**
   * Reached Document ids and first two names (or Folder info) for a live `read_passages` or
   * quoting progress event; null when nothing is reached (#3677, #3977).
   */
  readNamed(ref: AgentReadNamedRef): AgentReadNamed | null;
  /** Opens a Citation in IncarnaMind's viewer, at its quote, in front: chat apps won't open links. */
  showCitation(input: AgentShowInput): Promise<AgentShown>;
  /** `after`: the last Note a list before named in its `left`, to list the older ones. */
  listMinds(input?: { after?: unknown }): Promise<AgentMindList>;
  readMind(input: AgentReadMindInput): Promise<AgentMindText>;
  /**
   * Changes a Note: at once in a Note this agent wrote, as a step the User can undo (#3371);
   * in any other, as changes that wait for the User (#352).
   */
  proposeChanges(input: AgentProposeInput, callId?: string): Promise<AgentProposed>;
  /** Lands reply-stream text opened by `<<note ¶0+>>` or `<<note ¶end+>>` into `mindId` (#4392). */
  landReplyWriting?(
    mindId: string,
    paragraph: NoteWritePlace,
    text: string,
    callId: string,
    control?: ReplyWritingLandControl,
  ): Promise<ReplyWritingLandResult>;
  /** Writes a new Note in one of the pairing's Folders (#3306): there at once, as the agent's text. */
  createMind(input: AgentCreateInput): Promise<AgentCreated>;
  /** Has a Note the agent wrote checked claim by claim against its Folder's Documents (#3317). */
  checkMind(input: AgentCheckMindInput): Promise<AgentMindCheck>;
  checkThisNote(signal?: AbortSignal): Promise<AgentThisNoteCheck>;
  /** The sentences of a Note the agent wrote, for it to judge with its own model (#3342). */
  checkMindYourself(input: AgentCheckYourselfInput): Promise<AgentCheckTask>;
  /** Marks the Note with the agent's results, each on the Citations IncarnaMind can confirm. */
  reportCheck(input: AgentReportInput): Promise<AgentReported>;
  /** Runs code over what the agent may read, in IncarnaMind's sandbox (#3363). */
  runAnalysis(input: AgentAnalysisInput, signal?: AbortSignal): Promise<AgentAnalysed>;
  /** Publishes a Canvas where the agent may write (#3406): its version 1. */
  publishCanvas(input: CanvasesInput): Promise<AgentCanvasTold>;
  /** A Canvas the agent reaches, its newest version's HTML a part at a time. */
  readCanvas(input: { canvasId?: unknown; offset?: unknown }): Promise<AgentCanvasText>;
  /** A Canvas's next version, built on the one the agent read. */
  updateCanvas(
    input: CanvasesInput & { canvasId?: unknown; version?: unknown },
  ): Promise<AgentCanvasTold>;
  /** What the User asked this agent from IncarnaMind beyond the line they sent, read once (#3419). */
  readRequest(input: AgentReadRequestInput): Promise<AgentReadRequest>;
  /**
   * Keeps a file the agent made, named by its path, as an item with its versions, and checks it
   * against the User's Documents (#3412).
   */
  handOverFile(input: { path?: unknown; folderId?: unknown }): Promise<AgentHandedFile>;
  /**
   * Writes a Word file of a Note or of the agent's Markdown with IncarnaMind's Word export, and
   * keeps it as a file the agent handed over (#3751).
   */
  saveAsWord(input: SaveAsWordInput): Promise<AgentWordFile & AgentToldCitations>;
  /** Reads a PowerPoint deck as slides and shapes with stable ids and version (#149 part 2). */
  readDeck(input: ReadDeckToolInput): Promise<object>;
  /** Proposes targeted changes to named shapes, cells, notes or chart series of a deck (#149 part 2). */
  proposeDeckChanges(input: ProposeDeckChangesInput): Promise<object>;
  /** Resolves sentence handles and inline quotes in a completed Note reply into durable tokens (#3753, #3889). */
  persistReplyCitations(reply: string): PersistedReplyCitations;
  /**
   * Read-only Citation preview for a streaming Note reply: holds back unfinished trailing handles,
   * turns complete verified handles into transient Citation tokens without writing to SQLite, and
   * strips unverified handles so raw handles never appear on screen.
   */
  previewReplyCitations(
    reply: string,
    cache?: Map<string, Citation | null>,
  ): PersistedReplyCitations;
}
