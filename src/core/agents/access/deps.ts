import type * as Y from "yjs";
import type { LiveDocument } from "../../../shared/citations";
import type { MessageKey, MessageParams } from "../../../shared/i18n/types";
import type { AnalysisRuntime, NamedFile, OpenNoteEditor, Pictures } from "../../adapters";
import type { CheckToStart } from "../../answers/checks/checkedFileNow";
import type { OmittedChosenDocuments } from "../../answers/checks/chosenScopeReach";
import type {
  CheckDraw,
  CheckShare,
  CheckTask,
  Judged,
  JudgedSentence,
  LandedCheck,
  SheetDeliveryStore,
} from "../../answers/checks/judgedOutside";
import type { MindCheckUsage, OutsideCheck } from "../../answers/checks/mindCheck";
import type { OnlyCheckApi } from "../../answers/checks/onlyScope";
import type { DirectRefs, ReferenceQuestionsApi } from "../../answers/checks/referenceQuestions";
import type { AnswerDocuments } from "../../answers/citations";
import type { Citing } from "../../answers/citing";
import type {
  AgentActivity,
  AgentCitationShown,
  AgentNoteChange,
  AgentOpened,
  AgentToolName,
  AskedSentence,
  CitationLocation,
  CitationRecheck,
  DocumentStatus,
  HandedFile,
  KeptCitationText,
  LibrarySource,
  Mind,
  RecordAiUseInput,
  SearchScope,
} from "../../api";
import type { CitedPlace } from "../../citedPages";
import type { CitationSource } from "../../documents";
import type { PlacedDocuments } from "../../documents/placed";
import type { SearchPage, WindowedPassage } from "../../documents/search";
import type { SearchToolParameters } from "../../documents/searchTool";
import type { WordMade, WordSaved, WordSource } from "../../exports/agentWordFiles";
import type { Language } from "../../language";
import type { LibraryLists } from "../../library/lists";
import type { NoteTranscript } from "../../meetings/oneItem";
import type { OutsideCallInfo } from "../../ownAiUsage";
import type { AiRequestPlace } from "../../usageEvents";
import type { AskedChecks, SingleSentenceCheckScope } from "../askedChecks";
import type { CanvasToolDeps } from "../canvases";
import type { AgentCitations } from "../citations";
import type { FileCiting } from "../citedFiles";
import type { HandedFileToolDeps } from "../handedFiles";
import type { AgentWallContext } from "../namedReadRich";
import type { OwnChangesAccess } from "../ownChanges";
import type { PassageCiteRegistry } from "../passageCites";
import type { InPartsDeps } from "../reportFileQuoteResolver";
import type { AgentRequests } from "../requests";
import type { ResultBound } from "../resultBound";
import type * as revise from "../reviseProposal";
import type { AgentReach, AgentWorkings, WorkOutDeps } from "../workings";
import type { AgentCheckRecord, CheckAsideDeps, CheckRuns, CheckSheets } from "./checkTypes";
import type { AdmittedPairing, Lent, ToldVersions } from "./noteTypes";
import type { PartPlan } from "./partPlan";
import type { UnkeptDeps } from "./unkeptDeps";

export interface AgentAccessDeps
  extends Partial<ReferenceQuestionsApi & Pick<WorkOutDeps, "wholeFile" | "unreadParts">>,
    CheckAsideDeps,
    OwnChangesAccess,
    UnkeptDeps,
    revise.MeetingNotes {
  /** The pairing, if it may call now; otherwise throws `AgentRefusedError`. */
  admit(pairingId: string): AdmittedPairing;
  /**
   * The pairing as it reaches now, for reading IncarnaMind's own record of it (a Citation it gave):
   * no use is recorded and nothing is told; throws `AgentRefusedError` once it is gone.
   */
  reachOf(pairingId: string): AdmittedPairing;
  /** The live Folders. */
  folders(): { id: string; name: string; parentId: string | null; keepInside: boolean }[];
  /** The walled Folder a Folder is behind, or is; null outside every wall. */
  wallOf(folderId: string): string | null;
  /** Shared wall gate and wording for a Note copy read by an outside agent; null when open. */
  wallWriting?(mindId: string): AgentWallContext | null;
  /** The Folder ids a pairing may be granted after Folder walls are applied. */
  foldersInScope(folderIds: readonly string[]): string[];
  /** A live Folder and the live Folders inside it up to the next wall, its own wall aside. */
  foldersInside(folderId: string): string[];
  /** The ids of the live Documents filed in exactly these Folders, never those inside them;
   * `NOT_IN_A_FOLDER_ID` stands for those in no Folder now.
   */
  documentsIn(folderIds: readonly string[]): string[];
  /**
   * Monotonic stamp of SQLite writes that can change reach: when unchanged between two checks of a
   * call, the Folders and Documents a pairing reaches haven't changed in SQLite (#3989).
   */
  reachVersion?(): number | string;
  /**
   * When every live Document is an open, searchable source with no walls, examples, missing files
   * or Note Transcripts, returns their count without building a 10,000-id scope array (#3989).
   */
  allOpenDocumentCount?(): number | null;
  /** Every live Transcript that belongs to a Note (#2528). */
  noteTranscripts(): readonly NoteTranscript[];
  /** Quoted text kept from unlinked Linked folders so Citations still stand (#4256). */
  keptCitationTexts?(): readonly KeptCitationText[];
  /** Indexes confirmed words in these live Meeting Transcripts, returning any whose text changed; undefined when none are live. */
  refreshLiveTranscripts(
    documentIds: readonly string[],
  ): Promise<readonly string[] | undefined> | undefined;
  /** A Transcript Document's text key as it stands now (#4392). */
  transcriptKeyNow?(documentId: string): string | null;
  /** How `report_check` reads a Document's text and looks for file quotes in parts (#4392). */
  fileQuotesInParts?: InPartsDeps;
  /** The search Answers use, without reranking, over these Documents. */
  search(
    query: string,
    documentIds: readonly string[],
    parameters: Partial<SearchToolParameters>,
    signal?: AbortSignal,
  ): Promise<WindowedPassage[]>;
  /**
   * One page of the agents' search, and what it matched in all (#3989), over the Documents
   * `documentIds` gives when asked: once the search can start, after any wait.
   */
  searchPage(
    query: string,
    documentIds: () => readonly string[],
    options: { perDocument?: number; offset: number; count: number; allOpen?: () => boolean },
  ): Promise<SearchPage>;
  /**
   * The Documents among these that could hold one of the phrases, each given by its words; null
   * when only reading every one can tell (#3989).
   */
  phraseDocuments(
    phrases: readonly (readonly string[])[],
    documentIds: readonly string[],
  ): ReadonlySet<string> | null;
  passage(passageId: string): WindowedPassage | null;
  passagesBetween(documentId: string, from: number, to: number): WindowedPassage[];
  citationSource(passageId: string): CitationSource | null;
  pageTexts: AnswerDocuments["pageTexts"];
  passagesCovering?: AnswerDocuments["passagesCovering"];
  /** Runs `run_analysis`'s code; absent where this computer can't run Python for IncarnaMind. */
  analysisRuntime?: AnalysisRuntime;
  /**
   * Reads a picture file an agent names for a Note, with the host's reader of the files agents
   * name (`CanvasFiles.readNamed`); absent where the host has none.
   */
  readNamed?(path: string, maxBytes: number): Promise<NamedFile>;
  /** Draws an agent's SVG picture as a PNG, as a chart is drawn for Word; absent where the host can't. */
  pictures?: Pictures;
  /** The interface language, which a chart reads its figures in. */
  language(): Language;
  /** The Library's lists of these Documents, Folders and notes alone, as `source` names them. */
  libraryLists(reach: AgentReach & { source: LibrarySource }): LibraryLists;
  /** The version of the Library's lists as a Note's own Check counts them, which its marks compare. */
  libraryVersion(mindId: string): string;
  citing: Pick<Citing, "citeQuote" | "locate"> & Partial<Pick<Citing, "citeUnit">>;
  /** A quote of a file an agent cites by its path (`FileCiting`, #3509). */
  citeFile: FileCiting["cite"];
  /** Whether the Document is a file an agent cited by its path, evidence for what cites it alone. */
  citedOutside(documentId: string): boolean;
  /** Every file an agent cited by its path (`citedOutside`). */
  citedFiles(): string[];
  /** Whether the Passage's Document is the User's own workings: an agent reads it and never cites it. */
  notCited(passageId: string): boolean;
  /** A Citation checked again against its Document as it is now. */
  recheck(input: {
    documentId: string;
    quote: string;
    pageFrom: number | null;
    pageTo: number | null;
    location?: CitationLocation | null;
  }): CitationRecheck;
  /** Records landed Citations so their Document pages are rendered in the background (#4256). */
  citationsMade?(citations: readonly CitedPlace[]): void;
  /** Shows a Citation in the viewer, the app in front. */
  show(place: AgentCitationShown): void;
  /** Opens what the agent made, in front where the User asked it from IncarnaMind (#3534). */
  opened(opened: AgentOpened): void;
  /** The Minds there are. */
  minds(): Mind[];
  /**
   * A file version's check (`file:<id>`, #4170) as a check reaches it: the file's Folder and name;
   * undefined for any other id. Never a Note: no Tool but a check's reads or writes it.
   */
  fileCheckTarget?(targetId: string): Mind | undefined;
  /** The Document a file's check (`file:<id>`) is of; null for a Canvas's. */
  checkedDocumentOf?(targetId: string): string | null;
  /**
   * Settles once the files saved again that the check searches are read, before an outside AI
   * starts it. Resolves with what it is told when the checked file itself was saved again.
   */
  savedAgain?(check: CheckToStart, stop?: AbortSignal): Promise<string | null>;
  /** The pairing that handed over the file a file's check (`file:<id>`) is of; null for any other. */
  handedPairing?(targetId: string): string | null;
  /** The examples' Minds: never the User's, so no share of everything reaches one in no Folder. */
  exampleNotes(): readonly string[];
  /** The Documents of the example whose Mind this is; null for a Mind that is no example's. */
  exampleDocuments(mindId: string): readonly string[] | null;
  /** The examples the User lent this pairing (`lentExamples`); set for each connection alone. */
  lent?(pairing: AdmittedPairing): Lent;
  /** The Mind a Mind was duplicated from; null for one that is no copy. */
  duplicatedFrom(mindId: string): string | null;
  /** These Documents' names and kinds, those that are live, in this order. */
  documentsNamed(
    documentIds: readonly string[],
  ): { id: string; name: string; kind: string; contentHash?: string; notRead?: string }[];
  /** Where the User keeps each file: what its folder says of its period, or tells it apart by. */
  placed?: PlacedDocuments;
  /** Exact stored filenames for unrenamed non-web Documents in `documentIds` (#4043). */
  documentFileNames?(documentIds: readonly string[]): ReadonlyMap<string, string>;
  /** Live non-missing Documents among `documentIds` with unread visible parts, in one query (#3962). */
  unreadPartial?(documentIds?: readonly string[]): { id: string; name: string; notRead: string }[];
  /** The Documents among `documentIds` with no Passages to read, in that order (#3970). */
  withoutPassages?(
    documentIds: readonly string[],
  ): { id: string; name: string; status: DocumentStatus }[];
  /** Every live Document with no Passages to read, without passing a 10,000-id scope array (#3989). */
  allWithoutPassages?(): { id: string; name: string; status: DocumentStatus }[];
  /** The languages of these searchable Documents, most common first (#3989). */
  searchableLanguages?(documentIds?: readonly string[]): { language: string; documents: number }[];
  /** The live Documents' names: what a Citation is shown with, when its Document was renamed since. */
  liveDocuments(): readonly LiveDocument[];
  /** Reads a Mind's Blocks, leaving it unloaded if it was. */
  mindBlocks<T>(mindId: string, look: (blocks: Y.XmlFragment) => T): T;
  /** True when a Mind's stored content came from a newer `CONTENT_SCHEMA_VERSION` (#4392). */
  mindReadOnly?: (mindId: string) => boolean;
  /** Changes a Mind's Blocks in one Yjs transaction, stored and sent to its open windows. */
  editMind<T>(mindId: string, change: (blocks: Y.XmlFragment) => T): T;
  /** Saves a Checkpoint of a Mind as it is, just before an agent's change applies there. */
  checkpoint(mindId: string): void;
  /** Records AI use entries for outside-agent changes accepted on the core path (#3839). */
  recordAiUse?(inputs: RecordAiUseInput[]): void;
  /**
   * Tells the windows of a Note an agent wrote, or changed at once (#3371). With `version`, the Note
   * as it is now is a version of the agent's: a conversation saves its own as its reply ends.
   */
  noteChanged(change: AgentNoteChange, version?: { pairingId: string; request: string }): void;
  /** Reaches a mounted editable Note editor in the host window for lossless immediate writes (#3839). */
  openNoteEditor?: OpenNoteEditor;
  /** Awaited once an admitted Tool call starts, before it runs; tests hold a call open here. */
  beforeCall?(tool: AgentToolName, summary: string): Promise<void> | void;
  /** A Mind as Markdown, each Citation's footnote as `footnote` words it (see ../exports). */
  mindMarkdown: import("./plainNoteRead").MindMarkdown;
  /** Live Document ids of a Note's chosen Search scope, or null when unscoped: `search` default only (#4275). */
  noteSearchScope?(mindId: string): readonly string[] | null;
  /** Whether every Document named by a check mark's chosen Search scope lies within `reach` (#4275). */
  chosenScopeWithin?(mindId: string, chosen: SearchScope, reach: ReadonlySet<string>): boolean;
  /** Counts chosen Documents dropped from a Note's Search scope as deleted or walled (#4292). */
  chosenScopeOmitted?(mindId: string): OmittedChosenDocuments;
  /** A new, empty Mind in a Folder, or in none; with no `title`, its text names it. */
  createMind(title: string, folderId: string | null): Mind;
  /** How many Notes the pairing wrote since `since` (ISO 8601, UTC). */
  notesWrittenSince(pairingId: string, since: string): number;
  /**
   * A Note's Check of what it hasn't checked yet, on the Note's model, asking the User nothing and
   * searching none but `documentIds`, the Documents the agent may read, counting only
   * `libraryLists` when given (#2525).
   */
  checkNote(
    mindId: string,
    documentIds: readonly string[],
    libraryLists?: LibraryLists,
  ): Promise<OutsideCheck>;
  /**
   * A Note's sentences that hold no result yet, or with `every` all it judges, results or not, when
   * its Check searches none but `documentIds`; with `runKey`, none that run ended with evidence it
   * couldn't keep. With `every`, `apart` names the task apart from another check's of the same
   * sentences.
   */
  checkTask(
    mindId: string,
    documentIds: ReadonlySet<string>,
    every?: boolean,
    libraryVersion?: string | null,
    draw?: CheckDraw,
    peek?: boolean,
    runKey?: string,
    apart?: string,
    direct?: DirectRefs,
  ): Judged<CheckTask>;
  givenContext?(mindId: string, task: string, n: number): string | undefined;
  /** Reads a workbook Note's resolved sheets and framing rows without drawing or altering tasks (#3974). */
  checkSheets?(
    mindId: string,
    documentIds: ReadonlySet<string>,
    libraryVersion?: string | null,
    allDocuments?: boolean,
  ): Judged<CheckSheets>;
  /** Core-owned per-task sheet delivery store shared across connections of a run (#3974). */
  sheetDelivery?: SheetDeliveryStore;
  /**
   * Called before `documentIds` are searched for a task's sentences; call what it returns once the
   * sentences were given with what the search found (#5036).
   */
  searching?(mindId: string, task: string, documentIds: ReadonlySet<string>): () => void;
  /** Marks a task's sentences with what the agent `agent` judged of them. */
  landJudged(
    mindId: string,
    documentIds: ReadonlySet<string>,
    agent: string,
    task: string,
    judged: readonly JudgedSentence[],
    libraryVersion?: string | null,
    share?: CheckShare,
    runKey?: string,
    sessionReadIds?: readonly string[] | null,
    narrow?: SingleSentenceCheckScope,
    reportedModel?: string | null,
    allDocuments?: boolean,
  ): Judged<LandedCheck>;
  /** Gives the sentences a drawn task holds with no result back to its share, for another draw. */
  giveBack(task: string, share: CheckShare, redoIds?: ReadonlySet<string>): void;
  /** Keeps a drawn task's first `kept` sentences and gives the rest back to its share. */
  trim(mindId: string, task: string, share: CheckShare, kept: number): void;
  /** Keeps only the listed sentence numbers on an own-check task (for bounded pages, #3941). */
  keepTaskOnly(mindId: string, task: string, ns: readonly number[]): void;
  /** Matches `only` sentence excerpts and checks kept-task freshness (#4036). */
  onlyCheck?: OnlyCheckApi;
  /** Marks sentences that exceed one bounded result as Not checked ("too-long") (#3941). */
  markTooLong(
    mindId: string,
    documentIds: ReadonlySet<string>,
    agent: string,
    task: string,
    ns: readonly number[],
    libraryVersion?: string | null,
    share?: CheckShare,
    allDocuments?: boolean,
  ): Judged<number>;
  /**
   * What a Note's checks found, sentence by sentence, as its check record lists them for an agent
   * that reaches `reach` and the Library lists at `libraryVersion` (null when it has no grant).
   */
  checkRecord(
    mindId: string,
    reach: ReadonlySet<string>,
    libraryVersion?: string | null,
  ): Promise<AgentCheckRecord>;
  /** The Checks agents started, shared by every connection (`createCheckRuns`). */
  checkRuns: CheckRuns;
  /** What IncarnaMind worked out for agents, shared by every connection (`createAgentWorkings`). */
  workings: AgentWorkings;
  /** What each pairing was told of each Note, by `versionKey`, shared by every connection. */
  versions: Map<string, ToldVersions>;
  /** Pairing-scoped sentence Citation handles shared across connections (#3753). */
  passageCites?: PassageCiteRegistry;
  /** `CHECK_WAIT_MS`, unless a test waits less. */
  checkWaitMs?: number;
  /** Eval-only: override `WORKBOOK_CELL_PAGE_CAP` (#4232). */
  workbookCellPageCap?: number;
  /** Eval-only: override the first-draw sentence cap on shared Checks (#4036). */
  checkFirstDraw?: number;
  /** Eval-only: limit the small first draw to the first arriving session on a shared Check (#4036). */
  checkFirstDrawFirstSessionOnly?: boolean;
  /** Whether what is written is checked as it lands (Settings › AI), else it waits for the User's Check. */
  checksWritten(): boolean;
  citations: AgentCitations;
  /** The connected AI program's result-size bound (#3941); defaults to `DEFAULT_RESULT_BOUND`. */
  resultBound?(pairingId: string): ResultBound;
  /**
   * Exclusive UTF-8 byte limit that a Transcript put into a Write notes request stays strictly
   * under (#4341); undefined: it goes when `resultBound` holds it whole.
   */
  transcriptPreloadBytes?(pairingId: string): number | undefined;
  /**
   * The connected AI program's bound of a part of Documents (#3970), else `resultBound`'s;
   * `started`: IncarnaMind started the program for a Note's conversation.
   */
  partBound?(
    pairingId: string,
    started: boolean,
    startedVersion?: string | null,
    deliveryVerified?: boolean,
  ): ResultBound;
  /**
   * By pairing and handle, the plans counted for the requests the app hands over from a Note, which
   * the run's own connection reads with (#3970).
   */
  handedPlans?: Map<string, Map<string, PartPlan>>;
  /** The requests the User made of their own AI, kept for each agent to read once (./requests). */
  requests: Pick<AgentRequests, "ofPairing" | "markRead" | "forMind"> &
    Partial<Pick<AgentRequests, "byId">>;
  /** Whether a stored app-link fix request's quote may still be delivered to `pairingId` (#4059). */
  allowFixQuote?(pairingId: string, mindId: string, sentence: AskedSentence): boolean;
  /** The checks the User asked of an agent, for a Note it may not have written (./askedChecks). */
  askedChecks: Pick<AskedChecks, "holds" | "end" | "recordReportRefusal" | "clearReportRefusals"> &
    Partial<Pick<AskedChecks, "runId">>;
  /** Keeps a call for the pairing's activity list, with the request it read. */
  record(activity: Omit<AgentActivity, "id" | "at" | "request">, requestId?: string): void;
  /** A message in the interface language. */
  say(key: MessageKey, params?: MessageParams): string;
  /** Milliseconds, for how long a call took. */
  clock(): number;
  /** Now, ISO 8601, UTC. */
  now(): string;
  /** A new random id, for a request of changes and the Proposals it writes. */
  newId(): string;
  reportError(error: unknown): void;
  /** The Canvases outside agents publish (#3406). */
  canvases: CanvasToolDeps["canvases"];
  /** Tells the windows an agent published a Canvas, or a new version of one. */
  canvasChanged: CanvasToolDeps["canvasChanged"];
  doneSince: CanvasToolDeps["doneSince"];
  /** The files outside agents hand over (#3412). */
  handedAt: HandedFileToolDeps["handedAt"];
  /** The Note of a handed-over file's newest version that has one, by the file's id; null for none. */
  handedNote(fileId: string): string | null;
  /** The handed-over file id whose check Note is `mindId`, or null. */
  handedFileOfMind?(mindId: string): string | null;
  handOver: HandedFileToolDeps["handOver"];
  handedCheck: HandedFileToolDeps["handedCheck"];
  /** Hand-overs taking turns, shared by every connection (`createHandOverTurns`). */
  handOverTurns: HandedFileToolDeps["handOverTurns"];
  /**
   * A Word file as Export › Word writes one, with the User's choices for it, dated `at` (#3751),
   * unless it would name a Document `reaches` says the agent can't read.
   */
  wordFile(
    source: WordSource,
    at: string,
    reaches: (documentId: string) => boolean,
  ): Promise<WordMade>;
  /** Saves that file in the Output location, as Export › Word saves its own; `asks` the User only when they are at the window. */
  saveWordFile(
    source: WordSource,
    fileName: string,
    data: Uint8Array,
    asks: boolean,
  ): Promise<WordSaved>;
  /** Reads a `.pptx` Document's metadata, current Folder placement, and handed-over owner (#149 part 2). */
  deckDocument?(documentId: string): {
    id: string;
    name: string;
    kind: string;
    contentHash?: string;
    currentFolderIds: readonly string[];
    handed: { pairingId: string } | null;
  } | null;
  /** Reads a `.pptx` Document's current bytes for `read_deck` (#149 part 2). */
  readDeckBytes?(documentId: string): Promise<Uint8Array>;
  /** Queues an AI Proposal for targeted deck edits (#149 part 2). */
  proposeDeckChanges?(input: {
    documentId: string;
    agentName: string;
    pairingId: string;
    version: string;
    summary: string;
    changes: readonly import("../../exports/pptxPatch/deckChanges").DeckChange[];
    stillAllowed?: () => void;
  }): Promise<import("../../decks/proposals").DeckProposal>;
  /** Records a non-grant (outside agent) tool call for `ai_request_ended` and `check_run` usage tracking (#4048). */
  onOutsideCall?(info: Omit<OutsideCallInfo, "client">): void;
  /** Records a new file or version handed over through `hand_over_file` (#4048). */
  onHandedFile?(kind: HandedFile["kind"], from: AiRequestPlace): void;
  /** Records a settled `check_mind` run triggered by an agent (#4048). */
  onOutsideMindCheck?(input: {
    pairingId: string;
    startedBy: "conversation" | "outside_agent";
    usage: MindCheckUsage;
  }): void;
  /** The Note id of an active outside-agent fix ask for `pairingId`, or null (#4048). */
  fixAskMindOf?(pairingId: string): string | null;
  /** Records a landed change that came from "Ask your AI to fix" (#4048). */
  onFixAskLanded?(requestId: string): void;
}
