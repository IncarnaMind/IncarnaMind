/**
 * What an outside agent can do with IncarnaMind (#351): the one interface
 * every way in uses, the MCP server now (./mcp), and a command line or an ACP
 * host later. Each call comes from a pairing and is untrusted input, so it is
 * checked here, not in the transport: the pairing must still exist,
 * connecting agents be on, Local mode off and the User's consent in place,
 * and it reaches only the Documents in the pairing's Folders and those
 * Folders' Minds, and, if Not in a Folder is one of them, the Documents in no
 * Folder at the time of each call and the Minds there the pairing wrote itself
 * (#3364), never another's; given all of the User's Documents and Notes, it
 * reaches every Folder outside a wall at the time of each call, and every Mind
 * in no Folder but the examples (#3544). Where a result can read as "nothing is
 * there", it says in one line, naming nothing, when the User has more than the
 * pairing reaches (`holdsMore`). Nothing here writes the User's Documents
 * directly: `propose_deck_changes` queues a waiting deck Proposal that writes
 * only when the User confirms it (ADR-0010, 2026-11-25), and a Mind changes
 * only through `propose_changes`, which the User allows per pairing and whose
 * changes wait for them as Proposals (#352, ./proposals). With the same leave
 * `create_mind` writes a new Mind (#3306):
 * it changes none there is, so it doesn't wait. In a Mind the pairing wrote
 * itself, its changes apply at once, each a step the User can undo after a
 * Checkpoint (#3371, ./ownChanges).
 *
 * `run_analysis` works a figure out for it, over what it may read alone, with the code
 * IncarnaMind's own check runs (./workings, #3363); a figure it works out itself from numbers
 * Passages give, it hands back with its working, which IncarnaMind confirms (#3393).
 *
 * Only IncarnaMind mints a Citation (./citations): a quote is checked first,
 * by the Citation check Answers use, and gets a token only once found. A
 * search returns each Passage with a ready token for its best-matching
 * sentence, so an agent can cite without a second call. Every call is recorded for the
 * pairing's activity list.
 */

import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { turnWaits } from "../../shared/askedChanges";
import { type ProposalSummary, summarizeProposalChanges } from "../../shared/changeSummary";
import { type LiveDocument, liveDocumentOf, withShownName } from "../../shared/citations";
import { CHANGE_CHARS, givenChange } from "../../shared/claimChange";
import { formatFullDateTime } from "../../shared/dates";
import { unitsOf } from "../../shared/i18n/join";
import { isListedMind } from "../../shared/listedMinds";
import { mindName } from "../../shared/naming";
import { recordStaging } from "../../shared/proposalRollback";
import {
  aiUseOfAccepted,
  changeKinds,
  decisionsOn,
  outOfDateProposals,
  pendingProposals,
  proposalRequestOf,
  recordProposalRequest,
  resolveProposals,
  waitingChanges,
} from "../../shared/proposals";
import { stableJson } from "../../shared/stableJson";
import type { OpenNoteEditor } from "../adapters";
import { uncheckedCount } from "../answers/checks/checkTask";
import { isMarkScopeBeyondReach, omittedChosenNotices } from "../answers/checks/chosenScopeReach";
import {
  type CheckNumbering,
  type CheckShare,
  type Judged,
  type JudgedSentence,
  type LandedCheck,
  NOTHING_LEFT_TASK,
  type SheetDeliveryRecord,
  type SheetDeliveryStore,
} from "../answers/checks/judgedOutside";
import { OTHER_AMOUNT } from "../answers/checks/leftOutCites";
import * as narrowCheck from "../answers/checks/narrowCheck";
import type { OnlyScope } from "../answers/checks/onlyScope";
import { estimateTokens } from "../answers/context";
import {
  type AgentActivity,
  type AgentHandedFileInfo,
  type AgentOpened,
  type AgentSavedFile,
  type AgentToolName,
  CITATION_NODE,
  type Citation,
  type CitationRecheck,
  type Effect,
  type Mind,
  NOT_IN_A_FOLDER_ID,
} from "../api";
import { notReadSummary } from "../documents/notRead";
import type { WindowedPassage } from "../documents/search";
import { isRecord, MindReadOnlyError } from "../errors";
import { isLeftOut } from "../leftOut";
import type { CheckReportUsage, CheckVerdictEntry } from "../ownAiUsage";
import { createAccessAnalysis } from "./access/analysis";
import type { AccessStage1, AccessStage2, AccessStage3, AccessStage4 } from "./access/base";
import { createCallFormat } from "./access/callFormat";
import {
  ACTIONABLE_CHANGE_NOT_KEPT,
  askedChangeApplies,
  countedBy,
  countsOf,
  EXPLAIN_IN_LINES,
  EXPLAIN_TOO,
  NOT_KEPT_LINES,
  paragraphStretches,
  parseChanges,
  takenOutLine,
} from "./access/changeParse";
import { countsByRequest, countsMoved, removedStillShown } from "./access/changeResults";
import { createCheckDirect } from "./access/checkDirect";
import { createCheckEntry } from "./access/checkEntry";
import { createCheckedItem } from "./access/checkedItem";
import { createCheckedNote } from "./access/checkedNote";
import { createCheckFacts } from "./access/checkFacts";
import {
  aloneDrawnPart,
  fitDirectPending,
  fitPendingOptional,
  frameParts,
  framesOf,
  trimClaimedOptional,
  trimEntriesOptional,
} from "./access/checkFrames";
import { createCheckRunState } from "./access/checkRunState";
import { createCheckShare } from "./access/checkShare";
import { createCheckSheets } from "./access/checkSheets";
import { createCheckTargets } from "./access/checkTargets";
import type {
  AgentCheckedNote,
  AgentCheckFrame,
  AgentCheckPassage,
  AgentCheckSentence,
  AgentCheckTask,
  AgentReported,
  CheckEnd,
  DirectCheck,
  DirectPage,
  DrawnPart,
  DrawnTask,
  Redo,
  SheetsBuild,
} from "./access/checkTypes";
import { createCitationAdvice } from "./access/citationAdvice";
import { createCitationCore } from "./access/citationCore";
import { createCitationInline, type ResolvedInlineFiles } from "./access/citationInline";
import { createCitationsNow } from "./access/citationsNow";
import { createCitationTell } from "./access/citationTell";
import { createCitationTokens, type PendingAdvice } from "./access/citationTokens";
import { createAccessCite } from "./access/cite";
import {
  FOR_CHAT,
  INLINE_EXCERPT_BUDGET,
  MAX_AROUND,
  MAX_DRAFT_CHARS,
  MAX_LISTED_DOCUMENTS,
  MAX_LISTED_PART_CHARS,
  MAX_PART_PLANS,
  MAX_PHRASE_PAGE_DOCUMENTS,
  MAX_QUOTE_CHARS,
  MAX_REPORTED_SENTENCES,
  MAX_UNCITED,
  PART_BATCH,
  PIECE,
  READ_DOCUMENTS,
  REFUSED_SENTENCE_CHARS,
  ROW_NAME_CHARS,
  ROWS_NOT_GIVEN,
  SUMMARY_CHARS,
  WORKINGS_NOT_CITED,
} from "./access/constants";
import { createConversationHeldPages } from "./access/conversationHeldPage";
import { createAccessDeckCanvasTools } from "./access/deckCanvasTools";
import type { AgentAccessDeps } from "./access/deps";
import { createDraftTarget } from "./access/draftTarget";
import { createAccessHandedTool } from "./access/handedTool";
import type { AgentAccess } from "./access/interface";
import { createNoteCreate } from "./access/noteCreate";
import { createNotePaging } from "./access/notePaging";
import { createNoteReadWrite } from "./access/noteReadWrite";
import { createNoteTold } from "./access/noteTold";
import type {
  AdmittedPairing,
  AgentHeldCall,
  AgentMindList,
  AgentProposeInput,
  ChangeCounts,
  Done,
} from "./access/noteTypes";
import {
  type CountedDocument,
  type DocumentState,
  joinedWindows,
  type LaterParts,
  type PartEntry,
  type PartPlan,
  type PartRange,
  type PartsAsked,
  PHRASE_SCAN_SLICE_MS,
  PLAN_HANDLE_LENGTH,
  SOME_PLAN,
  samePlan,
  WIDEST,
} from "./access/partPlan";
import {
  hasUnlentExamples,
  holdsMore,
  lentExamples,
  oncePerStretch,
  reachedFolders,
  sharesAll,
} from "./access/reach";
import { createReadDocument, type NamedReadable } from "./access/readDocument";
import { createReadPartOf } from "./access/readPartOf";
import { createReadParts } from "./access/readParts";
import { createReadState } from "./access/readState";
import { createReadTools } from "./access/readTools";
import type {
  AgentCheckedCitation,
  AgentPartResult,
  AgentPhraseResult,
  AgentReadInput,
  AgentReadRequest,
  AgentSearchInput,
} from "./access/readTypes";
import { createAccessScope } from "./access/scope";
import { createAccessSearch } from "./access/search";
import * as selectionWrite from "./access/selectionWrite";
import { createAccessShow } from "./access/show";
import {
  bestSentence,
  brief,
  callFor,
  clip,
  comparableName,
  comparePaths,
  joinLeft,
  needsLook,
  newestFirst,
  uncitedIn,
} from "./access/text";
import { createAccessWordTool } from "./access/wordTool";
import { type Looking, lookingParts } from "./ask";
import { askedAgain } from "./askedAgain";
import {
  type CallHears,
  type CallStarting,
  type RunGrant,
  replyTurnIdOf,
  type SingleSentenceCheckScope,
} from "./askedChecks";
import { canvasReached } from "./canvases";
import { claimSharedDraw, conversationCheckDraw } from "./checkFirstDraw";
import { checkRulesCallbacks } from "./checkRulesCallbacks";
import { createCheckRulesTracker, type PageRules, type RulesWay } from "./checkRulesPaging";
import { matchCitationParagraphs } from "./citationAdvice";
import { citationOf } from "./citationAttributes";
import { CITATION_TOKEN, citeTag, randomCiteCode, uncheckedCitation } from "./citations";
import { cantCheckScanPlaces, recordLandedCitations } from "./citedPlaces";
import { findReportableInlineTags } from "./codeSpanReports";
import { conversationFilesAccessFields } from "./conversationFilesPrompt";
import { allDocumentsOfGrant, cleanWrittenOf } from "./conversationFilesSession";
import { figureAsksTold } from "./figureAsksTold";
import { createGivenHandles } from "./handleRepair";
import {
  findInlineQuoteTags,
  parseSentenceHandle,
  rewriteInlineQuoteTags,
  type SentenceRef,
  sentenceRefKey,
  sentenceRefTag,
} from "./inlineCitations";
import { touchedRewriteIds } from "./keptBlockMatch";
import type { AgentMindText, AgentReadMindInput } from "./mcpReadMind";
import { prepareMeetingWrite, reportMeetingWrite } from "./meetingNotesGuard";
import { howBeside } from "./monthFiles";
import { takenOutBeyond } from "./movedNames";
import { changeEndOf, nextKnownNames, resolveChangeEnd } from "./namedNotePlaces";
import {
  buildCheckReportUsage,
  createNewerVersionCheckStopper,
  diskFullReport,
  newerVersionStopReport,
  stoppedCheckMindId,
} from "./newerVersionCheck";
import { type AskedChange, isFirstWriteAddOnly, placeChanges, type Say } from "./noteWritePlace";
import { invalidNoteWrite, noteWriteProblemForTool } from "./noteWriteRefusal";
import { resolveBuiltOnTold } from "./noteWriteVersion";
import {
  createOtherLanguageSearch,
  languageNames,
  languagesInFolder,
  startOfNote,
} from "./otherLanguageSearch";
import {
  type CheckHolds,
  frameHolds,
  type JudgingRules,
  OWN_VERDICTS,
  type OwnVerdict,
  RULES_GIVEN,
  rulesGivenLine,
} from "./ownCheck";
import { areMonthsOfOne } from "./ownPeriodPassages";
import { workedFrom } from "./ownWorking";
import { createPassageCiteRegistry, HANDLE_STAND_IN, sentenceTag } from "./passageCites";
import { citeSpansOf, type PassageSentenceSpan } from "./passageSentences";
import { createCheckTurns, inCheckTurnGuarded } from "./passagesWithPauses";
import {
  createPassageWindowFormatter,
  excerpt,
  PASSAGE_CHARS,
  sameNamedFolders,
} from "./passageWindowFormat";
import { type DocumentHits, documentHits } from "./phraseMatches";
import { type PhraseSentence, readPhraseSentences } from "./phraseScan";
import {
  type PhrasePageEntry,
  planScan,
  rememberScan,
  resumeScan,
  type ScannedPhraseDoc,
} from "./phraseScanState";
import { NOTE_PICTURE_LIMITS } from "./pictures";
import {
  activatePreloadOffer,
  giveBackHeldTasks,
  runSilentPreload,
  type SilentPreloadState,
} from "./preloadCheckTask";
import { createAccessPreloadStates } from "./preloadMeetingTranscript";
import { namedNote, proposeNamed, settledOf, writtenByChange } from "./proposals";
import {
  annotateCitationParagraphs,
  buildNoteChangedPayload,
  buildProposeDone,
  buildProposeResultBody,
  collectProposeDocIds,
  nothingLeftHow,
} from "./proposeFormat";
import { checkProposeHold, hasNamedUpdate } from "./proposeHold";
import type { RunCallDeclaredScope, RunCallRead } from "./readCoverage";
import { type AgentReadManyPassagesResult, createReadOnePassage } from "./readOnePassage";
import {
  MAX_PARTED_CHARS,
  ONE_READ_TOKENS,
  type PartDocument,
  planParts,
  wordsPrint,
} from "./readParts";
import { createReadManyPassages } from "./readPassageIds";
import { directLookups, referencesBeside } from "./referencesBeside";
import { AgentRefusedError, NotReachedError, StoppedCall, text, whole } from "./refusals";
import { NEWER_VERSION_WRITE_TOOLS, type ReplyWritingLandControl } from "./replyWritingTypes";
import {
  citesOfReport,
  givenReason,
  isNumbered,
  parseOpeningFlag,
  parseSumIds,
  parseWorkedCiteInput,
  type ReportCiteInput,
  writtenByRun,
} from "./reportCheckInputs";
import {
  classifyReportEvidence,
  droppedCitesOf,
  outcomeFromKeptToken,
  outcomeFromLiveHandle,
  placeOfResolve,
  type ReportCiteOutcome,
  saysSomething,
} from "./reportCiteOutcome";
import { parseReportFileQuote } from "./reportFileQuote";
import { refreshQuotedLiveTranscripts } from "./reportFileQuoteLive";
import { conversationFileQuotes } from "./reportFileQuoteResolver";
import { createMovedFiles } from "./reportMovedFiles";
import { createFixSliceGate, redactFixText as gateFixText } from "./requestSentenceGate";
import type { KeptRequest, RequestFixQuote, RequestNamed, RequestPaged } from "./requests";
import { createRestOfSource } from "./restOfSource";
import {
  DEFAULT_RESULT_BOUND,
  fitInWindows,
  fitWhile as fitWhileBound,
  type JsonSize,
  jsonSize,
  type ResultBound,
  resultFits as resultFitsBound,
  safeSlice,
  sizesAdded,
} from "./resultBound";
import * as revise from "./reviseProposal";
import type { partReadCursor, ReadCursor } from "./runCallTypes";
import { landOnRuns, type SentenceRun } from "./runSource";
import { withoutScaleSlips } from "./scaleSlipResults";
import { sessionReadsOf } from "./sessionReads";
import {
  addCoveredRange,
  buildSheetFramingPlan,
  firstUncoveredOffset,
  flattenFramingSheets,
  orderFramingSheets,
  packWorkbookSheets,
  rowsWithoutFiguresOf,
} from "./sheetParts";
import {
  MAX_SHORT_HANDLE_SENTENCES,
  SHORT_CHECK_STAND_IN,
  shortSentenceTag,
} from "./shortCiteHandles";
import { recordToolDisclosure } from "./toolDisclosure";
import { assertUpdateCitationScope } from "./updateCitationGuard";
import { withNamedWords } from "./updateCitationSpan";
import { boundBeside, fitFigurePage } from "./workbookFigurePages";
import {
  alignWorkbookRowBoundary,
  fitWorkbookDirectSheetCount,
  fitWorkbookTaskPage,
  hasWorkbookCells,
} from "./workbookPageSize";
import { createWorkbookSheetTracker, prioritySheetsFor } from "./workbookSheetReuse";
import { createWorkOut } from "./workings";

export {
  type AgentCheckCounts,
  type AgentCheckedClaim,
  type AgentCheckedClaimPart,
  type AgentCheckedNote,
  type AgentCheckFrame,
  type AgentCheckMindInput,
  type AgentCheckPassage,
  type AgentCheckSentence,
  type AgentCheckTask,
  type AgentCheckYourselfInput,
  type AgentLookSentence,
  type AgentMindCheck,
  type AgentReported,
  type AgentReportInput,
  type AgentThisNoteCheck,
  type CheckRuns,
  createCheckRuns,
  type DirectCheck,
} from "./access/checkTypes";
export {
  CHECK_WAIT_MS,
  MAX_AROUND,
  MAX_CHANGE_CHARS,
  MAX_CHANGES,
  MAX_CHECKED_CLAIMS,
  MAX_CHECKS_AN_HOUR,
  MAX_CITES,
  MAX_DRAFT_CHARS,
  MAX_LISTED_DOCUMENTS,
  MAX_NOTES_AN_HOUR,
  MAX_UNCITED,
  MIND_PAGE_CHARS,
  READ_PART_TOKENS,
  SEARCH_PAGE_SIZE,
  SEARCH_PASSAGES_PER_RESULT,
} from "./access/constants";
export type { AgentAccessDeps } from "./access/deps";
export type { AgentAccess } from "./access/interface";
export type {
  AdmittedPairing,
  AgentChange,
  AgentCreated,
  AgentCreateInput,
  AgentHeldCall,
  AgentMindList,
  AgentProposed,
  AgentProposeInput,
  Done,
  Lent,
  ToldVersions,
  VisualLeftOut,
} from "./access/noteTypes";
export type { DocumentState, PartPlan } from "./access/partPlan";
export {
  deckReachedByPairing,
  documentsForPairing,
  documentsReadBy,
  filedReach,
  holdsMore,
  lentExamples,
  pairingReaches,
  reachedFolders,
  sharesAll,
} from "./access/reach";
export type {
  AgentAnalysisInput,
  AgentCanvasTold,
  AgentCheckedCitation,
  AgentCheckInput,
  AgentCheckResult,
  AgentCited,
  AgentCiteInput,
  AgentCiteResult,
  AgentPartResult,
  AgentPassage,
  AgentPhraseResult,
  AgentPhraseSentence,
  AgentReadInput,
  AgentReadRequest,
  AgentReadRequestInput,
  AgentReadResult,
  AgentSearchInput,
  AgentSearchResult,
  AgentShowInput,
  AgentShown,
  AgentToldCitations,
} from "./access/readTypes";
export { forgetTold, sentencesOf } from "./access/text";
export { CONVERSATION_CHECK_PAGE_SENTENCES } from "./checkFirstDraw";
export { AgentRefusedError } from "./refusals";
export type { AgentMindText, AgentReadManyPassagesResult, AgentReadMindInput };
/** The most characters of a Passage a result carries. */
export { PASSAGE_CHARS };

/**
 * The core interface for one pairing's calls. `checkRun`: the connection is a check the User
 * pressed, started by IncarnaMind (./askedChecks): it takes only the check's Tools, for that Note
 * alone, and reads only the pairing's Folders, never a file by its path.
 */
export function createAgentAccess(
  shared: AgentAccessDeps,
  pairingId: string,
  grant?: RunGrant,
  askedIn: string | null = null,
): AgentAccess {
  // What is lent, and which Notes are the examples, are read once for each stretch of a call that
  // runs without waiting: its loops ask for them once a Note and once a Transcript, and nothing they
  // read can change before the call next waits.
  const exampleNotes = oncePerStretch(() => shared.exampleNotes());

  const reach = { ...shared, exampleNotes };

  const lent = oncePerStretch((pairing: AdmittedPairing) =>
    lentExamples(reach, pairing, { grant, askedIn }),
  );

  const deps: AgentAccessDeps = { ...reach, lent };

  // What a background check is given is parts of one text, as a long read's are (#4232).
  const bound =
    (grant?.kind === "check" ? deps.partBound?.(pairingId, false) : undefined) ??
    deps.resultBound?.(pairingId) ??
    DEFAULT_RESULT_BOUND;

  const currentPartBound = () =>
    deps.partBound?.(
      pairingId,
      grant?.kind === "conversation",
      grant?.kind === "conversation" ? grant.programVersion?.() : undefined,
      grant?.kind === "conversation" ? grant.partDeliveryVerified?.() : undefined,
    ) ?? bound;

  const resultFits = (value: object) => resultFitsBound(value, bound);

  const fitWhile = <R extends object>(total: number, build: (count: number) => R) =>
    fitWhileBound(total, build, bound);

  const registry = deps.passageCites ?? createPassageCiteRegistry();

  // A slipped handle is compared only with what this conversation or connection was given (#4131).
  const givenHere = createGivenHandles();

  const given = () => (grant?.kind === "conversation" && grant.givenHandles?.()) || givenHere;

  const passageCites: typeof registry = {
    ...registry,
    indexPassage: (...args) => {
      const entry = registry.indexPassage(...args);
      given().add(entry);
      return entry;
    },
  };

  const t: Say = (key, params) => deps.say(key, params);

  /**
   * The requests of this run whose changes the window that asked applies once the request ends
   * (ADR-0034): the Note reads with them in, so the agent never sees its change as not landed.
   */
  const ownPending = new Set<string>();
  const lastRead: AccessStage1["lastRead"] = { request: null };

  /** A reply's tokens as last read in their Document, by the content they were read in (#3677). */
  const rechecked = new Map<string, { hash: string | null; now: CitationRecheck }>();

  /** This connection read a request the User made from IncarnaMind: what it makes then opens in front. */
  let askedFromIncarnaMind = false;
  const requestRead = ({ mindId, sentences }: KeptRequest, selected: string) => {
    askedFromIncarnaMind = true;
    const words = [...sentences.map((each) => each.sentence), ...selected.split("\n")];
    lastRead.request = mindId === null ? null : { mindId, words };
  };

  const opened = (item: AgentOpened["item"]) => deps.opened({ item, front: askedFromIncarnaMind });

  const pictureLimit = { max: NOTE_PICTURE_LIMITS.bytes / (1024 * 1024) };

  // These three return full raw citations from their helper and apply `tellCitations` + `fitResult` outside `call`.
  const RAW_BEFORE_TELL: ReadonlySet<AgentToolName> = new Set([
    "save_as_word",
    "publish_canvas",
    "update_canvas",
  ]);

  const sessionReads = sessionReadsOf(grant);

  const noteSessionRead = sessionReads.note;

  const markSessionUnknown = sessionReads.markUnknown;

  const conversationFiles = grant?.kind === "conversation";

  const internalProposeInputs = new WeakMap<AgentProposeInput, ReplyWritingLandControl | null>();

  const otherLanguages = createOtherLanguageSearch(
    languagesInFolder(deps, (folderIds) => searchScopeOf(deps.admit(pairingId), folderIds)),
    startOfNote(deps),
  );

  const rulesTracker = createCheckRulesTracker({
    languages: (mindId, folderId) => languageNames(otherLanguages.languages(mindId, folderId)),
    bound,
    fits: resultFits,
    withNarrowRules: (rules) => narrowCheck.withNarrowRules(rules, grant),
    ...(grant?.kind === "check" && { sessionRules: () => grant.sessionRules?.() }),
    joinLeft,
    t,
    newTask: () => deps.newId(),
    ...(conversationFiles && {
      conversationFiles: true,
      libraryDir: () => grant.libraryDir?.() ?? null,
    }),
  });

  const howFor = rulesTracker.howFor;

  const checkedItem = createCheckedItem(deps, grant);

  const preloads = createAccessPreloadStates<JudgingRules, WindowedPassage>({
    pairingId,
    readDocumentsEffect: READ_DOCUMENTS,
    clipSummary: (title) => clip(title, SUMMARY_CHARS),
    checkReach: () => checkReach(deps.admit(pairingId)),
    readReach: () => new Set(scopeOf(deps.admit(pairingId), undefined)),
    // Write notes is a request the app composes, so the files path gets its Transcript too, as
    // data with no sentence handles, since that path cites nothing by handle (#4392).
    canReadPassages: () => !grant || conversationFiles || grant.tools.includes("read_passages"),
    readWhole: async (documentId) => {
      const pairing = deps.admit(pairingId);
      const most = deps.transcriptPreloadBytes?.(pairingId);
      const whole = await readStart(
        pairing,
        new Set(scopeOf(pairing, undefined)),
        documentId,
        !conversationFiles,
        // A read keeps room for its longest `state` line and a `next`, so under `most` itself a
        // Transcript that fits as sent could come back in part: read past it, and its bytes decide.
        most === undefined ? bound : { tokens: Number.POSITIVE_INFINITY, bytes: 2 * most },
      );
      return { ...whole, most };
    },
    passagesBetween: deps.passagesBetween,
    passageReading: (each) => passageReading(each),
    documentsNamed: deps.documentsNamed,
    passage: deps.passage,
    speakersOf: (documentId) =>
      stableJson(liveDocumentOf({ documentId }, deps.liveDocuments())?.speakers ?? null),
    recordDisclosure: (tool, documentIds) =>
      recordToolDisclosure(
        tool,
        { documentIds },
        { noteRead: noteSessionRead, markUnknown: markSessionUnknown },
      ),
    recordActivity: deps.record,
    reportError: deps.reportError,
    preloadChecks: () => (grant?.kind === "conversation" ? grant.preloadChecks?.() : undefined),
  });

  const preloadOffer = preloads.offer;

  const stage1: AccessStage1 = {
    cleanWritten: cleanWrittenOf(grant),
    askedIn,
    bound,
    conversationFiles,
    currentPartBound,
    deps,
    fitWhile,
    given,
    grant,
    howFor,
    internalProposeInputs,
    markSessionUnknown,
    noteSessionRead,
    opened,
    otherLanguages,
    ownPending,
    lastRead,
    pairingId,
    passageCites,
    pictureLimit,
    preloadOffer,
    preloads,
    rechecked,
    resultFits,
    rulesTracker,
    t,
  };
  const citationTellMod = createCitationTell(stage1);
  const { visualsFor, leftOut, listWhileFits, writtenLeft, tellCitations, tellCanvas } =
    citationTellMod;
  const callFormatMod = createCallFormat(stage1);
  const {
    label,
    MAX_SHOWN_NAME,
    clipLabel,
    fitResult,
    unreadNoteWarning,
    deliveredReads,
    stoppedCall,
    readOnlyMessage,
    assertEditableMind,
    notStopped,
    notShared,
    withNotShared,
  } = callFormatMod;

  async function call<T>(
    tool: AgentToolName,
    summary: string,
    effects: Effect[],
    run: (pairing: AdmittedPairing, hears: CallHears | null) => Promise<Done<T>> | Done<T>,
    failureSummary?: () => string,
    starting?: (pairing: AdmittedPairing) => CallStarting,
    silentPreload?: SilentPreloadState<T>,
    skipBeforeToolCall = false,
  ): Promise<T> {
    if (
      conversationFiles &&
      !skipBeforeToolCall &&
      !silentPreload &&
      grant?.kind === "conversation" &&
      grant.beforeToolCall
    ) {
      await grant.beforeToolCall(tool);
      const writingFailure = grant.takeReplyWritingFailure?.() ?? null;
      if (writingFailure !== null) {
        throw new AgentRefusedError(
          "failed",
          t("agents.propose.previousWritingNotPlaced", { reason: writingFailure, tool }),
        );
      }
    }
    const started = deps.clock();
    // A conversation's run hears the rest of a call it started through what it gave as it started.
    let hears: CallHears | null = null;
    const record = (
      outcome: AgentActivity["outcome"],
      rest: Partial<Omit<AgentActivity, "tool">>,
      requestId?: string,
      saved?: AgentSavedFile,
      checkReport?: CheckReportUsage,
      usageMeta?: Done<T>["usageMeta"],
      handed?: AgentHandedFileInfo,
      nothingLeft?: true,
      reads?: readonly RunCallRead[],
      declared?: RunCallDeclaredScope,
      touchedDocuments?: boolean,
      changeRequest?: string,
      heldRequests?: { request: string; count: number }[],
      changeCounts?: ChangeCounts,
      changeFilled?: true,
      blockIds?: string[],
      readCursor?: ReadCursor,
      canvasId?: string,
      canvasVersion?: number,
      fileId?: string,
      fileVersion?: number,
    ) => {
      const activity = {
        pairingId,
        tool,
        summary: clip(summary, SUMMARY_CHARS),
        outcome,
        problem: null,
        count: null,
        documentIds: [],
        effects,
        durationMs: Math.max(0, Math.round(deps.clock() - started)),
        ...rest,
      };
      try {
        deps.record(activity, requestId);
      } catch (error) {
        deps.reportError(error);
      }
      const heard = {
        ...activity,
        ...(saved && { saved }),
        ...(checkReport && { checkReport }),
        ...(handed && { handed }),
        ...(readCursor && { readCursor }),
        ...(nothingLeft && { nothingLeft }),
        ...(reads && reads.length > 0 && { reads }),
        ...(declared && { declared }),
        ...(touchedDocuments !== undefined && { touchedDocuments }),
        ...(changeRequest && { changeRequest }),
        ...(heldRequests && heldRequests.length > 0 && { heldRequests }),
        ...(changeCounts && { changeCounts }),
        ...(changeFilled && { changeFilled }),
        ...(blockIds && blockIds.length > 0 && { blockIds }),
        ...(canvasId && { canvasId }),
        ...(canvasVersion && { canvasVersion }),
        ...(fileId && { fileId }),
        ...(fileVersion && { fileVersion }),
      };
      if (hears) hears.called(heard);
      else if (grant?.kind === "conversation" || grant?.kind === "check") grant.called?.(heard);
      else if (grant === undefined) {
        const mindEffect = activity.effects.find(({ scope }) => scope.kind === "mind")?.scope;
        const mindId =
          usageMeta?.mindId !== undefined
            ? usageMeta.mindId
            : mindEffect?.kind === "mind" && mindEffect.mindId !== ""
              ? mindEffect.mindId
              : null;
        deps.onOutsideCall?.({
          pairingId,
          tool: activity.tool,
          outcome: activity.outcome,
          durationMs: activity.durationMs,
          documentIds: activity.documentIds,
          mindId,
          ...(usageMeta?.isContinuation !== undefined && {
            isContinuation: usageMeta.isContinuation,
          }),
          ...(usageMeta?.askedCheckHolds !== undefined && {
            askedCheckHolds: usageMeta.askedCheckHolds,
          }),
          ...(usageMeta?.fixAskMindId !== undefined && {
            fixAskMindId: usageMeta.fixAskMindId,
          }),
          ...(activity.tool === "check_mind_yourself" && {
            handedSentences: (activity.count ?? 0) > 0,
          }),
          ...(checkReport && { checkReport }),
        });
      }
    };
    let pairing: AdmittedPairing;
    if (grant?.kind === "check" && grant.stopped?.()) throw stoppedCall();
    try {
      if (grant && !grant.tools.includes(tool)) {
        throw new AgentRefusedError(
          "invalid",
          t(
            grant.kind === "check"
              ? "agents.problem.checkRun"
              : tool === "read_request"
                ? "agents.problem.conversationNoReadRequest"
                : "agents.problem.runNoPath",
          ),
        );
      }
      assertUpdateCitationScope(grant, effects, t);
      pairing = deps.admit(pairingId);
    } catch (error) {
      // A pairing that no longer exists has no activity list to keep this in.
      if (error instanceof AgentRefusedError && error.problem !== "unpaired") {
        record("refused", {
          problem: error.problem,
          ...noteWriteProblemForTool(tool, error),
        });
      }
      throw error;
    }
    const commitDone = (done: Done<T>) => {
      const uniqueDocIds = [...new Set(done.documentIds)];
      recordToolDisclosure(
        tool,
        {
          documentIds: uniqueDocIds,
          ...(done.disclosedDocumentIds !== undefined && {
            disclosedDocumentIds: done.disclosedDocumentIds,
          }),
          ...(done.readsUnknown !== undefined && { readsUnknown: done.readsUnknown }),
        },
        { noteRead: noteSessionRead, markUnknown: markSessionUnknown },
      );
      rulesTracker.commit(done.rules);
      checkedItem.heard(done.rules, hears);
      return uniqueDocIds;
    };
    const fitDone = (done: Done<T>) =>
      RAW_BEFORE_TELL.has(tool) ? done.result : (fitResult(done.result as object, done.bound) as T);
    if (silentPreload) {
      return runSilentPreload({
        preload: grant?.kind === "conversation" ? grant.preloadChecks?.() : undefined,
        silent: silentPreload,
        run: (preloadHears) => run(pairing, preloadHears),
        fit: fitDone,
      });
    }
    const initial =
      grant?.kind === "conversation" && grant.calling ? starting?.(pairing) : undefined;
    const startSummary = initial?.summary ?? summary;
    hears =
      (grant?.kind === "conversation" &&
        grant.calling?.(tool, {
          summary: startSummary,
          ...(initial?.documentIds && { documentIds: initial.documentIds }),
        })) ||
      null;
    try {
      if (deps.beforeCall) await deps.beforeCall(tool, startSummary);
      const done = await run(pairing, hears);
      const bounded = fitDone(done);
      const uniqueDocIds = commitDone(done);
      const reads = deliveredReads(done.reads, done.result, bounded);
      restOfSource.read(reads);
      if (done.failed) grant?.requestTrace?.()?.failTool?.(tool);
      let delivered: T = bounded;
      await inCheckTurnGuarded(
        (done.effects ?? effects).every((each) => each.action === "read"),
        () => {
          const current =
            uniqueDocIds.length > 0 ? stillReaching(uniqueDocIds) : deps.admit(pairingId);
          for (const effect of done.effects ?? effects) {
            if (effect.action !== "read" || effect.scope.kind !== "mind" || !effect.scope.mindId)
              continue;
            const id = effect.scope.mindId;
            if (tool !== "read_mind" && grant?.kind === "check") {
              if (grant.reply && id === grant.mindId)
                checkTargetsMod.checkTargetInScope(current, grant.reply.scopeMindId);
              else checkTargetsMod.pressedTargetInScope(current, id);
            } else checkTargetsMod.checkTargetInScope(current, id);
          }
        },
        () => {
          const replacement = done.commit?.();
          if (replacement !== undefined) {
            delivered = replacement;
            record("done", { count: 0, documentIds: [], effects: done.effects ?? effects });
            return;
          }
          record(
            done.failed ? "failed" : "done",
            {
              count: done.count,
              documentIds: uniqueDocIds,
              effects: done.effects ?? effects,
              ...(done.summary !== undefined && { summary: clip(done.summary, SUMMARY_CHARS) }),
            },
            done.requestId,
            done.saved,
            done.checkReport,
            done.usageMeta,
            done.handed,
            done.nothingLeft,
            reads,
            done.declared,
            done.touchedDocuments,
            done.changeRequest,
            done.heldRequests,
            done.changeCounts,
            done.changeFilled,
            done.blockIds,
            done.readCursor,
            done.canvasId,
            done.canvasVersion,
            done.fileId,
            done.fileVersion,
          );
        },
      );
      if (done.nothingAsked && grant?.kind === "check" && grant.nothingAsked) {
        grant.requestTrace?.()?.endTool?.(tool, { structuredContent: delivered });
        await grant.nothingAsked();
      }
      return delivered;
    } catch (error) {
      if (error instanceof StoppedCall) throw error;
      const failedName = failureSummary?.() ?? "";
      const summaryField = failedName ? { summary: clip(failedName, SUMMARY_CHARS) } : {};
      if (error instanceof MindReadOnlyError) {
        const stopMindId = stoppedCheckMindId(tool, effects);
        if (stopMindId !== null) stopNewerVersionCheck(pairingId, stopMindId, { withRules: true });
        record(
          "failed",
          {
            problem: "failed",
            ...(NEWER_VERSION_WRITE_TOOLS.has(tool) && { writeProblem: "newer-version" }),
            ...summaryField,
          },
          undefined,
          undefined,
          stopMindId !== null ? newerVersionStopReport(stopMindId) : undefined,
        );
        throw new AgentRefusedError("failed", readOnlyMessage(error));
      }
      const told = { ...noteWriteProblemForTool(tool, error), ...summaryField };
      if (error instanceof AgentRefusedError) {
        if (error.disclosedDocumentIds && error.disclosedDocumentIds.length > 0) {
          recordToolDisclosure(
            tool,
            { documentIds: [], disclosedDocumentIds: error.disclosedDocumentIds },
            { noteRead: noteSessionRead, markUnknown: markSessionUnknown },
          );
        }
        const outcome = error.problem === "failed" ? "failed" : "refused";
        record(outcome, { problem: error.problem, ...told });
        throw error instanceof NotReachedError ? withNotShared(error) : error;
      }
      deps.reportError(error);
      record(
        "failed",
        { problem: "failed", ...told },
        undefined,
        undefined,
        diskFullReport(tool, effects, error),
      );
      throw new AgentRefusedError("failed", t("agents.problem.failed"));
    } finally {
      hears?.ended();
    }
  }

  const grantMindId = grant?.kind === "conversation" ? grant.front.mindId : null;

  // What the text before each Passage of the Transcript versions counted last comes to (#3970).
  const counted = new Map<string, readonly string[]>();

  const servedSizes = new Map<string, JsonSize>();

  const repeatedLengths = new Map<string, number>();

  /**
   * Where a follow from a part's planned segment reads on, by its `next`: the Document, the place
   * and its words, so a follow reads on in a version of it that only grew since (#3970).
   */
  const segmentPlaces = new Map<
    string,
    { documentId: string; position: number; words: string; until: string | null }
  >();

  const phrasePages = new Map<string, PhrasePageEntry<PhraseSentence>>();

  /** The Documents `list_minds` has named of each Folder, page by page in order (#3989). */
  const listedDocuments = new Map<string, string[]>();

  /**
   * Each Folder's parts as the last `list_minds` counted them: a part read with its plan is served
   * from it, whatever was read or changed since, which each part names (#3970).
   */
  let listedPlans = new Map<string, PartPlan>();

  /**
   * The plans each part 1 read without one made, by handle, and those `list_minds` counted again
   * since, the one read last kept longest: another part 1 of the same Documents, by another
   * reader or a retry, makes its own, so no part is served from a plan its part 1 didn't give.
   */
  const plans = new Map<string, PartPlan>();

  const keepPlan = (plan: PartPlan) => {
    plans.delete(plan.handle);
    plans.set(plan.handle, plan);
    for (const old of plans.keys()) {
      if (plans.size <= MAX_PART_PLANS) break;
      plans.delete(old);
    }
  };

  const planNamed = (handle: string): PartPlan | undefined => {
    const kept = plans.get(handle);
    if (kept) {
      keepPlan(kept);
      return kept;
    }
    return (
      [...listedPlans.values()].find((each) => each.handle === handle) ??
      deps.handedPlans?.get(pairingId)?.get(handle)
    );
  };

  const planHandle = () => {
    const taken = (handle: string) =>
      plans.has(handle) ||
      [...listedPlans.values()].some((each) => each.handle === handle) ||
      deps.handedPlans?.get(pairingId)?.has(handle) === true;
    let handle = randomCiteCode(PLAN_HANDLE_LENGTH);
    while (taken(handle)) handle = randomCiteCode(PLAN_HANDLE_LENGTH);
    return handle;
  };

  const stage2: AccessStage2 = {
    ...stage1,
    call,
    checkedItem,
    counted,
    grantMindId,
    keepPlan,
    listedDocuments,
    phrasePages,
    planHandle,
    planNamed,
    plans,
    repeatedLengths,
    segmentPlaces,
    servedSizes,
  };
  const scopeMod = createAccessScope(stage2, callFormatMod);
  const {
    scopeOf,
    readScopeOf,
    refuseLeftOut,
    searchScopeOf,
    stillReaching,
    findPassageInScope,
    passageInScope,
    placeOf,
    passageReading,
    partialFor,
    unreadOf,
    unreadLine,
    sinceOf,
    joinSaid,
  } = scopeMod;
  const readStateMod = createReadState(stage2, scopeMod);
  const {
    readEntry,
    wordsOfEntry,
    passagesFrom,
    repeatedOf,
    servedSize,
    partsSaid,
    stateSaid,
    widestSaid,
    notReadRoom,
    segmentNext,
  } = readStateMod;
  const readPartOfMod = createReadPartOf(stage2, scopeMod, readStateMod);
  const { partOf } = readPartOfMod;

  const restOfSource = createRestOfSource({
    shown: () => given().shown(),
    inOneRead: (documentId) => {
      const limit = currentPartBound();
      const start = [documentId, 0, true, 0, undefined, undefined, limit] as const;
      const { result } = partOf(deps.admit(pairingId), ...start);
      return result.next === null ? result : null;
    },
  });
  const readDocumentMod = createReadDocument(
    stage2,
    callFormatMod,
    scopeMod,
    readStateMod,
    readPartOfMod,
  );
  const {
    DOCUMENT_UUID,
    rawDocumentRef,
    resolveDocumentRef,
    readStart,
    readOn,
    askedKey,
    windowsOf,
  } = readDocumentMod;
  const readPartsMod = createReadParts(
    stage2,
    callFormatMod,
    scopeMod,
    readStateMod,
    readDocumentMod,
  );
  const { namesSaid, citeLines, handlesSaid, rereadOf, planHolds, partsOf, idsAsked, filedIn } =
    readPartsMod;
  const citationCoreMod = createCitationCore(stage2, callFormatMod, scopeMod);
  const {
    mint,
    usable,
    checkReach,
    leftToCheck,
    citeSentence,
    recheckKept,
    isNotCitedPlace,
    handledPassage,
    resolvePassageCite,
    resolveLiveSentenceHandle,
    documentOfCite,
  } = citationCoreMod;

  /**
   * A part of a Folder's Documents or of those named, each Document's Passages without what they
   * repeat of the one before. One that doesn't fit whole, as when a Passage runs longer than its
   * words weighed, is cut where it stops fitting and says where to read on: never cut silently.
   * Part 1 without a plan counts the parts anew for `citing`, its `cited`; every other part is
   * served from the plan named, in that plan's `cited`. Asking for one Document (by `documentId`
   * or a one-item `documentIds`) with a wider plan that holds it serves that plan's part with only
   * that Document's share, keeping the same plan and part numbering; for part 1, a wider plan that
   * does not hold it falls back to that Document's own plan, while later parts are refused.
   */
  const readPart = async (
    pairing: AdmittedPairing,
    reach: ReadonlySet<string>,
    input: AgentReadInput,
    limit: ResultBound,
  ): Promise<{
    result: AgentPartResult;
    passages: number;
    folder: { id: string; name: string } | null;
    disclosedDocumentIds: string[];
    reads: RunCallRead[];
    declared?: RunCallDeclaredScope;
    chosen: Parameters<typeof partReadCursor>[1];
  }> => {
    if (
      input.passageId !== undefined ||
      input.passageIds !== undefined ||
      input.from !== undefined
    ) {
      throw new AgentRefusedError("invalid", t("agents.read.partsOrOne"));
    }
    if (input.folderId !== undefined && input.documentIds !== undefined) {
      throw new AgentRefusedError("invalid", t("agents.read.folderOrIds"));
    }
    const askedPart = whole(input.part, "part", 1, Number.MAX_SAFE_INTEGER, 1);
    // A later part is served only from the plan its own part 1 gave: counting anew, or serving
    // another reader's count of the same Documents, would drop or repeat text unsaid (#3970).
    const named = input.plan === undefined ? undefined : text(input.plan, "plan", 40);
    let kept = named === undefined ? undefined : planNamed(named);
    const nameCache: { docs?: NamedReadable[] } = {};
    const resolveInPart = (raw: string): string =>
      DOCUMENT_UUID.test(raw) || reach.has(raw) || kept?.names.has(raw)
        ? raw
        : resolveDocumentRef(raw, reach, nameCache);
    let given: PartsAsked | undefined =
      input.folderId !== undefined
        ? { folderId: text(input.folderId, "folderId", 200) }
        : input.documentIds !== undefined
          ? {
              documentIds: [
                ...new Set(
                  idsAsked(input.documentIds).map((each) =>
                    resolveInPart(rawDocumentRef(each, "documentIds")),
                  ),
                ),
              ],
            }
          : undefined;
    const explicitOne =
      input.documentId === undefined
        ? undefined
        : resolveInPart(rawDocumentRef(input.documentId, "documentId"));
    // A cut part is read again by the ids this call resolved, never by a name another may take,
    // and by the one Document it was narrowed to, never by a Folder that may hold more since.
    const chosen = explicitOne !== undefined ? { documentId: explicitOne } : { ...given };
    if (explicitOne !== undefined) {
      if (given !== undefined) {
        if ("folderId" in given && !reachedFolders(deps, pairing).has(given.folderId)) {
          throw new AgentRefusedError("outside-scope", t("agents.problem.outside-scope"));
        }
        const others = "folderId" in given ? filedIn(given.folderId, reach) : given.documentIds;
        if (others.length !== 1 || others[0] !== explicitOne) {
          throw new AgentRefusedError("invalid", t("agents.read.oneOrMany"));
        }
      }
      given = { documentIds: [explicitOne] };
    }
    const one =
      explicitOne ??
      (given !== undefined && "documentIds" in given && given.documentIds.length === 1
        ? given.documentIds[0]
        : undefined);
    let wider: PartPlan | undefined;
    let narrowTo: string | undefined;
    if (one !== undefined && kept !== undefined) {
      if (kept.ids.length === 1 && kept.ids[0] === one) {
        given = kept.asked;
      } else if (planHolds(kept, one)) {
        narrowTo = one;
      } else if (askedPart === 1) {
        wider = kept;
        kept = undefined;
      }
    }
    if (
      (kept === undefined && wider === undefined && (named !== undefined || askedPart > 1)) ||
      (kept !== undefined &&
        narrowTo === undefined &&
        given !== undefined &&
        askedKey(given) !== askedKey(kept.asked) &&
        (kept.parent === undefined || askedKey(given) !== askedKey(kept.parent.asked)))
    ) {
      throw new AgentRefusedError("invalid", t("agents.read.planGone", { part: askedPart }));
    }
    const citing = typeof input.cited === "boolean" ? input.cited : (wider?.cited ?? false);
    const asked = narrowTo !== undefined ? { documentIds: [narrowTo] } : (kept?.asked ?? given);
    if (asked === undefined) throw new AgentRefusedError("invalid", t("agents.read.partOfWhat"));
    let documentIds: string[];
    if ("folderId" in asked) {
      if (!reachedFolders(deps, pairing).has(asked.folderId)) {
        throw new AgentRefusedError("outside-scope", t("agents.problem.outside-scope"));
      }
      documentIds = filedIn(asked.folderId, reach);
    } else if (kept?.parent !== undefined && "folderId" in kept.parent.asked) {
      // A continuation reads its Folder as the read it continues does: what left it, or the AI's
      // reach, is gone, and what was filed in it since is new (#4132).
      const { asked: outer, ids } = kept.parent;
      const counted = new Set(ids);
      const continuing = new Set(asked.documentIds);
      const reached = reachedFolders(deps, pairing).has(outer.folderId);
      documentIds = (reached ? filedIn(outer.folderId, reach) : []).filter(
        (id) => continuing.has(id) || (narrowTo === undefined && !counted.has(id)),
      );
    } else {
      documentIds = asked.documentIds;
      const gone = documentIds.filter((id) => !reach.has(id));
      gone.forEach(refuseLeftOut);
      const named = gone.flatMap((id) => kept?.names.get(id) ?? []);
      if (kept !== undefined && named.length > 0) {
        const key =
          gone.length === documentIds.length ? "agents.read.goneAskedAll" : "agents.read.goneAsked";
        throw new NotReachedError(t(key, { names: namesSaid(named) }));
      }
      if (gone.length > 0) throw new NotReachedError(t("agents.problem.not-found"));
    }
    const refresh = deps.refreshLiveTranscripts(documentIds);
    if (refresh) {
      await refresh;
      stillReaching(documentIds);
    }
    const unread = unreadOf(documentIds);
    const unreadIds = new Set(unread.map((each) => each.id));
    const readIds = documentIds.filter((id) => !unreadIds.has(id));
    const unreadSaid = unreadLine(unread, documentIds.length);
    // A plan, once made, serves every part of it, and names the Documents read since: no change makes
    // a part refused, so reading on while Documents are read or written always ends (#3970).
    let using: PartPlan;
    if (kept === undefined) {
      if (readIds.length === 0) {
        throw new AgentRefusedError(
          "not-read",
          unreadSaid ?? t("agents.problem.not-read"),
          unread.map((each) => each.id),
        );
      }
      const made = partsOf(
        pairing,
        readIds,
        unreadSaid,
        { asked, cited: citing, listed: false },
        MAX_PARTED_CHARS,
        limit,
      );
      if (made.plan === null) {
        throw new AgentRefusedError("invalid", t("agents.read.partsTooMuch"));
      }
      using = made.plan;
      keepPlan(using);
    } else {
      using = kept;
    }
    const { plan, cited } = using;
    const parts = plan.length;
    const part = askedPart;
    const plannedSegments = plan[part - 1];
    if (!plannedSegments) {
      throw new AgentRefusedError("invalid", t("agents.read.noSuchPart", { part, parts }));
    }
    // Each Document's parts in the plan, first to last: its segments are in parts in a row.
    const spans = new Map<string, PartRange>();
    plan.forEach((inPart, at) => {
      for (const { documentId } of inPart) {
        spans.set(documentId, { from: spans.get(documentId)?.from ?? at + 1, to: at + 1 });
      }
    });
    const segments =
      narrowTo !== undefined
        ? plannedSegments.filter((each) => each.documentId === narrowTo)
        : plannedSegments;
    // A plan serves its parts in its own `cited`: a call asking otherwise is told, never left to
    // write without the handles it asked for (#3970).
    const handles =
      typeof input.cited === "boolean" && input.cited !== cited ? handlesSaid(cited) : undefined;
    const narrowSpan = narrowTo !== undefined ? spans.get(narrowTo) : undefined;
    const alone =
      narrowTo !== undefined && segments.length === 0 && narrowSpan !== undefined
        ? t("agents.read.notInPart", {
            part,
            plan: using.handle,
            document: using.names.get(narrowTo) ?? deps.documentsNamed([narrowTo])[0]?.name ?? "",
            parts: partsSaid(narrowSpan),
          })
        : wider !== undefined && one !== undefined
          ? t("agents.read.alone.other", {
              plan: wider.handle,
              part,
              parts,
              document: deps.documentsNamed([one])[0]?.name ?? "",
              own: using.handle,
            })
          : undefined;
    const present = new Set(documentIds);
    const goneNames = [
      ...new Set(segments.map((each) => each.documentId).filter((id) => !present.has(id))),
    ].flatMap((id) => using.names.get(id) ?? []);
    const laterIn = (range: PartRange | undefined) =>
      range && { ...range, plan: using.handle, beyondOneRead: using.tokens >= ONE_READ_TOKENS };
    // A Document's last segment reads to its end as it is now, so one written to or spoken into
    // since the plan comes whole, as far as the part has room; one no longer asked for is left
    // out, one not read now is unread.
    const asking = new Set(readIds);
    const reread: string[] = [];
    const read = segments.flatMap((segment) => {
      if (!asking.has(segment.documentId)) return [];
      const span = spans.get(segment.documentId) ?? { from: part, to: part };
      const last = span.to === part && !using.continued?.has(segment.documentId);
      const counted = deps.passagesBetween(
        segment.documentId,
        Math.max(0, segment.from - 1),
        last ? segment.to : segment.to + 1,
      );
      // Later parts give the rest only while the Document holds more past this segment.
      const past = !last && counted.at(-1)?.position === segment.to + 1 ? counted.pop() : undefined;
      const { tail, beyond } = last
        ? tailOf(segment.documentId, counted.at(-1), counted.at(-1)?.position ?? segment.to, limit)
        : { tail: [] };
      const passages = [...counted, ...tail];
      if (changedBefore(using, segment, passages[0]?.contentHash)) {
        using.reread.add(segment.documentId);
        reread.push(segment.documentId);
      }
      const first = passages.find((each) => each.position >= segment.from);
      if (!first) return [];
      // Text past a Document's counted end, its last Passage's included, was written since the
      // count: it takes only the room the planned segments leave (#3970).
      const end = last ? using.ends.get(segment.documentId) : undefined;
      const planned: PartEntry[] = [];
      const grown: PartEntry[] = [];
      for (const { passage, window } of windowsOf(passages)) {
        if (passage.position < segment.from) continue;
        if (passage.position > segment.to) {
          grown.push({ passage, window, requiredStart: window.start });
        } else if (
          passage.position === end?.position &&
          end.chars > window.start &&
          end.chars < window.end
        ) {
          planned.push({
            passage,
            window: { start: window.start, end: end.chars },
            requiredStart: window.start,
          });
          grown.push({
            passage,
            window: { start: end.chars, end: window.end },
            rest: true,
            requiredStart: window.start,
          });
        } else {
          planned.push({ passage, window, requiredStart: window.start });
        }
      }
      return [
        {
          documentId: segment.documentId,
          document: first.documentName,
          beyond,
          until: last ? undefined : segment.to,
          later: !past
            ? undefined
            : part < span.to
              ? laterIn({ from: part + 1, to: span.to })
              : using.continued?.get(segment.documentId),
          earlier: span.from < part ? { from: span.from, to: part - 1 } : undefined,
          planned,
          grown,
        },
      ];
    });
    const planned = new Set(using.ids);
    const addedSinceIds = narrowTo !== undefined ? [] : readIds.filter((id) => !planned.has(id));
    const since = narrowTo !== undefined ? {} : sinceOf(addedSinceIds, using.listed);
    const partials = partialFor(read.map((each) => each.documentId));
    const partialIds = new Set(partials.map((each) => each.id));
    const notRead = notReadSummary(partials);
    const goneDocIds = [
      ...new Set(segments.map((each) => each.documentId).filter((id) => !present.has(id))),
    ];
    const disclosedDocumentIds = [
      ...new Set([
        ...unread.map((each) => each.id),
        ...addedSinceIds,
        ...reread,
        ...goneDocIds,
        ...partials.map((each) => each.id),
        ...(alone !== undefined && narrowTo !== undefined ? [narrowTo] : []),
        ...(alone !== undefined && one !== undefined ? [one] : []),
      ]),
    ];
    const unreadField = {
      ...(goneNames.length > 0 && { gone: t("agents.read.gone", { names: namesSaid(goneNames) }) }),
      ...(unreadSaid !== null && { unread: unreadSaid }),
      ...since,
      ...rereadOf(reread),
    };
    const total = read.reduce((sum, each) => sum + each.planned.length + each.grown.length, 0);
    const standIn = cited ? passageCites.standInNumber(pairing.id, total) : 0;
    type ReadSlice = (typeof read)[number];
    type MoreContinuation = Pick<AgentPartResult, "more" | "morePlan" | "moreParts">;
    const moreFields = (
      remaining: number,
      handle: string,
      moreParts: number,
    ): MoreContinuation => ({
      more: t(remaining === 1 ? "agents.read.morePart.one" : "agents.read.morePart.other", {
        count: remaining,
        plan: handle,
        parts: partsSaid({ from: 1, to: moreParts }),
      }),
      morePlan: handle,
      moreParts,
    });
    const reads: RunCallRead[] = [];
    const build = (
      keptRead: readonly ReadSlice[],
      count: number,
      measuring: boolean,
      extraMore?: MoreContinuation,
    ): AgentPartResult => {
      // Every planned segment before any grown text: what the plan counted fits the part, so only
      // a Passage longer than weighed, or lines beside it, can cut one, never text written since.
      let room = count;
      const takes = (entries: readonly PartEntry[]) => {
        const taken = Math.min(entries.length, Math.max(0, room));
        room -= taken;
        return taken;
      };
      const plannedTaken = keptRead.map((each) => takes(each.planned));
      const grownTaken = keptRead.map((each, at) =>
        (plannedTaken[at] ?? 0) < each.planned.length ? 0 : takes(each.grown),
      );
      const documents = keptRead.map((each, at) => {
        const plannedKept = plannedTaken[at] ?? 0;
        const grownKept = grownTaken[at] ?? 0;
        const entries = joinedWindows([
          ...each.planned.slice(0, plannedKept),
          ...each.grown.slice(0, grownKept),
        ]);
        const stopped = each.planned[plannedKept];
        const grew = each.grown[grownKept];
        const toEnd = (position: number): DocumentState => {
          if (measuring) return { kind: "next", count: 0, total: 0 };
          const rest = passagesFrom(each.documentId, position);
          return { kind: "next", count: rest, total: position + rest };
        };
        let next: string | undefined;
        let state: DocumentState;
        if (stopped) {
          next =
            each.until === undefined
              ? stopped.passage.passageId
              : segmentNext(stopped.passage, 0, each.until, each.later, measuring);
          state =
            each.until !== undefined && each.later
              ? {
                  kind: "nextLater",
                  count: each.until - stopped.passage.position + 1,
                  parts: each.later,
                }
              : toEnd(stopped.passage.position);
        } else if (grew) {
          next = grew.rest
            ? `${grew.passage.passageId}${PIECE}${grew.window.start}`
            : grew.passage.passageId;
          state = toEnd(grew.passage.position);
        } else if (each.beyond) {
          next = each.beyond.passageId;
          state = toEnd(each.beyond.position);
        } else {
          state = each.later
            ? { kind: "later", parts: each.later }
            : each.earlier
              ? {
                  kind: "endAfter",
                  parts: each.earlier,
                  beyondOneRead: using.tokens >= ONE_READ_TOKENS,
                }
              : { kind: "whole" };
        }
        if (!measuring && entries.length > 0) {
          const lastEntry = entries.at(-1);
          const totalParts =
            state.kind === "next"
              ? state.total
              : next === undefined && !each.later && lastEntry
                ? lastEntry.passage.position + 1
                : Math.max((lastEntry?.passage.position ?? 0) + 2, (each.until ?? 0) + 2);
          reads.push({
            documentId: each.documentId,
            contentHash: entries[0]?.passage.contentHash ?? "",
            totalParts,
            ...(partialIds.has(each.documentId) && { incomplete: true }),
            parts: entries.map(({ passage, window, requiredStart }) => ({
              position: passage.position,
              start: window.start,
              end: window.end,
              requiredStart: requiredStart ?? window.start,
              requiredEnd: passage.text.length,
            })),
          });
        }
        // A wide sheet's Passage that held only its header repeated gives nothing (#3963).
        const given = entries
          .map(({ passage, window }) =>
            readEntry(pairing, passage, window, cited, measuring ? standIn : undefined),
          )
          .filter((entry) => entry.text.trim() !== "" || entry.timedText !== undefined);
        return {
          documentId: each.documentId,
          document: each.document,
          ...(cited ? { text: given.map(wordsOfEntry).join("\n") } : { passages: given }),
          ...(next !== undefined && { next }),
          state: measuring ? widestSaid(state) : stateSaid(state),
        };
      });
      return {
        part,
        parts,
        plan: using.handle,
        documents,
        ...(alone !== undefined && { alone }),
        ...(handles !== undefined && { handles }),
        ...(notRead !== null && { notRead }),
        ...unreadField,
        ...extraMore,
      };
    };
    const planRest = (rest: readonly ReadSlice[], limit: ResultBound): PartPlan => {
      const restIds = rest.map((each) => each.documentId);
      const restPassages = rest.reduce((sum, each) => sum + each.planned.length, 0);
      const restStandIn = cited ? passageCites.standInNumber(pairing.id, restPassages) : 0;
      const settled = jsonSize({
        state: widestSaid(
          { kind: "whole" },
          {
            kind: "later",
            parts: { from: WIDEST, to: WIDEST, plan: SOME_PLAN, beyondOneRead: true },
          },
          { kind: "endAfter", parts: { from: WIDEST, to: WIDEST }, beyondOneRead: true },
        ),
      });
      const moreSize = jsonSize({ state: widestSaid({ kind: "next", count: 0, total: 0 }) });
      const names = new Map<string, string>();
      const ends = new Map<string, { position: number; chars: number }>();
      const counted = new Map<string, CountedDocument>();
      const continued = new Map<string, LaterParts | undefined>();
      const weighed: PartDocument[] = [];
      for (const each of rest) {
        const entries = each.planned.length > 0 ? each.planned : each.grown;
        if (entries.length === 0) continue;
        const firstEntry = entries[0];
        const lastEntry = entries.at(-1) ?? firstEntry;
        if (!firstEntry || !lastEntry) continue;
        names.set(each.documentId, each.document);
        if (each.until === undefined) {
          ends.set(
            each.documentId,
            using.ends.get(each.documentId) ?? {
              position: lastEntry.passage.position,
              chars: lastEntry.passage.text.length,
            },
          );
        } else {
          continued.set(each.documentId, each.later);
        }
        const existingSplit = using.split.get(each.documentId);
        if (existingSplit) {
          counted.set(each.documentId, existingSplit);
        } else {
          counted.set(each.documentId, {
            version: firstEntry.passage.contentHash,
            passages: entries.map(({ passage }) => ({
              position: passage.position,
              words: wordsPrint(passage.text),
            })),
          });
        }
        const opening = jsonSize({
          documentId: each.documentId,
          document: each.document,
          ...(cited ? { text: "" } : { passages: [] }),
        });
        const longest = (measure: (entry: PartEntry) => number) =>
          Math.max(...entries.map(measure));
        const nextSample = `${"0".repeat(longest((entry) => entry.passage.passageId.length))}${PIECE}${longest((entry) => entry.passage.text.length)}`;
        weighed.push({
          documentId: each.documentId,
          size: sizesAdded([opening, settled]),
          ending: sizesAdded([moreSize, jsonSize({ next: nextSample })]),
          passages: entries.map(({ passage, window }) => ({
            passageId: passage.passageId,
            position: passage.position,
            size: servedSize(pairing, passage, window, cited, restStandIn),
          })),
        });
      }
      const frame = jsonSize({
        part: WIDEST,
        parts: WIDEST,
        plan: SOME_PLAN,
        documents: [],
        handles: handlesSaid(cited),
        ...(unreadSaid !== null && { unread: unreadSaid }),
      });
      const framed = sizesAdded([frame, notReadRoom(partialFor(restIds))]);
      const splitPlan = planParts(weighed, framed, limit);
      const segCounts = new Map<string, number>();
      for (const seg of splitPlan.flat()) {
        segCounts.set(seg.documentId, (segCounts.get(seg.documentId) ?? 0) + 1);
      }
      const split = new Map(
        [...counted].filter(
          ([documentId]) => (segCounts.get(documentId) ?? 0) > 1 || using.split.has(documentId),
        ),
      );
      return {
        handle: planHandle(),
        asked: { documentIds: restIds },
        cited,
        listed: false,
        ids: restIds,
        names,
        plan: splitPlan,
        split,
        ends,
        ...(continued.size > 0 && { continued }),
        parent: using.parent ?? { asked: using.asked, ids: using.ids },
        reread: new Set(),
        tokens: using.tokens,
      };
    };
    const docsCovered = (taken: number): number => {
      let left = taken;
      let covered = 0;
      for (const each of read) {
        if (each.planned.length === 0) {
          covered++;
          continue;
        }
        if (left <= 0) break;
        covered++;
        left -= each.planned.length;
      }
      return covered;
    };
    const allHeadersFit = resultFitsBound(build(read, 0, true), limit);
    let result: AgentPartResult;
    let count: number;
    if (allHeadersFit && resultFitsBound(build(read, total, true), limit)) {
      count = total;
      result = build(read, total, false);
    } else if (read.length <= 1) {
      count = fitWhileBound(total, (taken) => build(read, taken, true), limit).count;
      result = build(read, count, false);
    } else {
      const full = allHeadersFit
        ? fitWhileBound(total, (taken) => build(read, taken, true), limit)
        : null;
      if (full !== null && docsCovered(full.count) === read.length) {
        count = full.count;
        result = build(read, count, false);
      } else {
        // Stored part no longer fits the current bound: keep the Documents that fit and store a
        // continuation plan for the rest at `limit` so the generic fitter never drops entries (#3948).
        const measuringMore = moreFields(read.length - 1, SOME_PLAN, WIDEST);
        const maxPlanned = read.slice(0, -1).reduce((sum, each) => sum + each.planned.length, 0);
        const plannedFit = fitWhileBound(
          maxPlanned,
          (taken) =>
            build(
              read.slice(0, Math.max(1, Math.min(read.length - 1, docsCovered(taken)))),
              taken,
              true,
              measuringMore,
            ),
          limit,
        ).count;
        const keptCount = Math.max(1, Math.min(read.length - 1, docsCovered(plannedFit)));
        const keptRead = read.slice(0, keptCount);
        const rest = read.slice(keptCount);
        const keptTotal = keptRead.reduce(
          (sum, each) => sum + each.planned.length + each.grown.length,
          0,
        );
        count = fitWhileBound(
          keptTotal,
          (taken) => build(keptRead, taken, true, measuringMore),
          limit,
        ).count;
        const restPlan = planRest(rest, limit);
        keepPlan(restPlan);
        result = build(
          keptRead,
          count,
          false,
          moreFields(rest.length, restPlan.handle, restPlan.plan.length),
        );
      }
    }
    const folder =
      "folderId" in asked
        ? {
            id: asked.folderId,
            name: (deps.folders().find((each) => each.id === asked.folderId)?.name ?? "").trim(),
          }
        : null;
    const declared: RunCallDeclaredScope | undefined =
      "folderId" in asked
        ? { folderIds: [asked.folderId] }
        : documentIds.length > 1
          ? { documentIds: [...documentIds] }
          : undefined;
    return {
      result,
      passages: count,
      folder,
      disclosedDocumentIds,
      reads,
      ...(declared && { declared }),
      chosen,
    };
  };

  /**
   * Every sentence of the Documents in scope that holds one of `phrases`, grouped by Document in
   * name order, each with the handle a Note cites it by, as many Documents as fit from `from`;
   * and for each phrase how many Documents hold it and how many don't (#3970).
   */
  const phraseSearch = async (
    pairing: AdmittedPairing,
    input: AgentSearchInput,
    signal?: AbortSignal,
  ): Promise<Done<AgentPhraseResult>> => {
    const { phrases, unsearched } = phrasesOf(input.phrases);
    const from = whole(input.from, "from", 0, Number.MAX_SAFE_INTEGER, 0);
    const hasFolderFilter = (input.folderIds?.length ?? 0) > 0;
    const pageKey = JSON.stringify([
      phrases.map((phrase) => [phrase.words, phrase.sameWord]),
      [...(input.folderIds ?? [])].sort(),
    ]);
    const existing = from === 0 ? undefined : phrasePages.get(pageKey);
    const resumed = resumeScan(existing, from);
    if (!resumed) throw new AgentRefusedError("invalid", t("agents.search.phrasesForgotten"));
    const { toldBefore, checkpointScanned, scannedBefore, cachedHitsBefore, wasPagedScan } =
      resumed;
    let activePairing = pairing;
    let reachAtStart = deps.reachVersion?.();
    let documentIds = searchScopeOf(activePairing, input.folderIds);
    let scannedDirty = false;
    const refresh = deps.refreshLiveTranscripts(documentIds);
    if (refresh) {
      const refreshedChanged = await refresh;
      activePairing = deps.admit(pairingId);
      reachAtStart = deps.reachVersion?.();
      const current = new Set(searchScopeOf(activePairing, input.folderIds));
      documentIds = documentIds.filter((id) => current.has(id));
      const changedLive = Array.isArray(refreshedChanged)
        ? refreshedChanged
        : deps
            .noteTranscripts()
            .map((each) => each.documentId)
            .filter((id) => current.has(id));
      for (const id of changedLive) {
        if (scannedBefore.delete(id)) scannedDirty = true;
        cachedHitsBefore.delete(id);
      }
    }
    const unreadAtStart = unreadOf(documentIds);
    const unreadIds = new Set(unreadAtStart.map((each) => each.id));
    const readIds = documentIds.filter((id) => !unreadIds.has(id));
    // Only the Documents the keyword index says could hold a phrase are read for it: reading every
    // one took seconds at a thousand Documents (#3989).
    const could = deps.phraseDocuments(
      phrases.map((phrase) => phrase.words),
      readIds,
    );
    const ordered = deps
      .documentsNamed(could === null ? readIds : readIds.filter((id) => could.has(id)))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    const stopped = () => {
      if (signal?.aborted) throw new StoppedCall(t("agents.search.stopped"));
    };
    const told = new Set(toldBefore);
    const scannedNow = new Map<string, ScannedPhraseDoc>(scannedBefore);
    if (could !== null) {
      for (const id of scannedNow.keys()) {
        if (!could.has(id)) {
          scannedNow.delete(id);
          cachedHitsBefore.delete(id);
          scannedDirty = true;
        }
      }
    }
    const planned = planScan(ordered, scannedNow, cachedHitsBefore, told);
    if (planned.dirty) scannedDirty = true;
    const hitsById = planned.kept;
    const { retry: retryScan, fresh: freshScan } = planned;
    // In a paged large-Library scan, drain already-scanned matching Documents before reading the
    // next MAX_PARTED_CHARS wave so intermediate pages return at once.
    const toScan = wasPagedScan && hitsById.size > 0 ? retryScan : [...retryScan, ...freshScan];
    // The text read for a phrase stays bounded: when many Documents pass MAX_PARTED_CHARS, stop
    // before the overflowing Document and continue from it on the next call (#3989).
    const budget = { chars: 0, ranUntil: Date.now() + PHRASE_SCAN_SLICE_MS };
    let scannedInCall = 0;
    let stoppedAtBudget = false;
    for (const document of toScan) {
      const { sentences, exceeded: docBudgetExceeded } = await readPhraseSentences(
        {
          documentId: document.id,
          phrases,
          passagesBetween: (id, from, to) => deps.passagesBetween(id, from, to),
          repeatedOf,
          stopped,
        },
        budget,
        { maxChars: MAX_PARTED_CHARS, batch: PART_BATCH, sliceMs: PHRASE_SCAN_SLICE_MS },
      );
      if (docBudgetExceeded) {
        if (scannedInCall === 0 && hitsById.size === 0) {
          throw new AgentRefusedError("invalid", t("agents.search.phrasesTooMuch"));
        }
        stoppedAtBudget = true;
        break;
      }
      const hits = documentHits(sentences, phrases);
      const heldIndices = [...phrases.keys()].filter((idx) => !hits.missing.includes(idx));
      scannedNow.set(document.id, {
        held: heldIndices,
        ...(document.contentHash !== undefined && { version: document.contentHash }),
      });
      if (heldIndices.length > 0) hitsById.set(document.id, { document, hits });
      scannedInCall += 1;
    }
    // The scan lets other work run: only what the agent reaches once it ends is told.
    const versionNow = deps.reachVersion?.();
    const granted = deps.admit(pairingId);
    const reachUnchanged =
      reachAtStart !== undefined &&
      versionNow === reachAtStart &&
      granted.folderIds.length === activePairing.folderIds.length &&
      granted.folderIds.every((id, index) => id === activePairing.folderIds[index]);
    const reachNow = new Set(
      reachUnchanged ? documentIds : searchScopeOf(granted, input.folderIds),
    );
    const orderedNow = ordered.filter((doc) => reachNow.has(doc.id));
    const readNow = readIds.filter((id) => reachNow.has(id));
    const read = readNow.length;
    const unscannedCount = orderedNow.filter((doc) => !scannedNow.has(doc.id)).length;
    const covered = read - unscannedCount;
    const unread = unreadAtStart.filter((each) => reachNow.has(each.id));
    const notReadLine = unreadLine(unread, read + unread.length);
    const holdingCounts = phrases.map(() => 0);
    for (const id of readNow) {
      const scannedDoc = scannedNow.get(id);
      if (!scannedDoc) continue;
      for (const idx of scannedDoc.held) {
        holdingCounts[idx] = (holdingCounts[idx] ?? 0) + 1;
      }
    }
    // A phrase no Document holds is said once, not as missing from each of them.
    const held = new Set([...phrases.keys()].filter((index) => (holdingCounts[index] ?? 0) > 0));
    const missingOf = (each: { hits: DocumentHits<PhraseSentence> }) =>
      each.hits.missing.filter((index) => held.has(index));
    // A Document holding none of the phrases is counted, never listed: at a few hundred Documents
    // they filled the answer (#3989).
    const untold = orderedNow.flatMap((doc) => {
      if (told.has(doc.id)) return [];
      const hit = hitsById.get(doc.id);
      return hit ? [hit] : [];
    });
    const locations = new Map<string, string | null>();
    // Where the sentence is, as search and cite place it: a Passage that begins under the heading
    // before is not where its last sentence is (#3989).
    const locationOf = (passage: WindowedPassage, span: PassageSentenceSpan) => {
      const key = `${passage.passageId}:${span.start}`;
      let known = locations.get(key);
      if (known === undefined) {
        const cited = deps.notCited(passage.passageId)
          ? null
          : deps.citing.citeQuote(passage.passageId, span.text);
        known =
          cited?.check === "found"
            ? label(cited.location, cited.pageFrom, cited.pageTo, passage.documentId, cited.quote)
            : passageReading(passage, { start: span.start, end: span.end }).location;
        locations.set(key, known);
      }
      return known;
    };
    const entryOf = (
      each: { document: (typeof ordered)[number]; hits: DocumentHits<PhraseSentence> },
      shown: number,
      citeOf: (passage: WindowedPassage, index: number) => string | null,
    ): AgentPhraseResult["documents"][number] => {
      let before: string | null = null;
      const shownWithHandles = each.hits.shown.flatMap((hit) =>
        hit.span === null ? [] : [{ ...hit, span: hit.span }],
      );
      const sentences = shownWithHandles
        .slice(0, shown)
        .map(({ text: quote, from: passage, span }) => {
          const cite = citeOf(passage, span.index);
          const location = locationOf(passage, span);
          const said = location !== null && location !== before;
          before = location;
          return {
            ...(cite !== null && { cite }),
            quote,
            ...(said && { location }),
          };
        });
      const more = each.hits.more + each.hits.shown.length - sentences.length;
      return {
        documentId: each.document.id,
        document: each.document.name,
        ...(sentences.length > 0 && { sentences }),
        ...(more > 0 && { more }),
        ...(missingOf(each).length > 0 && {
          missing: missingOf(each).map((index) => phrases[index]?.text ?? ""),
        }),
      };
    };
    const cited = (passage: WindowedPassage, index: number) =>
      deps.notCited(passage.passageId)
        ? null
        : passageCites
            .indexPassage(
              pairing.id,
              passage.passageId,
              passage.contentHash,
              passage.text,
              placeOf(passage),
              passage.documentKind,
            )
            .shortTag(index);
    const line = holdsMore(deps, granted) ? t("agents.notShared") : null;
    const examplesLine =
      documentIds.length === 0 && hasUnlentExamples(deps, granted)
        ? t("agents.read.examplesNotShared")
        : null;
    // Every Document searched, not only those the index sent to be read: a phrase may be on a
    // page of one that wasn't read (#3995).
    const partials = partialFor(readNow);
    const partial = notReadSummary(partials);
    const rest = untold.slice(0, MAX_PHRASE_PAGE_DOCUMENTS);
    // Only claim no Document holds a phrase once every Document in scope has been read.
    const standInNumber = passageCites.standInNumber(
      pairing.id,
      rest.reduce((sum, each) => sum + each.hits.shown.length, 0),
    );
    const standIn = (passage: WindowedPassage, index: number) =>
      deps.notCited(passage.passageId)
        ? null
        : citeSpansOf(passage.text, passage.documentKind).length <= MAX_SHORT_HANDLE_SENTENCES
          ? shortSentenceTag(standInNumber, index, SHORT_CHECK_STAND_IN)
          : sentenceTag(HANDLE_STAND_IN, index);
    const none =
      read === 0 || unscannedCount > 0
        ? []
        : phrases.filter((_, index) => !held.has(index)).map((phrase) => phrase.text);
    const build = (
      count: number,
      citeOf: (passage: WindowedPassage, index: number) => string | null,
      shownFirst?: number,
    ): AgentPhraseResult => {
      const documents = rest
        .slice(0, count)
        .map((each, index) =>
          entryOf(each, index === 0 && shownFirst !== undefined ? shownFirst : Infinity, citeOf),
        );
      const untoldLeft = untold.length - documents.length;
      const hasMore = untoldLeft > 0 || unscannedCount > 0;
      const nextFrom = hasMore ? from + Math.max(1, documents.length) : undefined;
      const clipped = shownFirst !== undefined ? rest[0]?.document.name : undefined;
      const same = t(
        hasFolderFilter ? "agents.search.phrasesSameFolders" : "agents.search.phrasesSame",
      );
      const left = joinLeft(
        unsearched,
        none.length > 0
          ? t("agents.search.phrasesNone", {
              phrases: none.map((each) => `“${each}”`).join(", "),
            })
          : undefined,
        clipped !== undefined
          ? t("agents.search.phrasesClipped", { document: clipped })
          : undefined,
        nextFrom !== undefined
          ? unscannedCount > 0
            ? untoldLeft > 0
              ? t(
                  untoldLeft === 1
                    ? "agents.search.phrasesScannedLeft.one"
                    : "agents.search.phrasesScannedLeft.other",
                  { read: covered, total: read, count: untoldLeft, same, from: nextFrom },
                )
              : t("agents.search.phrasesScanned", {
                  read: covered,
                  total: read,
                  same,
                  from: nextFrom,
                })
            : t("agents.search.phrasesLeft", {
                count: untoldLeft,
                same,
                from: nextFrom,
              })
          : undefined,
      );
      return {
        phrases: phrases.map((phrase, index) => {
          const holding = holdingCounts[index] ?? 0;
          return { phrase: phrase.text, documents: holding, without: covered - holding };
        }),
        documents,
        more: hasMore,
        ...(nextFrom !== undefined && { nextFrom }),
        ...(line !== null && { notShared: line }),
        ...(examplesLine !== null && { examplesNote: examplesLine }),
        ...(partial !== null && { notRead: partial }),
        ...(notReadLine !== null && { unread: notReadLine }),
        ...(left !== undefined && { left }),
      };
    };
    let fitted = fitWhile(rest.length, (count) => build(count, standIn));
    let shownFirst: number | undefined;
    if (fitted.count === 0 && rest[0]) {
      const first = fitWhile(rest[0].hits.shown.length, (shown) => build(1, standIn, shown));
      shownFirst = first.count;
      fitted = { ...first, count: 1 };
    }
    const result = build(fitted.count, cited, shownFirst);
    const pagedScan = wasPagedScan || stoppedAtBudget || unscannedCount > 0;
    const nextTold = [...toldBefore, ...result.documents.map((each) => each.documentId)];
    rememberScan(phrasePages, pageKey, {
      from,
      existing,
      told: nextTold,
      shown: result.documents.map((each) => each.documentId),
      pagedScan,
      found: hitsById,
      nextFrom: result.nextFrom,
      scanned: scannedNow,
      unchanged: !scannedDirty && scannedInCall === 0,
      resumedScanned: checkpointScanned,
      maxDocuments: MAX_PHRASE_PAGE_DOCUMENTS,
      maxSearches: MAX_PART_PLANS,
    });
    const declaredFolders = (input.folderIds ?? []).filter(
      (each): each is string => typeof each === "string",
    );
    const declared: RunCallDeclaredScope | undefined =
      declaredFolders.length > 0 ? { folderIds: [...new Set(declaredFolders)] } : undefined;
    return {
      result,
      count: result.documents.reduce((sum, each) => sum + (each.sentences?.length ?? 0), 0),
      documentIds: result.documents.map((each) => each.documentId),
      disclosedDocumentIds: [...partials.map((each) => each.id), ...unread.map((each) => each.id)],
      ...(declared && { declared }),
    };
  };

  const { formatPassageWindow, asResult, batchWindowFor, locationOf } =
    createPassageWindowFormatter({
      ...scopeMod,
      folderBeside: sameNamedFolders(deps, scopeOf),
      notCited: (id) => deps.notCited(id),
      indexPassage: (...args) => passageCites.indexPassage(...args),
      bestSentence,
      citeSentence,
      label,
    });

  /**
   * The task this connection was last given per Note in a shared check: asking again for sentences
   * gives back those of it that have no result yet, so none is left unjudged.
   */
  const heldTasks = new Map<string, string>();
  const conversationHeld = createConversationHeldPages();

  /** Direct (non-shared) check task this connection last received per Note, for `sheetsFrom` continuations (#3974). */
  const lastDirectTaskByMind = new Map<string, string>();

  /** This connection, in the record of each task's sheet parts it was given (#3974). */
  const connection = deps.newId();

  const fallbackSheetDeliveries = new Map<string, SheetDeliveryRecord>();

  const fallbackNonWorkbookTasks = new Set<string>();

  const sheetDelivery: SheetDeliveryStore = deps.sheetDelivery ?? {
    isWorkbookTask: (task) => !fallbackNonWorkbookTasks.has(task),
    record: (entry) => {
      fallbackSheetDeliveries.set(entry.task, entry);
    },
    forTask: (_connection, task) => fallbackSheetDeliveries.get(task),
  };

  const workbookSheets = createWorkbookSheetTracker(sheetDelivery, connection);

  const refs = directLookups(deps, deps.checkRuns.direct, () => t("agents.check.references"));

  /** Every task this connection was given in a check IncarnaMind started, in the order given. */
  const tasksGiven: string[] = [];

  /** How many draws this connection made: each run's first is small by default, so its first marks come soon. */
  let draws = 0;

  /**
   * This AI's check of a Note asked for in chat, on whichever of its connections it began; with
   * `start`, a new one. Sentences judged in an `again: true` pass are tracked by `lineId` (blockId
   * + occurrence + text) so identical sentences on one page stay distinct, deletions above never
   * skip a shifted sentence, and copies inserted above are still pending (#3941).
   */
  const directKey = (pairingId: string, mindId: string) => `${pairingId}\u0000${mindId}`;

  const checkRunIds = new Map<string, string>();

  /**
   * By Note, this connection's check run that hasn't ended, by its scope, and whether its last
   * report left it going.
   */
  const checkRuns = new Map<string, { scope: string; going: boolean }>();

  const stopNewerVersionCheck = createNewerVersionCheckStopper({
    checkRuns,
    heldTasks,
    directChecks: deps.checkRuns.direct,
    askedChecks: deps.askedChecks,
    rememberedStops: deps.checkRuns.newerVersionStops,
    keyOf: directKey,
    endRules: (mindId) => rulesTracker.commit({ mindId, ended: true }),
  });

  const stage3: AccessStage3 = {
    ...stage2,
    asResult,
    batchWindowFor,
    locationOf,
    checkRunIds,
    checkRuns,
    connection,
    directKey,
    formatPassageWindow,
    heldTasks,
    lastDirectTaskByMind,
    phraseSearch,
    readPart,
    refs,
    sheetDelivery,
    stopNewerVersionCheck,
    tasksGiven,
    workbookSheets,
  };
  const citationAdviceMod = createCitationAdvice(stage3, scopeMod, citationCoreMod);
  const { unknownTokenAdvice, unknownHandleAdvice, malformedTagAdvice } = citationAdviceMod;
  const citationTokensMod = createCitationTokens(
    stage3,
    callFormatMod,
    citationCoreMod,
    citationAdviceMod,
  );
  const { tokensIn } = citationTokensMod;
  const citationInlineMod = createCitationInline(stage3, scopeMod, citationCoreMod);
  const { inlineTagKey, resolveInlineFileCitations, codeSpanHandleOptions } = citationInlineMod;
  const notePagingMod = createNotePaging(stage3, callFormatMod, citationTokensMod);
  const { wrote, reaches, mindInScope, keptLine, namingOf, versionKey, reportHookError } =
    notePagingMod;
  const noteToldMod = createNoteTold(stage3, scopeMod, citationCoreMod, notePagingMod);
  const { told, reachesIn, namedWords, reachOf } = noteToldMod;
  const checkTargetsMod = createCheckTargets(
    stage3,
    callFormatMod,
    readPartsMod,
    citationCoreMod,
    notePagingMod,
    noteToldMod,
  );
  const { libraryVersionOf, noteToCheck, notJudged } = checkTargetsMod;
  const checkSheetsMod = createCheckSheets(
    stage3,
    callFormatMod,
    scopeMod,
    citationCoreMod,
    checkTargetsMod,
  );
  const {
    monthGaps,
    withPassages,
    offerPassages,
    fitted,
    shareOf,
    omittedSheetLines,
    withSheetNotes,
    besideCheck,
    citedNumbersIn,
    drawnTask,
    planOfDelivery,
    sentencesBesideSheets,
  } = checkSheetsMod;
  const checkDirectMod = createCheckDirect(stage3);
  const { shareChanged, releaseTask, nextInOrder, directCheck, resumeCheck, overLine } =
    checkDirectMod;
  const checkFactsMod = createCheckFacts(stage3, citationCoreMod, checkTargetsMod);
  const {
    sentenceIdOf,
    sentencesNow,
    standsAmong,
    resultsNow,
    numberRuns,
    checkFacts,
    heldIn,
    sharedFacts,
  } = checkFactsMod;
  const checkShareMod = createCheckShare(stage3, readPartsMod, checkSheetsMod, checkFactsMod);
  const { standingShareState, redoLeadOf, redoOf, rowsAsked, packDrawn, inItsTask } = checkShareMod;

  const checkTurns = createCheckTurns(deps.checkTask, deps.landJudged);

  /**
   * The next sentences of a check IncarnaMind started, drawn from what its runs share (#3946), with
   * their Passages; a draw too long for the shared bound (#3941) keeps what fits and gives back the
   * rest. Sentences too long on a `page` of their own without the rules are marked Not checked
   * ("too-long") instead of being cut (#3948). A workbook's sheets keep their room beside the
   * sentences, for `packDrawn` to give (#3974).
   */
  const drawShared = async (
    pairing: AdmittedPairing,
    mindId: string,
    share: CheckShare,
    every: boolean,
    build: (part: DrawnPart) => object,
    page: (part: DrawnPart) => object,
    howOf: (holds: CheckHolds) => PageRules,
    includeUnchangedSheets = false,
    onTask?: (task: string) => void,
    conversation?: {
      scopeMindId: string;
      runKey: string;
      handed: boolean;
      afterAlone: boolean;
      redo?: Redo;
      numbering?: CheckNumbering;
      writeCheck?: boolean;
      only?: boolean;
      onlyNarrow?: SingleSentenceCheckScope;
      offer?: {
        taskSuffix: string;
        onPlainFallback: (plainTask: object) => void;
      };
      givenHow?: (holds: CheckHolds) => {
        how: string;
        commit: () => void;
      };
    },
  ): Promise<Judged<DrawnTask>> => {
    const party =
      grant?.kind === "check"
        ? (grant.runPrefix ?? "check")
        : grant?.kind === "conversation"
          ? (grant.checkRunPrefix ?? "conversation")
          : undefined;

    const narrow = conversation?.onlyNarrow ?? narrowCheck.narrowOf(grant);
    const allDocuments = allDocumentsOfGrant(grant);
    const searchesAll = allDocuments || narrow?.allDocuments === true;
    const sharedTask = {
      share,
      ...(party !== undefined && { party }),
      ...(narrow && { narrow }),
      ...(allDocuments && { allDocuments: true }),
      ...(!conversation?.offer && !deps.mindReadOnly?.(mindId) && { settleAgent: pairing.name }),
    };
    if (conversation) {
      const { scopeMindId, runKey, handed, afterAlone, redo, numbering } = conversation;
      const drawBound = conversation.offer ? DEFAULT_RESULT_BOUND : bound;
      const prioritize = redo && redo.why.size > 0 ? new Set(redo.why.keys()) : undefined;
      const pageCapFor = conversationCheckDraw(conversation, share, deps);
      let tooLongTotal = 0;
      const tooLongVerdicts: CheckVerdictEntry[] = [];
      for (;;) {
        const peeked = await checkTurns.task(
          mindId,
          checkReach(pairing),
          every,
          libraryVersionOf(pairing, scopeMindId),
          {
            ...sharedTask,
            most: Number.MAX_SAFE_INTEGER,
            ...(prioritize && { prioritize }),
            ...(numbering && { numbering }),
            ...(conversation?.offer && { taskSuffix: conversation.offer.taskSuffix }),
          },
          true,
        );
        if (!peeked.ok || peeked.value.sentences.length === 0) {
          return peeked.ok
            ? {
                ok: true,
                value: {
                  task: peeked.value.task,
                  sentences: [],
                  ...(tooLongTotal > 0 && { tooLongCount: tooLongTotal }),
                  ...(tooLongVerdicts.length > 0 && { tooLongVerdicts }),
                  ...(peeked.value.sheets && { sheets: peeked.value.sheets }),
                  ...(peeked.value.framingSheets && {
                    framingSheets: peeked.value.framingSheets,
                  }),
                  ...(peeked.value.sheetFraming && { sheetFraming: peeked.value.sheetFraming }),
                },
              }
            : peeked;
        }
        const allPending = [...peeked.value.sentences];
        assertEditableMind(mindId);
        const { pageCap, isWorkbookPage } = pageCapFor(allPending);
        const { sheets, framingSheets, sheetFraming, frames, slides } = peeked.value;
        const frameById = new Map((frames ?? []).map((each) => [each.id, each]));
        const slidesMap = slides ? { ...slides } : undefined;
        const { sheetsKey, buildRequiredFor, isCoveredUnderLastKey } =
          workbookSheets.buildRequiredForOf(sheets, framingSheets, sheetFraming);
        const sentSheets =
          sheets &&
          sheets.length > 0 &&
          (includeUnchangedSheets || !isCoveredUnderLastKey(allPending))
            ? sheets
            : undefined;
        const sentFramingSheets = sentSheets ? (framingSheets ?? sentSheets) : undefined;
        const sentSheetFraming = sentSheets ? sheetFraming : undefined;
        const { how } = howOf({
          ...frameHolds(peeked.value),
          sheets: sheets !== undefined && sheets.length > 0,
          ...(slides && { slides: true }),
          rows: rowsAsked(sentSheets, sentSheetFraming),
        });
        const suffixDigits = String(share.tasks.size + 2).length;
        const provisionalTask = `${peeked.value.task.split(".")[0]}.${"9".repeat(suffixDigits)}`;
        const sheetNotes = sentSheets
          ? omittedSheetLines(
              sentSheetFraming && sentSheetFraming.length > 0
                ? buildSheetFramingPlan(sentSheetFraming, prioritySheetsFor(allPending))
                : undefined,
            )
          : [];
        const pagedSheets: Pick<DrawnPart, "sheets" | "sheetsNext" | "sheetNotes"> = sentSheets
          ? { sheets: [], sheetsNext: Number.MAX_SAFE_INTEGER, sheetNotes }
          : {};
        const fitsConvAlone = (
          candidate: AgentCheckSentence,
          ownFrames: AgentCheckFrame[],
          taskId: string,
          useSlides: Readonly<Record<string, string>> | undefined = slidesMap,
        ) =>
          resultFitsBound(
            page(aloneDrawnPart(taskId, candidate, ownFrames, useSlides, pagedSheets)),
            drawBound,
          );
        const tooLongIds = fitPendingOptional(
          allPending,
          pageCap,
          frameById,
          (item, ownFrames, useSlides) =>
            fitsConvAlone(item, ownFrames, provisionalTask, useSlides),
          slidesMap,
        ).flatMap((at) => (allPending[at] ? [sentenceIdOf(allPending[at])] : []));
        if (tooLongIds.length > 0) {
          if (conversation?.offer) {
            return { ok: true, value: { task: provisionalTask, sentences: [] } };
          }
          const longIds = new Set(tooLongIds);
          const claimedLong = await checkTurns.task(
            mindId,
            checkReach(pairing),
            every,
            libraryVersionOf(pairing, scopeMindId),
            {
              ...sharedTask,
              most: longIds.size,
              onlyIds: longIds,
              ...(numbering && { numbering }),
            },
          );
          if (!claimedLong.ok) return claimedLong;
          if (claimedLong.value.sentences.length > 0) {
            const markedLong = deps.markTooLong(
              mindId,
              checkReach(pairing),
              pairing.name,
              claimedLong.value.task,
              claimedLong.value.sentences.map((each) => each.n),
              libraryVersionOf(pairing, scopeMindId),
              share,
              searchesAll,
            );
            if (!markedLong.ok) {
              deps.giveBack(claimedLong.value.task, share);
              return markedLong;
            }
            tooLongTotal += markedLong.value;
            for (const each of claimedLong.value.sentences.slice(0, markedLong.value)) {
              tooLongVerdicts.push({ id: sentenceIdOf(each), verdict: "not_checked" });
            }
          }
          continue;
        }
        const standing = afterAlone
          ? null
          : standingShareState(pairing, mindId, scopeMindId, runKey, share, allPending);
        const factsFor = (
          taskId: string,
          numbers: readonly number[],
          leftNow: number,
        ): string | undefined => {
          if (!standing) return undefined;
          if (!handed && standing.held.length === 0) return undefined;
          return checkFacts(
            standing.held,
            numbers.length > 0
              ? { task: taskId, numbers, total: standing.total, left: leftNow }
              : null,
          );
        };
        const pageOf = (
          count: number,
          sheetsPart: Pick<DrawnPart, "sheets" | "sheetsNext" | "sheetNotes">,
        ) => {
          const slice = allPending.slice(0, count);
          const sentences: AgentCheckSentence[] = slice.map(({ id: _id, ...pub }) => pub);
          const sentFrames = framesOf(sentences, frameById);
          const leftNow = Math.max(0, allPending.length - count);
          const redoLead = redoLeadOf(
            redo,
            slice.map((each) => ({ n: each.n, id: sentenceIdOf(each) })),
          );
          const facts = factsFor(
            provisionalTask,
            sentences.map((each) => each.n),
            leftNow,
          );
          return build({
            task: provisionalTask,
            ...frameParts(sentFrames, slidesMap),
            sentences,
            left: leftNow,
            how,
            ...(facts !== undefined && { facts }),
            ...(redoLead !== undefined && { redoLead }),
            ...sheetsPart,
          });
        };
        let shownCount: number;
        if (sentSheets) {
          const beside = sentencesBesideSheets(pageOf(0, pagedSheets), sentSheets);
          shownCount = beside.whole
            ? fitWhileBound(
                pageCap,
                (c) => pageOf(c, { sheets: sentSheets, sheetNotes }),
                drawBound,
              ).count
            : fitWhileBound(pageCap, (c) => pageOf(c, pagedSheets), beside.within).count;
          // A sentence too long for its share beside the sheets still goes, its sheets all in parts.
          if (shownCount === 0) {
            shownCount = fitWhileBound(pageCap, (c) => pageOf(c, pagedSheets), drawBound).count;
          }
        } else {
          shownCount = fitWhileBound(pageCap, (c) => pageOf(c, {}), drawBound).count;
        }
        if (isWorkbookPage && shownCount > 0) {
          shownCount = alignWorkbookRowBoundary(allPending, shownCount, false);
        }
        if (shownCount === 0) {
          if (every) share.everyParties.add(party ?? "");
          const emptyFacts = factsFor(provisionalTask, [], allPending.length);
          return {
            ok: true,
            value: {
              task: provisionalTask,
              sentences: [],
              how,
              ...(emptyFacts !== undefined && { facts: emptyFacts }),
              ...(tooLongTotal > 0 && { tooLongCount: tooLongTotal }),
              ...(tooLongVerdicts.length > 0 && { tooLongVerdicts }),
              waits: true,
            },
          };
        }
        const keptIds = allPending.slice(0, shownCount).map(sentenceIdOf);
        const keptSet = new Set(keptIds);
        const claimed = await checkTurns.task(
          mindId,
          checkReach(pairing),
          every,
          libraryVersionOf(pairing, scopeMindId),
          {
            ...sharedTask,
            most: keptIds.length,
            ...(prioritize && { prioritize }),
            onlyIds: keptSet,
            ...(numbering && { numbering }),
            ...(conversation?.offer && { taskSuffix: conversation.offer.taskSuffix }),
          },
        );
        if (!claimed.ok) return claimed;
        if (claimed.value.sentences.length === 0) continue;
        const claimedTask = claimed.value.task;
        if (!conversation?.offer && (!sheets || sheets.length === 0)) {
          fallbackNonWorkbookTasks.add(claimedTask);
        }
        const { sentences: finalSentences, frameParts: finalFrameParts } = trimClaimedOptional(
          claimed.value.sentences,
          claimed.value.frames,
          claimed.value.slides,
          (item, ownFrames, useSlides) => fitsConvAlone(item, ownFrames, claimedTask, useSlides),
        );
        deps.reconcileDelivered?.(claimedTask, finalSentences, finalFrameParts.frames);
        const finalIds = claimed.value.sentences.map(sentenceIdOf);
        if (!conversation?.offer) {
          heldTasks.set(mindId, claimedTask);
          tasksGiven.push(claimedTask);
          onTask?.(claimedTask);
        }
        const finalRedoLead = redoLeadOf(
          redo,
          finalSentences.map((each, index) => ({ n: each.n, id: finalIds[index] ?? "" })),
        );
        const factsNow = () =>
          factsFor(
            claimedTask,
            finalSentences.map((each) => each.n),
            share.left,
          );
        const factsBefore = factsNow();
        const references = referencesBeside(
          deps.claimReferences,
          share,
          claimedTask,
          claimed.value.referenceOffer,
          (asked) =>
            build({
              task: claimedTask,
              ...finalFrameParts,
              sentences: finalSentences,
              ...(asked && { references: asked }),
              left: share.left,
              how,
              ...(factsBefore !== undefined && { facts: factsBefore }),
              ...(finalRedoLead !== undefined && { redoLead: finalRedoLead }),
            }),
          drawBound,
        );
        const finalFacts = factsNow();
        const inherited =
          !sentSheets && sheetsKey !== null
            ? (() => {
                const req = buildRequiredFor(finalSentences);
                return req
                  ? {
                      sheetsKey,
                      framingSheets: req.framingSheets,
                      plan: req.plan,
                      requiredEnd: req.requiredEnd,
                      totalEntries: req.totalEntries,
                    }
                  : undefined;
              })()
            : undefined;
        const givenHow = conversation.givenHow;
        const makeOffer = (
          sentences: AgentCheckSentence[],
          candidateHow: string,
          passages?: AgentCheckPassage[],
        ) =>
          build({
            task: claimedTask,
            ...finalFrameParts,
            sentences,
            ...(references && { references }),
            ...(passages && { passages }),
            left: share.left,
            how: candidateHow,
            ...(finalFacts !== undefined && { facts: finalFacts }),
            ...(finalRedoLead !== undefined && { redoLead: finalRedoLead }),
          });
        const offerWithPassages =
          givenHow && !sentSheets && (!sheets || sheets.length === 0)
            ? await offerPassages(mindId, claimed.value, {
                onLoadError: (error) => {
                  if (error instanceof AgentRefusedError) throw error;
                  deps.reportError(error);
                },
                givenHow: () =>
                  givenHow({
                    ...frameHolds(peeked.value),
                    sheets: false,
                    ...(finalFrameParts.slides && { slides: true }),
                    rows: false,
                  }),
                makeCandidate: makeOffer,
                plainSentences: finalSentences,
                plainHow: how,
                onPlainFallback: conversation.offer?.onPlainFallback,
                resultFits: (value) => resultFitsBound(value, drawBound),
              })
            : null;
        return {
          ok: true,
          value: {
            task: claimedTask,
            ...finalFrameParts,
            sentences: offerWithPassages ? offerWithPassages.sentences : finalSentences,
            ...(references && { references }),
            ...(offerWithPassages && { passages: offerWithPassages.passages }),
            how: offerWithPassages ? offerWithPassages.how : how,
            ...(finalFacts !== undefined && { facts: finalFacts }),
            ...(finalRedoLead !== undefined && { redoLead: finalRedoLead }),
            ...(tooLongTotal > 0 && { tooLongCount: tooLongTotal }),
            ...(tooLongVerdicts.length > 0 && { tooLongVerdicts }),
            ...(sentSheets && { sheets: sentSheets }),
            ...(sentFramingSheets && { framingSheets: sentFramingSheets }),
            ...(sentSheetFraming && { sheetFraming: sentSheetFraming }),
            ...(inherited && { inheritedSheets: inherited }),
          },
        };
      }
    }

    const buttonTooLongVerdicts: CheckVerdictEntry[] = [];
    for (;;) {
      const { taskLimits, rollback } = claimSharedDraw(share, draws, deps);
      const drawn = await checkTurns.task(
        mindId,
        checkReach(pairing),
        every,
        libraryVersionOf(pairing, mindId),
        { ...sharedTask, ...taskLimits },
      );
      if (!drawn.ok || drawn.value.sentences.length === 0) {
        rollback();
        return drawn.ok
          ? {
              ok: true,
              value: {
                task: drawn.value.task,
                sentences: [],
                passages: [],
                ...(buttonTooLongVerdicts.length > 0 && {
                  tooLongVerdicts: buttonTooLongVerdicts,
                }),
                ...(drawn.value.sheets && { sheets: drawn.value.sheets }),
                ...(drawn.value.framingSheets && { framingSheets: drawn.value.framingSheets }),
                ...(drawn.value.sheetFraming && { sheetFraming: drawn.value.sheetFraming }),
              },
            }
          : drawn;
      }
      if (deps.mindReadOnly?.(mindId)) {
        rollback();
        throw new MindReadOnlyError({ key: "error.mind.newerVersionEdit" });
      }
      draws += 1;
      const { task, sheets, framingSheets, sheetFraming, frames, slides } = drawn.value;
      const frameById = new Map((frames ?? []).map((each) => [each.id, each]));
      const slidesMap = slides ? { ...slides } : undefined;
      if (!sheets || sheets.length === 0) {
        fallbackNonWorkbookTasks.add(task);
      }
      const { sheetsKey, buildRequiredFor, isCoveredUnderLastKey } =
        workbookSheets.buildRequiredForOf(sheets, framingSheets, sheetFraming);
      const sentSheets =
        sheets &&
        sheets.length > 0 &&
        (includeUnchangedSheets || !isCoveredUnderLastKey(drawn.value.sentences))
          ? sheets
          : undefined;
      const sentFramingSheets = sentSheets ? (framingSheets ?? sentSheets) : undefined;
      const sentSheetFraming = sentSheets ? sheetFraming : undefined;
      const { how, short } = howOf({
        ...frameHolds(drawn.value),
        sheets: sheets !== undefined && sheets.length > 0,
        ...(slides && { slides: true }),
        rows: rowsAsked(sentSheets, sentSheetFraming),
      });
      heldTasks.set(mindId, task);
      tasksGiven.push(task);
      onTask?.(task);
      let read: Awaited<ReturnType<typeof withPassages>>;
      try {
        read = await withPassages(mindId, drawn.value);
      } catch (error) {
        // A draw that can't be sent leaves its sentences to another run (#3946).
        releaseTask(mindId, task, share);
        rollback();
        throw error;
      }
      const fitWith = (
        sheetsPart: Pick<DrawnPart, "sheets" | "sheetsNext" | "sheetNotes">,
        within: ResultBound,
        alonePart: Pick<DrawnPart, "sheets" | "sheetsNext" | "sheetNotes">,
        entries: typeof read = read,
        allowDropRequired = true,
      ) => {
        const fitsAlone = (
          sentence: AgentCheckSentence,
          ownFrames: AgentCheckFrame[],
          useSlides: Readonly<Record<string, string>> | undefined = slidesMap,
        ) =>
          resultFits(
            page(
              aloneDrawnPart(task, sentence, ownFrames, useSlides, { passages: [], ...alonePart }),
            ),
          );
        return fitted(
          trimEntriesOptional(entries, frameById, fitsAlone, slidesMap),
          (sentences, passages, sentFrames, evidenceOmitted) =>
            build({
              task,
              ...frameParts(sentFrames, slidesMap),
              sentences,
              passages,
              left: share.left + (drawn.value.sentences.length - sentences.length),
              how: howBeside(how, read, sentences, evidenceOmitted),
              ...sheetsPart,
            }),
          frameById,
          fitsAlone,
          (value) => resultFitsBound(value, within),
          allowDropRequired,
        );
      };
      const sheetNotes = sentSheets
        ? omittedSheetLines(
            sentSheetFraming && sentSheetFraming.length > 0
              ? buildSheetFramingPlan(sentSheetFraming, prioritySheetsFor(drawn.value.sentences))
              : undefined,
          )
        : undefined;
      const paged = sentSheets
        ? { sheets: [], sheetsNext: Number.MAX_SAFE_INTEGER, sheetNotes }
        : {};
      const beside = sentSheets
        ? sentencesBesideSheets(
            build({ task, sentences: [], passages: [], left: share.left, how, ...paged }),
            sentSheets,
          )
        : null;
      const fit = fitFigurePage(read, share.rowRest, (page, way) => {
        let tookSheetsRoom = false;
        const heldLine = way.withoutHeldLine
          ? sharedFacts(share, { ...drawn.value, sentences: [], left: share.left }, false)
          : undefined;
        const whole = boundBeside(bound, heldLine);
        const besideSheets = boundBeside(beside?.within ?? bound, heldLine);
        const fitted = fitWorkbookTaskPage({
          entries: page,
          drawnSentences: page.map((each) => each.sentence),
          hasSentSheets: sentSheets !== undefined,
          besideWhole: beside?.whole ?? false,
          cutRowBesideSheets: way.cutRowBesideSheets,
          fitWhole: (entries) =>
            fitWith({ sheets: sentSheets, sheetNotes }, whole, paged, entries, false),
          fitBeside: (entries) => fitWith(paged, besideSheets, paged, entries, false),
          fitFull: (entries) => {
            tookSheetsRoom = sentSheets !== undefined;
            return fitWith(paged, whole, paged, entries, true);
          },
        });
        return { ...fitted, tookSheetsRoom };
      });
      if (fit.consumed < drawn.value.sentences.length) {
        deps.trim(mindId, task, share, fit.consumed);
      }
      if (fit.tooLong.length > 0) {
        const markedLong = deps.markTooLong(
          mindId,
          checkReach(pairing),
          pairing.name,
          task,
          fit.tooLong,
          libraryVersionOf(pairing, mindId),
          share,
          searchesAll,
        );
        if (!markedLong.ok) {
          releaseTask(mindId, task, share);
          return markedLong;
        }
        if (markedLong.value > 0) {
          const longNumbers = new Set(fit.tooLong);
          const markedLongSentences = drawn.value.sentences
            .filter((each) => longNumbers.has(each.n))
            .slice(0, markedLong.value);
          for (const each of markedLongSentences) {
            buttonTooLongVerdicts.push({ id: sentenceIdOf(each), verdict: "not_checked" });
          }
        }
      }
      if (fit.sentences.length > 0) {
        deps.reconcileDelivered?.(task, fit.sentences, fit.frames);
        shareChanged("drawn");
        const references = referencesBeside(
          deps.claimReferences,
          share,
          task,
          drawn.value.referenceOffer,
          (asked) =>
            build({
              task,
              ...frameParts(fit.frames, slidesMap),
              sentences: fit.sentences,
              ...(asked && { references: asked }),
              passages: fit.passages,
              left: share.left,
              how,
            }),
          bound,
        );
        const inherited =
          !sentSheets && sheetsKey !== null
            ? (() => {
                const req = buildRequiredFor(fit.sentences);
                return req
                  ? {
                      sheetsKey,
                      framingSheets: req.framingSheets,
                      plan: req.plan,
                      requiredEnd: req.requiredEnd,
                      totalEntries: req.totalEntries,
                    }
                  : undefined;
              })()
            : undefined;
        return {
          ok: true,
          value: {
            task,
            ...frameParts(fit.frames, slidesMap),
            sentences: fit.sentences,
            ...(references && { references }),
            passages: fit.passages,
            how: howBeside(short ?? how, read, fit.sentences, fit.evidenceOmitted),
            ...(buttonTooLongVerdicts.length > 0 && {
              tooLongVerdicts: buttonTooLongVerdicts,
            }),
            ...(sentSheets && { sheets: sentSheets }),
            ...(sentFramingSheets && { framingSheets: sentFramingSheets }),
            ...(sentSheetFraming && { sheetFraming: sentSheetFraming }),
            ...(inherited && { inheritedSheets: inherited }),
          },
        };
      }
      if (fit.tooLong.length === 0) {
        releaseTask(mindId, task, share);
        // A draw that gave none isn't counted, so the first delivered draw stays small.
        draws -= 1;
        rollback();
        return {
          ok: true,
          value: {
            task,
            sentences: [],
            passages: [],
            how,
            ...(buttonTooLongVerdicts.length > 0 && {
              tooLongVerdicts: buttonTooLongVerdicts,
            }),
            waits: true,
          },
        };
      }
      if (heldTasks.get(mindId) === task) heldTasks.delete(mindId);
    }
  };

  /**
   * The next page of a check of `mind` its own AI was asked for in chat (#3342), as
   * `check_mind_yourself` gives it, or as `report_check` hands it on `around` what the report
   * says (#3948). A sentence that fits only on a page of its own waits for one: the rules go alone
   * before it, or the report says to call for it. A page handed on gives `around` the check's
   * facts, for the report to lead with. With `lead`, a call's page first says them for this check,
   * or what the plain check a check of every sentence again begins over gave out and holds. With
   * `redo`, a report's sentences to report again come first, and it says so.
   */
  const directPage = <R extends object>(
    pairing: AdmittedPairing,
    mind: Mind,
    every: boolean,
    scopeMindId: string,
    aside: ReturnType<typeof besideCheck>["aside"],
    runKey: string,
    way: RulesWay,
    lead: DirectCheck | null,
    around: (page: AgentCheckTask, facts?: string) => R,
    redo?: Redo,
    carried?: string,
    tooLongBefore = 0,
  ): DirectPage<R> => {
    const existing = deps.checkRuns.direct.get(directKey(pairing.id, mind.id));
    if (way === "call" && existing) refs.forgetUnanswered(existing);
    const found = deps.checkTask(
      mind.id,
      checkReach(pairing),
      every,
      libraryVersionOf(pairing, scopeMindId),
      undefined,
      false,
      runKey,
      existing?.again?.apart,
      {
        references: existing?.references,
        ...(every && existing?.again && { doneIds: existing.again.ids }),
        ...(way === "call" && !deps.mindReadOnly?.(mind.id) && { settleAgent: pairing.name }),
      },
    );
    if (!found.ok) throw notJudged(found.reason, mind, pairing);
    workOut.checks(pairing.id, mind.id);
    const {
      task,
      frames,
      slides,
      sentences: allSentences,
      referenceOffer,
      sheets,
      framingSheets,
      sheetFraming,
    } = found.value;
    const check = directCheck(pairing.id, mind.id);
    const doneInAgain = every ? check.again : undefined;
    const inOrder = doneInAgain
      ? allSentences.filter((each) => !doneInAgain.ids.has(sentenceIdOf(each)))
      : allSentences;
    const pendingSentences = redo
      ? [
          ...inOrder.filter((each) => redo.why.has(sentenceIdOf(each))),
          ...inOrder.filter((each) => !redo.why.has(sentenceIdOf(each))),
        ]
      : inOrder;
    if (doneInAgain && pendingSentences.length === 0) doneInAgain.done = true;
    if (pendingSentences.length > 0) assertEditableMind(mind.id);
    const read = (all: boolean) => sentencesNow(pairing, mind.id, all, scopeMindId, runKey);
    const inNote = way === "handed" || lead !== null ? read(true) : null;
    const now = inNote ? resultsNow(inNote) : null;
    // A check of every sentence again leaves out of its pages what it judged, even a sentence whose
    // result the User took off since: whether a result stands is read from the Note.
    const toJudge = now ? (every ? (read(false)?.sentences ?? null) : pendingSentences) : null;
    const standsIn = (subject: DirectCheck): ((id: string) => boolean) | null =>
      now && toJudge ? standsAmong(now, toJudge, subject.landed) : null;
    const overStands = lead && lead !== check ? standsIn(lead) : null;
    const overWords = lead && overStands ? overLine(lead, overStands) : null;
    // The page just after the rules came alone leaves the facts out: they came with the rules, and
    // that page is sized for the sentence that had no room beside them.
    const checkStands =
      way === "handed" || (way === "call" && lead === check) ? standsIn(check) : null;
    const uncountedHeadings = new Set(inNote?.uncountedHeadingIds ?? []);
    const held = checkStands
      ? heldIn(
          check.tasks,
          check.landed.keys(),
          (id) => !uncountedHeadings.has(id) && checkStands(id),
        )
      : [];
    const skippedNow = new Set(inNote?.skippedIds ?? []);
    // A sentence left with nothing to check by another's result is neither given again nor held.
    const total = new Set([
      ...[...check.tasks.values()]
        .flatMap((numbers) => [...numbers.values()])
        .filter(
          (id) =>
            !uncountedHeadings.has(id) &&
            (now === null ||
              (now.has(id) && (!skippedNow.has(id) || check.landed.get(id) === null))),
        ),
      ...pendingSentences.map(sentenceIdOf),
    ]).size;
    const factsOf = (list: readonly { n: number }[]) =>
      checkFacts(held, { task, numbers: list.map((each) => each.n), total });
    // A page handed on gives its facts to the report, which leads with them.
    const leadOf = (how: string, list: readonly { n: number }[]) => {
      if (overWords !== null) return `${overWords}\n${how}`;
      return way === "handed" || held.length === 0 ? how : `${factsOf(list)}\n${how}`;
    };
    const handedOn = (page: AgentCheckTask) =>
      around(page, way === "handed" ? factsOf(page.sentences) : undefined);
    const title = clipLabel(mindName(mind));
    const { sheetsKey, buildRequiredFor, isCoveredUnderLastKey } =
      workbookSheets.buildRequiredForOf(sheets, framingSheets, sheetFraming);
    const includeUnchangedSheets = way !== "handed";
    /**
     * A direct task's result with its workbook's sheets in what is left of the bound, the rest
     * in parts read with `sheetsFrom`, and what was handed out recorded for the task's report
     * (#3974). Unchanged covered sheets on a report-handed page are inherited instead of resent (#4339).
     */
    const packDirectSheets = <P extends object>(
      listed: readonly { cell?: string }[],
      sendSheets: boolean,
      build: SheetsBuild<P>,
    ): P => {
      if (!sheets || sheets.length === 0) {
        fallbackNonWorkbookTasks.add(task);
        return build(undefined, undefined, []);
      }
      if (!sendSheets && sheetsKey !== null) {
        const req = buildRequiredFor(listed);
        if (req) workbookSheets.recordInherited(mind.id, task, pairing.id, { sheetsKey, ...req });
        return build(undefined, undefined, []);
      }
      const priorities = prioritySheetsFor(listed);
      const orderedFraming = orderFramingSheets(framingSheets ?? sheets, priorities);
      const plan =
        sheetFraming && sheetFraming.length > 0
          ? buildSheetFramingPlan(sheetFraming, priorities)
          : undefined;
      const sheetNotes = omittedSheetLines(plan);
      const packed = packWorkbookSheets({
        sheets,
        framingSheets: orderedFraming,
        plan,
        withoutFigures: rowsWithoutFiguresOf(sheetFraming),
        from: undefined,
        buildResult: (partSheets, sheetsNext) => build(partSheets, sheetsNext, sheetNotes),
        maxTokens: bound.tokens,
        maxBytes: bound.bytes,
      });
      workbookSheets.recordDelivery(
        mind.id,
        task,
        pairing.id,
        orderedFraming,
        plan,
        packed.totalEntries,
        packed.deliveredEnd,
        packed.usedFraming,
        sheetsKey ?? JSON.stringify(sheets),
      );
      return build(packed.sheets, packed.sheetsNext, sheetNotes);
    };
    const tooLongText = (count: number) =>
      count > 0
        ? t(
            count === 1 ? "agents.check.sentenceTooLong.one" : "agents.check.sentenceTooLong.other",
            { count },
          )
        : undefined;
    let tooLongNotice = tooLongText(tooLongBefore);
    if (pendingSentences.length > 0) {
      const initialSentSheets =
        sheets &&
        sheets.length > 0 &&
        (includeUnchangedSheets || !isCoveredUnderLastKey(pendingSentences.slice(0, 1)))
          ? sheets
          : undefined;
      const pointer = rulesGivenLine(every);
      const howTo = howFor(
        mind.id,
        {
          given: false,
          folderId: mind.folderId,
          ...frameHolds(found.value),
          sheets: sheets !== undefined && sheets.length > 0,
          ...(slides && { slides: true }),
          notRead: aside.notRead !== undefined,
          rows: rowsAsked(initialSentSheets, initialSentSheets ? sheetFraming : undefined),
        },
        way,
      );
      const rules: { how: string; sent?: JudgingRules } = howTo.sent ? howTo : { how: pointer };
      // Named by their numbers on this page, so a model that left them out sees them (#3948).
      const redoLead = (list: typeof pendingSentences): string | undefined =>
        redoLeadOf(
          redo,
          list.map((each) => ({ n: each.n, id: sentenceIdOf(each) })),
        );
      // Every sentence is sized alone in a task of its own, all saying the same counts.
      const moreTexts = new Map<string, string | undefined>();
      const shown = ({ id: _id, ...sentence }: (typeof pendingSentences)[number]) => sentence;
      const framesList = [...(frames ?? [])];
      const slidesMap = slides ? { ...slides } : undefined;
      const buildTask = (
        list: typeof pendingSentences,
        rest: number,
        totalCount: number,
        useSheets: string[] | undefined,
        sheetsNext: number | undefined,
        sheetNotes: readonly string[],
        longCount: number,
        how: string,
        useSlides: Readonly<Record<string, string>> | undefined = slidesMap,
      ): AgentCheckTask => {
        const moreKey = `${longCount}:${rest}:${totalCount}`;
        let more = moreTexts.get(moreKey);
        if (!moreTexts.has(moreKey)) {
          more = joinLeft(
            tooLongText(longCount),
            rest > 0
              ? t(
                  every
                    ? rest === 1
                      ? "agents.check.sentencesLeftAgain.one"
                      : "agents.check.sentencesLeftAgain.other"
                    : rest === 1
                      ? "agents.check.sentencesLeft.one"
                      : "agents.check.sentencesLeft.other",
                  { count: rest, total: totalCount },
                )
              : undefined,
          );
          moreTexts.set(moreKey, more);
        }
        const used = new Set(list.map((each) => each.frame));
        const listFrames = framesList.filter((each) => used.has(each.id));
        return {
          mindId: mind.id,
          title,
          task,
          how: withSheetNotes(how, sheetsNext, sheetNotes),
          ...frameParts(listFrames, useSlides),
          sentences: list.map(shown),
          ...citedNumbersIn(mind.id, list),
          ...(useSheets && useSheets.length > 0 && { sheets: useSheets }),
          ...(sheetsNext !== undefined && { sheetsNext }),
          ...aside,
          ...(more !== undefined && { more }),
        };
      };
      const markTooLongBatch = (batch: typeof pendingSentences) => {
        const ns = batch.map((each) => each.n);
        const markedLong = deps.markTooLong(
          mind.id,
          checkReach(pairing),
          pairing.name,
          task,
          ns,
          libraryVersionOf(pairing, scopeMindId),
        );
        if (!markedLong.ok) throw notJudged(markedLong.reason, mind, pairing);
        if (doneInAgain) {
          for (const each of batch) doneInAgain.ids.add(sentenceIdOf(each));
        }
      };
      const recordAgainTask = (shown: typeof eligible) => {
        if (!every) return;
        if (!check.again) {
          check.again = { ids: new Set(), byTask: new Map(), done: false, apart: randomUUID() };
          for (const each of tooLongItems) check.again.ids.add(sentenceIdOf(each));
        }
        check.again.byTask.set(task, new Map(shown.map((each) => [each.n, sentenceIdOf(each)])));
      };
      // Sentences too long to fit whole on a page of their own without the rules are never cut: mark
      // Not checked ("too-long"), the same whichever page they would have been on (#3948).
      const fittedDirect = fitDirectPending({
        pending: pendingSentences,
        tooLongBefore,
        frames: framesList,
        slides: slidesMap,
        bound,
        envelope: (sentence, longCount, useSlides) => ({
          ...buildTask(
            [sentence],
            pendingSentences.length - 1,
            pendingSentences.length,
            undefined,
            undefined,
            [],
            longCount,
            rulesGivenLine(true),
            useSlides,
          ),
          sentences: [],
          citedNumbers: undefined,
        }),
        shown,
        cited: (sentence) => citedNumbersIn(mind.id, [sentence]),
      });
      const tooLongItems = fittedDirect.tooLong;
      const tooLongCount = () => tooLongBefore + tooLongItems.length;
      let eligible = fittedDirect.eligible;
      if (tooLongItems.length > 0) {
        markTooLongBatch(tooLongItems);
        tooLongNotice = tooLongText(tooLongCount());
      }
      // Match the per-sentence size test against the exact final page envelope so a boundary
      // sentence never yields an empty `sentences: []` part first (#3941).
      while (eligible.length > 0) {
        const pageOf = (
          count: number,
          useSheets?: string[],
          sheetsNext?: number,
          sheetNotes: readonly string[] = [],
          how = rules.how,
        ) => {
          const list = eligible.slice(0, count);
          // The page just after the rules came alone is a call's, which no report leads, and the
          // facts came with the rules: led by nothing, a sentence is too long or not the same way
          // whatever the check holds (#3948).
          const first = how === pointer ? undefined : redoLead(list);
          const said = first === undefined ? how : `${first}\n${how}`;
          return buildTask(
            list,
            eligible.length - count,
            eligible.length,
            useSheets,
            sheetsNext,
            sheetNotes,
            tooLongCount(),
            how === pointer ? said : leadOf(said, list),
          );
        };
        const isWorkbookDirect = hasWorkbookCells(eligible);
        const pageSentSheets =
          sheets &&
          sheets.length > 0 &&
          (includeUnchangedSheets || !isCoveredUnderLastKey(eligible.slice(0, 1)))
            ? sheets
            : undefined;
        const fitting = (how: string, wrap: (page: AgentCheckTask) => object): number =>
          fitInWindows(eligible.length, fittingIn(how, wrap));
        const fittingIn = (
          how: string,
          wrap: (page: AgentCheckTask) => object,
        ): ((window: number) => number) => {
          if (!pageSentSheets || pageSentSheets.length === 0) {
            return (window) =>
              fitWhile(window, (count) => wrap(pageOf(count, undefined, undefined, [], how))).count;
          }
          const sheetNotes = omittedSheetLines(
            sheetFraming && sheetFraming.length > 0
              ? buildSheetFramingPlan(sheetFraming, prioritySheetsFor(eligible))
              : undefined,
          );
          const paged = (count: number) =>
            wrap(pageOf(count, [], Number.MAX_SAFE_INTEGER, sheetNotes, how));
          const beside = sentencesBesideSheets(paged(0), pageSentSheets);
          return (window) =>
            fitWorkbookDirectSheetCount({
              isWorkbookDirect,
              besideWhole: beside.whole,
              eligibleCount: eligible.length,
              fitWithSheets: () =>
                fitWhile(window, (each) =>
                  wrap(pageOf(each, pageSentSheets, undefined, sheetNotes, how)),
                ).count,
              fitBeside: () => fitWhileBound(window, paged, beside.within).count,
              fitsWholeAt: (each) =>
                resultFitsBound(
                  wrap(pageOf(each, pageSentSheets, undefined, sheetNotes, how)),
                  bound,
                ),
              fitPagedFallback: () => fitWhile(window, paged).count,
            });
        };
        const rawShownCount = fitting(rules.how, handedOn);
        let shownCount =
          isWorkbookDirect && rawShownCount > 0
            ? alignWorkbookRowBoundary(eligible, rawShownCount, false)
            : rawShownCount;
        if (!pageSentSheets && sheets && sheets.length > 0 && shownCount > 1) {
          while (shownCount > 1 && !isCoveredUnderLastKey(eligible.slice(0, shownCount))) {
            shownCount -= 1;
          }
          if (isWorkbookDirect) {
            shownCount = alignWorkbookRowBoundary(eligible, shownCount, false);
          }
        }
        if (shownCount === 0) {
          // Too long beside the rules or a report, it may still fit a page of its own.
          const ownPage = fitting(pointer, (page) => page) > 0;
          // A report's result never carries the rules alone: the next call has room for them.
          if (ownPage && way === "handed") {
            return { kind: "waits", ...(tooLongNotice !== undefined && { tooLongNotice }) };
          }
          if (ownPage && rules.sent) {
            if (!check.tasks.has(task)) check.tasks.set(task, new Map());
            check.givenAt.set(task, nextInOrder());
            const call = callFor(every);
            const singleResult: AgentCheckTask = {
              mindId: mind.id,
              title,
              task,
              how: leadOf(rules.how, []),
              sentences: [],
              ...(aside.notRead !== undefined && { notRead: aside.notRead }),
              more:
                joinLeft(tooLongNotice, t("agents.check.rulesAlone", { call })) ??
                t("agents.check.rulesAlone", { call }),
            };
            const delivered = rulesTracker.deliverAlone({
              mindId: mind.id,
              rules: rules.how,
              sent: rules.sent,
              singleResult,
              from: carried,
              call,
              prefixes: [overWords ?? (held.length > 0 ? factsOf([]) : undefined), tooLongNotice],
            });
            return { kind: "alone", result: around(delivered.result), rules: delivered.rules };
          }
          const [firstTooLong, ...restEligible] = eligible;
          if (firstTooLong) {
            tooLongItems.push(firstTooLong);
            markTooLongBatch([firstTooLong]);
            tooLongNotice = tooLongText(tooLongCount());
          }
          eligible = restEligible;
          continue;
        }
        const directRefs = refs.fitDirect({
          check,
          offer: referenceOffer,
          sheets,
          shownCount,
          pageOf,
          handedOn,
          fitWhile,
          fitWhileBound,
          bound,
        });
        shownCount = directRefs.count;
        const shown = eligible.slice(0, shownCount);
        deps.keepTaskOnly(
          mind.id,
          task,
          shown.map((each) => each.n),
        );
        deps.reconcileDelivered?.(task, shown, framesList);
        recordAgainTask(shown);
        const named = check.tasks.get(task) ?? new Map<number, string>();
        for (const each of shown) named.set(each.n, sentenceIdOf(each));
        check.tasks.delete(task);
        check.tasks.set(task, named);
        check.givenAt.set(task, nextInOrder());
        check.ended = false;
        lastDirectTaskByMind.set(mind.id, task);
        const asks = directRefs.claim(task);
        return {
          kind: "page",
          result: packDirectSheets(
            shown,
            pageSentSheets !== undefined,
            (useSheets, sheetsNext, sheetNotes) =>
              handedOn(refs.withAsked(pageOf(shownCount, useSheets, sheetsNext, sheetNotes), asks)),
          ),
          count: shownCount,
          ...(rules.sent && { sent: rules.sent }),
        };
      }
      // Every sentence the list waited for was too long: what waited goes on without them (#4244).
      if (tooLongItems.length > 0 && referenceOffer && referenceOffer.length > 0) {
        return directPage(
          pairing,
          mind,
          every,
          scopeMindId,
          aside,
          runKey,
          way,
          lead,
          around,
          redo,
          carried,
          tooLongCount(),
        );
      }
    }
    // The task of a page with nothing left is handed out too, and its report answered as the core
    // answers it.
    if (!check.tasks.has(task)) check.tasks.set(task, new Map());
    check.givenAt.set(task, nextInOrder());
    return {
      kind: "none",
      task,
      title,
      ...(tooLongNotice !== undefined && { tooLongNotice }),
    };
  };

  /**
   * Synchronously confirms sentence handles (`[cite:<handle>.<n>]`, lists, ranges), inline Passage
   * quotes (`[cite:passageId: exact quote]`), and previously awaited file-path tokens against live
   * post-admission state, stripping malformed or unconfirmed tags cleanly (#3753).
   */
  const resolveInlineCitations = (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    texts: readonly string[],
    files: ResolvedInlineFiles,
    deferAdvice = false,
  ): {
    texts: string[];
    extraReports: AgentCheckedCitation[];
    extraReportSources: ReadonlyMap<
      AgentCheckedCitation,
      { documentId?: string; pendingAdvice?: PendingAdvice }
    >;
    read: string[];
    disclosed: string[];
  } => {
    const { byKey, failedReports, failedSources, mintedFiles, read } = files;
    const scanOptions = codeSpanHandleOptions(pairing, inScope);
    const foundTags = findReportableInlineTags(texts, scanOptions, pairing.id, passageCites);
    const extraReportSources = new Map<
      AgentCheckedCitation,
      { documentId?: string; pendingAdvice?: PendingAdvice }
    >([...failedSources].map(([report, documentId]) => [report, { documentId }]));
    if (foundTags.length === 0) {
      return { texts: [...texts], extraReports: [], extraReportSources, read: [], disclosed: [] };
    }
    const disclosed: string[] = [];
    let cachedNotShared: string | null | undefined;
    const extraNotShared = () => {
      if (cachedNotShared === undefined) cachedNotShared = notShared();
      return cachedNotShared;
    };
    let cachedLive: readonly LiveDocument[] | null = null;
    const liveDocs = () => {
      if (cachedLive === null) cachedLive = deps.liveDocuments();
      return cachedLive;
    };
    let excerptTokens = 0;

    // Re-verify any file tokens minted before the final await so no stale `found` attributes persist.
    for (const item of mintedFiles) {
      const kept = deps.citations.find(pairing.id, item.token);
      if (!kept || !usable(inScope, kept.documentId) || recheckKept(kept).check !== "found") {
        byKey.set(item.key, null);
        failedReports.push({
          cite: clip(item.raw, 120),
          check: "not-found",
          document: item.document,
          location: null,
          quote: item.quote,
          changed: false,
          text: t("agents.propose.citationNotFoundFile"),
        });
      }
    }

    const recordPassageCitation = (
      raw: string,
      passage: WindowedPassage,
      citation: Citation,
    ): string | null => {
      read.push(passage.documentId);
      const check =
        citation.check === "found" || citation.check === "cant-check"
          ? citation.check
          : "not-found";
      if (check === "found") {
        return citeTag(mint(pairing, citation).token);
      }
      const where = label(
        citation.location,
        citation.pageFrom,
        citation.pageTo,
        passage.documentId,
        citation.quote,
      );
      const passageText = excerpt(passage.text, null);
      const cost = estimateTokens(passageText);
      const includeExcerpt = excerptTokens + cost <= INLINE_EXCERPT_BUDGET;
      if (includeExcerpt) excerptTokens += cost;
      const detail =
        check === "cant-check"
          ? includeExcerpt
            ? `${t("agents.propose.citationCantCheck")}\n${passageText}`
            : t("agents.propose.citationCantCheckShort")
          : includeExcerpt
            ? `${t("agents.propose.citationNotFound")}\n${passageText}`
            : t("agents.propose.citationNotFoundShort");
      const detailReport: AgentCheckedCitation = {
        cite: clip(raw, 120),
        check,
        document: citation.documentName,
        location: where,
        quote: citation.quote,
        changed: false,
        text: detail,
      };
      extraReportSources.set(detailReport, { documentId: passage.documentId });
      failedReports.push(detailReport);
      return null;
    };

    const documentNameInScope = (documentId: string): string | null =>
      inScope.has(documentId) ? (deps.documentsNamed([documentId])[0]?.name ?? null) : null;

    const unknownHandle = (singleKey: string, raw: string): null => {
      byKey.set(singleKey, null);
      failedReports.push(
        uncheckedCitation(clip(raw, 120), {
          text: t(
            conversationFiles
              ? "agents.propose.citationUnknownFilesPath"
              : "agents.propose.citationUnknownHandle",
          ),
        }),
      );
      return null;
    };

    const changedHandle = (singleKey: string, raw: string, documentId: string): null => {
      byKey.set(singleKey, null);
      read.push(documentId);
      const docName = documentNameInScope(documentId);
      const report: AgentCheckedCitation = {
        cite: clip(raw, 120),
        check: "not-found",
        document: docName,
        location: null,
        quote: null,
        changed: true,
        text: docName
          ? t("agents.propose.citationHandleChangedNamed", { document: docName })
          : t("agents.propose.citationHandleChanged"),
      };
      extraReportSources.set(report, { documentId });
      failedReports.push(report);
      return null;
    };

    const resolveSentenceRef = (ref: SentenceRef, raw: string): string | null => {
      const singleKey = sentenceRefKey(ref);
      if (byKey.has(singleKey)) return byKey.get(singleKey) ?? null;
      const looked = resolvePassageCite(pairing, inScope, ref);
      if (looked.status === "unknown") {
        byKey.set(singleKey, null);
        if (deferAdvice) {
          const report = uncheckedCitation(clip(raw, 120), {
            text: t(
              conversationFiles
                ? "agents.propose.citationUnknownFilesPath"
                : "agents.propose.citationUnknownHandle",
            ),
          });
          extraReportSources.set(report, { pendingAdvice: { kind: "handle", ref } });
          failedReports.push(report);
          return null;
        }
        const advice = unknownHandleAdvice(pairing, inScope, ref);
        const report = uncheckedCitation(clip(raw, 120), { text: advice.text });
        if (advice.documentId !== undefined) disclosed.push(advice.documentId);
        failedReports.push(report);
        return null;
      }
      if (looked.status === "changed") {
        if (
          looked.place &&
          inScope.has(looked.place.documentId) &&
          !isNotCitedPlace(looked.passageId, looked.place)
        ) {
          return changedHandle(singleKey, raw, looked.place.documentId);
        }
        return unknownHandle(singleKey, raw);
      }
      const found = handledPassage(pairing, inScope, looked);
      const passage = found === "changed" ? null : found;
      if (passage && deps.notCited(passage.passageId)) return unknownHandle(singleKey, raw);
      if (!passage) {
        if (
          found === "changed" &&
          looked.place &&
          inScope.has(looked.place.documentId) &&
          !isNotCitedPlace(looked.passageId, looked.place)
        ) {
          return changedHandle(singleKey, raw, looked.place.documentId);
        }
        return unknownHandle(singleKey, raw);
      }
      const citation = deps.citing.citeQuote(passage.passageId, looked.quote, looked.span);
      if (!citation) return unknownHandle(singleKey, raw);
      const replacement = recordPassageCitation(raw, passage, citation);
      byKey.set(singleKey, replacement);
      return replacement;
    };

    for (const tag of foundTags) {
      if (tag.kind === "file") continue;
      const key = inlineTagKey(tag);
      if (byKey.has(key)) continue;
      if (conversationFiles) {
        byKey.set(key, null);
        failedReports.push(
          uncheckedCitation(clip(tag.raw, 120), {
            text: t("agents.propose.citationUnknownFilesPath"),
          }),
        );
        continue;
      }
      if (tag.kind === "malformed") {
        byKey.set(key, null);
        if (deferAdvice) {
          const report = uncheckedCitation(clip(tag.raw, 120), {
            text: t(
              conversationFiles
                ? "agents.propose.citationUnknownFilesPath"
                : "agents.propose.citationMalformed",
            ),
          });
          extraReportSources.set(report, { pendingAdvice: { kind: "malformed", raw: tag.raw } });
          failedReports.push(report);
          continue;
        }
        const advice = malformedTagAdvice(pairing, inScope, liveDocs(), tag.raw, recheckKept);
        const report = uncheckedCitation(clip(tag.raw, 120), { text: advice.text });
        if (advice.documentId !== undefined) disclosed.push(advice.documentId);
        failedReports.push(report);
        continue;
      }
      if (tag.kind === "sentence") {
        resolveSentenceRef(tag, tag.raw);
        continue;
      }
      if (tag.kind === "sentence-list") {
        const minted: string[] = [];
        const seenTokens = new Set<string>();
        for (const ref of tag.refs) {
          const token = resolveSentenceRef(ref, sentenceRefTag(ref));
          if (token && !seenTokens.has(token)) {
            seenTokens.add(token);
            minted.push(token);
          }
        }
        byKey.set(key, minted.length > 0 ? minted.join("") : null);
        continue;
      }
      if (tag.ref === "" || tag.quote === "" || tag.quote.length > MAX_QUOTE_CHARS) {
        byKey.set(key, null);
        failedReports.push({
          cite: clip(tag.raw, 120),
          check: "not-found",
          document: null,
          location: null,
          quote: tag.quote || null,
          changed: false,
          text: t("agents.propose.citationNotFoundShort"),
        });
        continue;
      }
      const passage = findPassageInScope(pairing, inScope, tag.ref);
      if (passage && deps.notCited(passage.passageId)) {
        throw new AgentRefusedError("invalid", WORKINGS_NOT_CITED);
      }
      const citation = passage ? deps.citing.citeQuote(passage.passageId, tag.quote) : null;
      if (!passage || !citation) {
        byKey.set(key, null);
        const extra = extraNotShared();
        failedReports.push({
          cite: clip(tag.raw, 120),
          check: "not-found",
          document: null,
          location: null,
          quote: tag.quote,
          changed: false,
          text: [
            t("agents.propose.citationUnknownPassage", { passageId: clip(tag.ref, 200) }),
            ...(extra ? [extra] : []),
          ].join(" "),
        });
        continue;
      }
      byKey.set(key, recordPassageCitation(tag.raw, passage, citation));
    }
    return {
      // A slip in a code span read as a given handle is written as that Citation (#4131, #4380).
      texts: rewriteInlineQuoteTags(texts, (tag) => byKey.get(inlineTagKey(tag)) ?? null, {
        ...scanOptions,
        isGivenCodeSpanHandle: (ref) =>
          scanOptions.isGivenCodeSpanHandle?.(ref) === true ||
          typeof byKey.get(sentenceRefKey(ref)) === "string",
      }),
      extraReports: failedReports,
      extraReportSources,
      read,
      disclosed,
    };
  };

  const workOut = createWorkOut({
    ...(deps.analysisRuntime && { analysisRuntime: deps.analysisRuntime }),
    passage: deps.passage,
    passagesBetween: deps.passagesBetween,
    citationSource: deps.citationSource,
    pageTexts: deps.pageTexts,
    ...(deps.passagesCovering && { passagesCovering: deps.passagesCovering }),
    ...(deps.wholeFile && { wholeFile: deps.wholeFile }),
    ...(deps.unreadParts && { unreadParts: deps.unreadParts }),
    citations: deps.citations,
    workings: deps.workings,
    areMonths: (documentIds) => areMonthsOfOne(deps, documentIds),
    newId: deps.newId,
    now: deps.now,
  });

  const stage4: AccessStage4 = { ...stage3, workOut };
  const handedToolMod = createAccessHandedTool(stage4, callFormatMod, scopeMod, notePagingMod);
  const wordToolMod = createAccessWordTool(
    stage4,
    citationTellMod,
    callFormatMod,
    scopeMod,
    citationCoreMod,
    citationAdviceMod,
    citationTokensMod,
    citationInlineMod,
    notePagingMod,
    handedToolMod,
    resolveInlineCitations,
  );
  const deckCanvasToolsMod = createAccessDeckCanvasTools(
    stage4,
    scopeMod,
    citationCoreMod,
    citationInlineMod,
    notePagingMod,
  );
  const { deckEditTools, canvasTools } = deckCanvasToolsMod;
  const showMod = createAccessShow(
    stage4,
    callFormatMod,
    scopeMod,
    citationCoreMod,
    notePagingMod,
    checkTargetsMod,
    deckCanvasToolsMod,
  );
  const { lookingNow, reachedRecord } = showMod;
  const checkedNoteMod = createCheckedNote(stage4, citationCoreMod, showMod);
  const { checkEnd, checkedNote, fitChecked } = checkedNoteMod;
  const checkRunStateMod = createCheckRunState(stage4);
  const { reportRunScopeFor, checkRunOf, withReportRefusal } = checkRunStateMod;
  const checkEntryMod = createCheckEntry(
    stage4,
    callFormatMod,
    notePagingMod,
    checkTargetsMod,
    showMod,
    checkedNoteMod,
  );
  const readToolsMod = createReadTools(stage4, scopeMod, readStateMod);
  const { tailOf, changedBefore, phrasesOf } = readToolsMod;
  const searchMod = createAccessSearch(stage4, callFormatMod, scopeMod, readStateMod);
  const citeMod = createAccessCite(stage4, callFormatMod, scopeMod, citationCoreMod);
  const citationsNow = createCitationsNow(
    stage4,
    callFormatMod,
    scopeMod,
    citationCoreMod,
    citationTokensMod,
  );
  const draftTargetMod = createDraftTarget(stage4, scopeMod, notePagingMod, noteToldMod);
  const noteReadWriteMod = createNoteReadWrite(
    stage4,
    callFormatMod,
    scopeMod,
    citationCoreMod,
    notePagingMod,
    noteToldMod,
    checkTargetsMod,
  );
  const noteCreateMod = createNoteCreate(
    stage4,
    citationTellMod,
    callFormatMod,
    scopeMod,
    citationCoreMod,
    citationTokensMod,
    citationInlineMod,
    notePagingMod,
    checkTargetsMod,
    resolveInlineCitations,
  );
  const analysisMod = createAccessAnalysis(stage4, callFormatMod, scopeMod, noteToldMod);

  const passageReadTools = {
    ...{ deps, t, bound, maxAround: MAX_AROUND, passageCites, clip, readScopeOf, partOf },
    ...{ passageInScope, passageReading, placeOf, partialFor, passagesFrom, stateSaid },
    ...{ readOn, readStart, currentPartBound },
    readCall: <T>(
      _input: AgentReadInput,
      run: (pairing: AdmittedPairing) => Done<T> | Promise<Done<T>>,
      failedSummary?: () => string,
    ) => call<T>("read_passages", "", [READ_DOCUMENTS], run, failedSummary),
  };

  const readOne = createReadOnePassage(passageReadTools);

  const readMany = createReadManyPassages(passageReadTools, readOne);

  return {
    resultBound: bound,

    shown: (text) => given().show(text),

    get partBound() {
      return currentPartBound();
    },

    ...(grant?.kind === "conversation" && { allowedTools: grant.tools }),

    ...(conversationFiles && conversationFilesAccessFields(grant)),

    ...(conversationFiles && grant?.beforeToolCall && { beforeMcpToolCall: grant.beforeToolCall }),

    ...(grant?.requestTrace && { requestTrace: grant.requestTrace }),

    searchPhrases: readToolsMod.searchPhrases,

    readParts: readToolsMod.readParts,

    search: searchMod.search,

    readPassages: readOne.readPassages,

    readPassageList: readMany,

    cite: citeMod.cite,

    citationsNow,

    examplesNotShared: readToolsMod.examplesNotShared,

    draftTarget: draftTargetMod.draftTarget,

    checkCitations(input) {
      return call("check_citations", "", [READ_DOCUMENTS], async (pairing) => {
        const from = whole(input?.from, "from", 0, Number.MAX_SAFE_INTEGER, 0);
        if (input?.written !== undefined) {
          const written = text(input.written, "written", 200);
          const checkLiveNote = (mind: Mind) => {
            const inScope = new Set(scopeOf(pairing, undefined));
            const own = deps.citations.documentsOf(pairing.id);
            const live = deps.liveDocuments();
            const attrsList: Record<string, unknown>[] = [];
            const walk = (container: Y.XmlFragment | Y.XmlElement) => {
              for (const child of container.toArray()) {
                if (!(child instanceof Y.XmlElement)) continue;
                if (child.nodeName === CITATION_NODE) attrsList.push(child.getAttributes());
                else if (!isLeftOut(child)) walk(child);
              }
            };
            deps.mindBlocks(mind.id, (blocks) => {
              walk(blocks);
            });
            const needing: AgentCheckedCitation[] = [];
            const checkedDocs: string[] = [];
            for (const attrs of attrsList) {
              const kept = citationOf(attrs);
              const docId = liveDocumentOf(kept, live)?.id ?? kept.documentId;
              const allowed =
                inScope.has(docId) || (!grant && deps.citedOutside(docId) && own.has(docId));
              if (!allowed) {
                needing.push(uncheckedCitation("[kept]"));
                continue;
              }
              checkedDocs.push(docId);
              const now = deps.recheck({
                documentId: docId,
                quote: kept.quote,
                pageFrom: kept.pageFrom,
                pageTo: kept.pageTo,
                location: kept.location,
              });
              const check =
                now.check === "found" || now.check === "cant-check" ? now.check : "not-found";
              const changed = now.contentHash !== null && now.contentHash !== kept.contentHash;
              if (check === "found" && !changed) continue;
              const cite =
                kept.passageId !== "" && kept.quote !== ""
                  ? citeTag(mint(pairing, { ...kept, documentId: docId }).token)
                  : "[cite:not-found]";
              needing.push(
                brief({
                  cite,
                  check,
                  document: withShownName({ ...kept, documentId: docId }, live).documentName,
                  location: label(
                    now.location ?? kept.location,
                    now.pageFrom,
                    now.pageTo,
                    docId,
                    kept.quote,
                  ),
                  quote: kept.quote,
                  changed,
                }),
              );
            }
            if (from >= needing.length) {
              return {
                result: {
                  citations: [],
                  uncited: [],
                  forChat: FOR_CHAT,
                  left: t("agents.written.nothingLeftNote", { mindId: mind.id }),
                },
                count: 0,
                documentIds: [],
                disclosedDocumentIds: checkedDocs,
              };
            }
            return {
              result: listWhileFits(
                needing,
                from,
                writtenLeft({ kind: "note", id: mind.id }),
                (listed, left) => ({
                  citations: listed,
                  uncited: [],
                  forChat: FOR_CHAT,
                  ...(left !== undefined && { left }),
                }),
              ),
              count: Math.max(0, needing.length - from),
              documentIds: [],
              disclosedDocumentIds: checkedDocs,
            };
          };
          const noteMind = deps.minds().find((each) => each.id === written);
          if (noteMind) {
            if (!reaches(pairing, noteMind)) {
              throw new NotReachedError(t("agents.problem.not-found"));
            }
            return checkLiveNote(noteMind);
          }
          const canvas = deps.canvases.get(written);
          if (canvas) {
            if (!canvasReached(canvas, pairing, reachedFolders(deps, pairing))) {
              throw new NotReachedError(t("agents.problem.not-found"));
            }
            const version = await deps.canvases.version(canvas.id);
            const nowPairing = deps.admit(pairingId);
            if (
              !canvasReached(
                deps.canvases.get(canvas.id) ?? canvas,
                nowPairing,
                reachedFolders(deps, nowPairing),
              )
            ) {
              throw new AgentRefusedError("outside-scope", t("agents.problem.reachChanged"));
            }
            const inScope = new Set(scopeOf(nowPairing, undefined));
            const live = deps.liveDocuments();
            const { citedTokens } = await import("../canvases/markers");
            const needing: AgentCheckedCitation[] = [];
            const checkedDocs: string[] = [];
            for (const token of citedTokens(version.html)) {
              const kept = deps.citations.find(nowPairing.id, token);
              if (!kept || !usable(inScope, kept.documentId)) {
                needing.push(uncheckedCitation(citeTag(token)));
                continue;
              }
              checkedDocs.push(kept.documentId);
              const now = deps.recheck({
                documentId: kept.documentId,
                quote: kept.quote,
                pageFrom: kept.pageFrom,
                pageTo: kept.pageTo,
                location: kept.location,
              });
              const check =
                now.check === "found" || now.check === "cant-check" ? now.check : "not-found";
              const changed = now.contentHash !== null && now.contentHash !== kept.contentHash;
              if (check === "found" && !changed) continue;
              needing.push(
                brief({
                  cite: citeTag(token),
                  check,
                  document: withShownName(kept, live).documentName,
                  location: label(
                    now.location ?? kept.location,
                    now.pageFrom,
                    now.pageTo,
                    kept.documentId,
                    kept.quote,
                  ),
                  quote: kept.quote,
                  changed,
                }),
              );
            }
            if (from >= needing.length) {
              return {
                result: {
                  citations: [],
                  uncited: [],
                  forChat: FOR_CHAT,
                  left: t("agents.written.nothingLeftCanvas", { canvasId: canvas.id }),
                },
                count: 0,
                documentIds: [],
                disclosedDocumentIds: checkedDocs,
              };
            }
            return {
              result: listWhileFits(
                needing,
                from,
                writtenLeft({ kind: "canvas", id: canvas.id }),
                (listed, left) => ({
                  citations: listed,
                  uncited: [],
                  forChat: FOR_CHAT,
                  ...(left !== undefined && { left }),
                }),
              ),
              count: Math.max(0, needing.length - from),
              documentIds: [],
              disclosedDocumentIds: checkedDocs,
            };
          }
          const handedMindId = deps.handedNote(written);
          if (handedMindId !== null) {
            const handedMind = mindInScope(pairing, handedMindId);
            return checkLiveNote(handedMind);
          }
          throw new NotReachedError(t("agents.problem.not-found"));
        }
        const draft = text(input?.text, "text", MAX_DRAFT_CHARS);
        const inScope = new Set(scopeOf(pairing, undefined));
        const live = deps.liveDocuments();
        const seen = new Set<string>();
        const citations: AgentCheckedCitation[] = [];
        const checkedDocs: string[] = [];
        for (const match of draft.matchAll(CITATION_TOKEN)) {
          const token = match[1] as string;
          if (seen.has(token)) continue;
          seen.add(token);
          const kept = deps.citations.find(pairing.id, token);
          if (!kept || !usable(inScope, kept.documentId)) {
            const advice = kept
              ? {
                  text: t(
                    conversationFiles
                      ? "agents.propose.citationUnknownFilesPath"
                      : "agents.propose.citationUnknownToken",
                  ),
                }
              : unknownTokenAdvice(pairing, inScope, live, token, recheckKept);
            if (advice.documentId !== undefined) checkedDocs.push(advice.documentId);
            citations.push(uncheckedCitation(citeTag(token), { text: advice.text }));
            continue;
          }
          checkedDocs.push(kept.documentId);
          const now = deps.recheck({
            documentId: kept.documentId,
            quote: kept.quote,
            pageFrom: kept.pageFrom,
            pageTo: kept.pageTo,
            location: kept.location,
          });
          const check =
            now.check === "found" || now.check === "cant-check" ? now.check : "not-found";
          citations.push({
            cite: citeTag(token),
            check,
            document: withShownName(kept, live).documentName,
            location: label(
              now.location ?? kept.location,
              now.pageFrom,
              now.pageTo,
              kept.documentId,
              kept.quote,
            ),
            quote: kept.quote,
            changed: now.contentHash !== null && now.contentHash !== kept.contentHash,
          });
        }
        const confirmedHandles = new Set<string>();
        const checkOneHandle = (ref: SentenceRef, raw: string): boolean => {
          if (seen.has(raw)) return confirmedHandles.has(raw);
          seen.add(raw);
          const resolved = resolveLiveSentenceHandle(pairing, inScope, ref);
          if (resolved.status === "unknown") {
            const advice = unknownHandleAdvice(pairing, inScope, ref);
            if (advice.documentId !== undefined) checkedDocs.push(advice.documentId);
            citations.push(uncheckedCitation(raw, { text: advice.text }));
            return false;
          }
          if (resolved.status === "changed") {
            if (resolved.documentId) checkedDocs.push(resolved.documentId);
            citations.push({
              cite: raw,
              check: "not-found",
              document: resolved.document,
              location: null,
              quote: null,
              changed: true,
              text: resolved.document
                ? t("agents.check.handleChanged", { document: resolved.document })
                : t("agents.propose.citationHandleChanged"),
            });
            return false;
          }
          if (!resolved.citation || !resolved.passage) {
            citations.push(uncheckedCitation(raw));
            return false;
          }
          checkedDocs.push(resolved.passage.documentId);
          if (resolved.status === "found") confirmedHandles.add(raw);
          citations.push({
            cite: raw,
            check: resolved.status,
            document: resolved.citation.documentName,
            location: label(
              resolved.citation.location,
              resolved.citation.pageFrom,
              resolved.citation.pageTo,
              resolved.passage.documentId,
              resolved.citation.quote,
            ),
            quote: resolved.citation.quote,
            changed: resolved.changed,
          });
          return resolved.status === "found";
        };
        const inlineTags = findInlineQuoteTags([draft]);
        for (const tag of inlineTags) {
          if (tag.kind === "sentence") {
            checkOneHandle(tag, tag.raw);
          } else if (tag.kind === "sentence-list") {
            for (const ref of tag.refs) {
              checkOneHandle(ref, sentenceRefTag(ref));
            }
          } else if (tag.kind === "malformed" && tag.raw.startsWith("[:") && !seen.has(tag.raw)) {
            seen.add(tag.raw);
            citations.push(
              uncheckedCitation(clip(tag.raw, 120), {
                text: t("agents.propose.citationMalformed"),
              }),
            );
          }
        }
        const draftForUncited =
          rewriteInlineQuoteTags([draft], (tag) => {
            if (tag.kind === "sentence") {
              return confirmedHandles.has(tag.raw) ? "[cite:00000000]" : "[cite:00000001]";
            }
            if (tag.kind === "sentence-list") {
              const anyFound = tag.refs.some((ref) => confirmedHandles.has(sentenceRefTag(ref)));
              return anyFound ? "[cite:00000000]" : "[cite:00000001]";
            }
            if (tag.kind === "malformed" && tag.raw.startsWith("[:")) {
              return "[cite:00000001]";
            }
            return tag.raw;
          })[0] ?? draft;
        const { listed: uncited, more: uncitedMore } = uncitedIn(
          [draftForUncited],
          (token) => token !== "00000001",
        );
        const uncitedLeft =
          uncitedMore > 0
            ? t(
                uncitedMore === 1
                  ? "agents.check.uncitedLeft.one"
                  : "agents.check.uncitedLeft.other",
                { count: uncitedMore },
              )
            : undefined;
        const checkLeft = (count: number, next: number) =>
          t(count === 1 ? "agents.check.left.one" : "agents.check.left.other", {
            count,
            from: next,
          });
        return {
          result: listWhileFits(citations.map(brief), from, checkLeft, (listed, citeLeft) => {
            const left = joinLeft(citeLeft, uncitedLeft);
            return {
              citations: listed,
              uncited,
              forChat: FOR_CHAT,
              ...(left !== undefined && { left }),
            };
          }),
          count: citations.length,
          documentIds: [],
          disclosedDocumentIds: checkedDocs,
        };
      });
    },

    showCitation: showMod.showCitation,

    listMinds(input) {
      return call("list_minds", "", [READ_DOCUMENTS], (pairing) => {
        const after = input?.after === undefined ? null : text(input.after, "after", 200);
        if (pairing.folderIds.length === 0) {
          throw new AgentRefusedError("no-folders", t("agents.problem.no-folders"));
        }
        const minds = deps.minds().filter(isListedMind);
        const reached = reachedFolders(deps, pairing);
        const held = deps.noteTranscripts();
        const reach = new Set(scopeOf(pairing, undefined));
        let room = MAX_LISTED_PART_CHARS;
        // A later page of the listing gives the parts an earlier page counted: what the agent reads.
        const countedBefore: typeof listedPlans = after === null ? new Map() : listedPlans;
        const readBefore = listedPlans;
        listedPlans = new Map();
        const unreadIdsByFolder = new Map<string, string[]>();
        const partsIn = (folderId: string) => {
          const documentIds = filedIn(folderId, reach);
          const unread = unreadOf(documentIds);
          if (unread.length > 0) {
            unreadIdsByFolder.set(
              folderId,
              unread.map((each) => each.id),
            );
          }
          const line = unreadLine(unread, documentIds.length);
          const said =
            line === null
              ? {}
              : {
                  unread: unread.some((each) => each.why === "reading")
                    ? joinSaid(line, t("agents.unread.relist"))
                    : line,
                };
          // One part is read whole without a plan; more are each read with theirs.
          const told = (plan: PartPlan) => ({
            parts: plan.plan.length,
            tokens: plan.tokens,
            ...(plan.plan.length > 1 && { plan: plan.handle }),
            ...said,
          });
          const counted = countedBefore.get(folderId);
          if (counted !== undefined) {
            listedPlans.set(folderId, counted);
            return told(counted);
          }
          const unreadIds = new Set(unread.map((each) => each.id));
          const readIds = documentIds.filter((id) => !unreadIds.has(id));
          if (readIds.length === 0) return said;
          const notCounted = { ...said, noParts: t("agents.list.notCounted") };
          if (room <= 0) return notCounted;
          // Counted for `cited`, as Notes and replies read them: a part is served as its plan is.
          const weighed = partsOf(
            pairing,
            readIds,
            line,
            { asked: { folderId }, cited: true, listed: true },
            room,
          );
          room -= weighed.chars;
          if (weighed.plan === null) {
            return weighed.reason === "tooMuch"
              ? { ...said, noParts: t("agents.list.noParts") }
              : notCounted;
          }
          const { plan } = weighed;
          if (plan.plan.length === 0) return said;
          const before = readBefore.get(folderId);
          const kept = before !== undefined && samePlan(before, plan) ? before : plan;
          listedPlans.set(folderId, kept);
          return told(kept);
        };
        const transcripts = new Set(held.map((each) => each.documentId));
        /** A Folder's own Documents by name, in an order that holds from one page to the next. */
        const byName = (documentIds: string[]) =>
          deps
            .documentsNamed(documentIds.filter((id) => !transcripts.has(id)))
            .map(({ id, name, kind, notRead }) => ({
              id,
              name,
              kind,
              ...(notRead !== undefined && { notRead }),
            }))
            .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
        const listed = (documentIds: string[]) => {
          const own = byName(documentIds);
          return {
            documents: own.length,
            documentList: own
              .slice(0, MAX_LISTED_DOCUMENTS)
              .map((each) => ({ ...each, name: clipLabel(each.name) })),
          };
        };
        const shownCount = (folder: { documentList: readonly unknown[] }, count: number) =>
          Math.min(folder.documentList.length, count);
        /**
         * The first `count` of a Folder's listed Documents, and the `after` that lists the rest,
         * once `toldBefore` were named on earlier pages.
         */
        const documentsShown = (
          folder: Pick<AgentMindList["folders"][number], "id" | "documents" | "documentList">,
          count: number,
          toldBefore = 0,
        ) => {
          const documentList = folder.documentList.slice(0, count);
          return {
            documentList,
            ...(folder.documents > documentList.length && {
              documentsAfter: `fd:${folder.id}|${toldBefore + documentList.length}`,
            }),
          };
        };
        // A next page names the Documents not named yet, so one added, moved or renamed meanwhile
        // is named once and none is skipped, as a phrase search's next page does (#3970, #3989).
        const remember = (
          listing: AgentMindList,
          before?: { folderId: string; told: string[] },
        ) => {
          for (const folder of listing.folders) {
            if (folder.documentsAfter === undefined) continue;
            const earlier = before?.folderId === folder.id ? before.told : [];
            listedDocuments.set(folder.id, [
              ...earlier,
              ...folder.documentList.map((each) => each.id),
            ]);
          }
          return listing;
        };
        const canvasesIn = (folderId: string) => {
          const canvases = canvasTools
            .listedIn(pairing, folderId)
            .map((canvas) => ({ ...canvas, title: clipLabel(canvas.title) }));
          return canvases.length > 0 ? { canvases } : {};
        };
        // No Note it wrote is older than the pairing, and a single byte scan filters the rest.
        const maybeYours = deps.mindsHolding?.(pairing.id);
        const yours = (mind: Mind) =>
          mind.createdAt >= pairing.createdAt &&
          (maybeYours === undefined ||
            maybeYours.has(mind.id) ||
            deps.handedPairing?.(mind.id) === pairing.id) &&
          wrote(pairing, mind.id);
        const row = (mind: Mind, own: boolean, inFolder: ReadonlySet<string>) => {
          const call = held.find(
            (each) => each.mindId === mind.id && inFolder.has(each.documentId),
          );
          const mark: AgentHeldCall | null = call
            ? {
                started: call.startedAt && formatFullDateTime(call.startedAt, "en"),
                transcript: call.documentId,
              }
            : null;
          return {
            id: mind.id,
            title: clipLabel(mind.title || mind.autoTitle || t("mind.untitled")),
            updatedAt: mind.updatedAt,
            ...(own && { yours: true as const }),
            ...(mark && (call?.kind === "memo" ? { voiceMemo: mark } : { meeting: mark })),
          };
        };
        // Each Folder it reaches holds only what is filed in it, so the counts add up; one inside
        // another it reaches says where it is, as `run_analysis` names its path (#3394).
        const all = deps.folders();
        const byId = new Map(all.map((folder) => [folder.id, folder]));
        const pathOf = (folder: (typeof all)[number]): string[] => {
          const names = [folder.name];
          const seen = new Set([folder.id]);
          for (let at = folder.parentId; at !== null && reached.has(at) && !seen.has(at); ) {
            const above = byId.get(at);
            if (!above) break;
            seen.add(at);
            names.unshift(above.name);
            at = above.parentId;
          }
          return names;
        };
        const folders: AgentMindList["folders"] = all
          .filter((folder) => reached.has(folder.id))
          .map((folder) => ({ folder, path: pathOf(folder) }))
          .sort((a, b) => comparePaths(a.path, b.path))
          .map(({ folder, path }) => {
            const documentIds = deps.documentsIn([folder.id]);
            const inFolder = new Set(documentIds);
            return {
              id: folder.id,
              name: clipLabel(folder.name),
              ...(path.length > 1 && {
                path: clipLabel(path.map((part) => clipLabel(part, 100)).join(" / "), 400),
              }),
              ...listed(documentIds),
              ...partsIn(folder.id),
              minds: newestFirst(minds.filter((mind) => mind.folderId === folder.id)).map((mind) =>
                row(mind, yours(mind), inFolder),
              ),
              ...canvasesIn(folder.id),
            };
          });
        if (reached.has(NOT_IN_A_FOLDER_ID)) {
          const documentIds = deps.documentsIn([NOT_IN_A_FOLDER_ID]);
          // Not a Folder, so it has no Folder's name to say in a sentence: an agent that was
          // given one wrote "in Not in a Folder" (#3487).
          folders.push({
            id: NOT_IN_A_FOLDER_ID,
            name: "",
            ...listed(documentIds),
            ...partsIn(NOT_IN_A_FOLDER_ID),
            minds: minds
              .filter(
                (mind) =>
                  mind.folderId === null &&
                  (sharesAll(pairing) ? reaches(pairing, mind, reached) : yours(mind)),
              )
              .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
              .map((mind) => row(mind, yours(mind), new Set(documentIds))),
            ...canvasesIn(NOT_IN_A_FOLDER_ID),
          });
        }
        // A plan an earlier listing counted, and this one didn't, is read on with while it is kept.
        const listedNow = new Set(listedPlans.values());
        for (const earlier of readBefore.values()) if (!listedNow.has(earlier)) keepPlan(earlier);
        const line = holdsMore(deps, pairing, reached) ? t("agents.notShared") : null;
        const examplesLine = hasUnlentExamples(deps, pairing, reached)
          ? t("agents.read.examplesNotShared")
          : null;
        // A Folder lists its first Documents only: say how its others are read, not by paging.
        const fullLeft = folders.some((folder) => folder.documentList.length < folder.documents)
          ? t("agents.mind.listDocsTrimmed")
          : undefined;
        const partsFields = (folder: AgentMindList["folders"][number]) => ({
          ...(folder.parts !== undefined && { parts: folder.parts }),
          ...(folder.tokens !== undefined && { tokens: folder.tokens }),
          ...(folder.plan !== undefined && { plan: folder.plan }),
          ...(folder.noParts !== undefined && { noParts: folder.noParts }),
          ...(folder.unread !== undefined && { unread: folder.unread }),
        });
        const readingLine = (shown: AgentMindList["folders"]) =>
          shown.some((folder) => folder.parts !== undefined)
            ? {
                reading: t("agents.list.reading", {
                  tokens: ONE_READ_TOKENS.toLocaleString("en-US"),
                }),
              }
            : {};
        const fullFolders: AgentMindList["folders"] = folders.map((folder) => ({
          ...folder,
          ...documentsShown(folder, folder.documentList.length),
        }));
        const full: AgentMindList = {
          folders: fullFolders,
          ...readingLine(fullFolders),
          ...(line !== null && { notShared: line }),
          ...(examplesLine !== null && { examplesNote: examplesLine }),
          ...(fullLeft !== undefined && { left: fullLeft }),
        };
        const createdById = new Map(minds.map((mind) => [mind.id, mind.createdAt]));
        const compareStableNote = (a: { id: string }, b: { id: string }) =>
          (createdById.get(b.id) ?? "").localeCompare(createdById.get(a.id) ?? "") ||
          a.id.localeCompare(b.id);
        const afterNote = (id: string, cAt: string, cId: string) => {
          const at = createdById.get(id) ?? "";
          return at < cAt || (at === cAt && id > cId);
        };
        const noteCursor = (id: string) => `n:${createdById.get(id) ?? ""}|${id}`;
        const folderKey = (id: string) => (id === NOT_IN_A_FOLDER_ID ? "\uffff" : id);
        const compareCanvas = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
        const stableFolders = [...folders]
          .sort((a, b) => folderKey(a.id).localeCompare(folderKey(b.id)))
          .map((folder) => ({
            ...folder,
            minds: [...folder.minds].sort(compareStableNote),
            ...(folder.canvases && { canvases: [...folder.canvases].sort(compareCanvas) }),
          }));
        const allNotes = folders.flatMap((folder) => folder.minds).sort(compareStableNote);
        const allCanvases = stableFolders.flatMap((folder) =>
          (folder.canvases ?? []).map((canvas) => ({ folderId: folder.id, canvas })),
        );
        const afterCanvas = (
          entry: { folderId: string; canvas: { id: string } },
          cFolderId: string,
          cCanvasId: string,
        ) => {
          if (cFolderId === "") return true;
          const cmp = folderKey(entry.folderId).localeCompare(folderKey(cFolderId));
          if (cmp > 0) return true;
          if (cmp < 0) return false;
          return cCanvasId === "" || entry.canvas.id > cCanvasId;
        };
        const disclosedInListing = (listing: AgentMindList): string[] => {
          const ids: string[] = [];
          for (const folder of listing.folders) {
            for (const doc of folder.documentList) ids.push(doc.id);
            if (folder.unread !== undefined) {
              for (const id of unreadIdsByFolder.get(folder.id) ?? []) ids.push(id);
            }
            for (const mind of folder.minds) {
              if (mind.meeting?.transcript) ids.push(mind.meeting.transcript);
              if (mind.voiceMemo?.transcript) ids.push(mind.voiceMemo.transcript);
            }
          }
          return ids;
        };
        if (after === null && resultFits(full)) {
          const shown = remember(full);
          return {
            result: shown,
            count: allNotes.length,
            documentIds: [],
            disclosedDocumentIds: disclosedInListing(shown),
          };
        }
        const cantFitNotes = (count: number) =>
          t(count === 1 ? "agents.mind.listCantFit.one" : "agents.mind.listCantFit.other", {
            count,
          });
        const cantFitCanvases = (count: number) =>
          t(
            count === 1
              ? "agents.mind.listCanvasesCantFit.one"
              : "agents.mind.listCanvasesCantFit.other",
            { count },
          );
        const noteLeft = (rest: number, cursor: string) =>
          rest > 0
            ? t(rest === 1 ? "agents.mind.listLeft.one" : "agents.mind.listLeft.other", {
                count: rest,
                after: cursor,
              })
            : undefined;
        const canvasLeft = (rest: number, cursor: string) =>
          rest > 0
            ? t(
                rest === 1
                  ? "agents.mind.listCanvasesLeft.one"
                  : "agents.mind.listCanvasesLeft.other",
                { count: rest, after: cursor },
              )
            : undefined;
        const folderLeft = (restFolders: number, restNotes: number, cursor: string) => {
          if (restFolders <= 0) return undefined;
          return restNotes > 0
            ? t(
                restFolders === 1
                  ? "agents.mind.listFoldersNotesLeft.one"
                  : "agents.mind.listFoldersNotesLeft.other",
                { count: restFolders, minds: restNotes, after: cursor },
              )
            : t(
                restFolders === 1
                  ? "agents.mind.listFoldersLeft.one"
                  : "agents.mind.listFoldersLeft.other",
                { count: restFolders, after: cursor },
              );
        };
        const pageFoldersFrom = (
          tail: typeof stableFolders,
          noteCursorInFirst?: { createdAt: string; id: string },
          canvasCursorInFirst?: { canvasId: string },
        ): AgentMindList => {
          const first = tail[0];
          if (!first) {
            return {
              folders: [],
              ...(line !== null && { notShared: line }),
              ...(examplesLine !== null && { examplesNote: examplesLine }),
            };
          }
          const restFolders = tail.slice(1);
          const restFolderNotes = restFolders.reduce((s, f) => s + f.minds.length, 0);
          const firstAllCanvases = first.canvases ?? [];
          // Continue remaining Canvases of the first Folder when a single Folder overflowed earlier.
          if (canvasCursorInFirst) {
            const firstCanvases = firstAllCanvases.filter(
              (each) =>
                canvasCursorInFirst.canvasId === "" || each.id > canvasCursorInFirst.canvasId,
            );
            if (firstCanvases.length > 0) {
              const buildFirstCanvases = (count: number): AgentMindList => {
                const kept = firstCanvases.slice(0, count);
                const restInFirst = firstCanvases.length - count;
                const last = kept.at(-1);
                const left =
                  restInFirst > 0 && last
                    ? canvasLeft(restInFirst, `fc:${first.id}|${last.id}`)
                    : folderLeft(restFolders.length, restFolderNotes, `f:${first.id}`);
                const shownFolders: AgentMindList["folders"] = [
                  {
                    id: first.id,
                    name: first.name,
                    ...(first.path !== undefined && { path: first.path }),
                    documents: first.documents,
                    ...partsFields(first),
                    documentList: [],
                    minds: [],
                    ...(kept.length > 0 && { canvases: kept }),
                  },
                ];
                return {
                  folders: shownFolders,
                  ...readingLine(shownFolders),
                  ...(line !== null && { notShared: line }),
                  ...(examplesLine !== null && { examplesNote: examplesLine }),
                  ...(left !== undefined && { left }),
                };
              };
              const fitted = fitWhile(firstCanvases.length, buildFirstCanvases);
              if (fitted.count === 0) {
                const left = joinLeft(
                  folderLeft(restFolders.length, restFolderNotes, `f:${first.id}`),
                  cantFitCanvases(firstCanvases.length),
                );
                return { ...fitted.result, ...(left !== undefined && { left }) };
              }
              return fitted.result;
            }
            return pageFoldersFrom(restFolders);
          }
          // Continue remaining Notes of the first Folder when a single Folder overflowed earlier.
          if (noteCursorInFirst) {
            const firstNotes = first.minds.filter((each) =>
              afterNote(each.id, noteCursorInFirst.createdAt, noteCursorInFirst.id),
            );
            if (firstNotes.length > 0) {
              const buildFirstMore = (count: number): AgentMindList => {
                const kept = firstNotes.slice(0, count);
                const restInFirst = firstNotes.length - count;
                const last = kept.at(-1);
                const left =
                  restInFirst > 0 && last
                    ? noteLeft(
                        restInFirst + restFolderNotes,
                        `fn:${first.id}|${createdById.get(last.id) ?? ""}|${last.id}`,
                      )
                    : firstAllCanvases.length > 0
                      ? canvasLeft(firstAllCanvases.length, `fc:${first.id}|`)
                      : folderLeft(restFolders.length, restFolderNotes, `f:${first.id}`);
                const shownFolders: AgentMindList["folders"] = [
                  {
                    id: first.id,
                    name: first.name,
                    ...(first.path !== undefined && { path: first.path }),
                    documents: first.documents,
                    ...partsFields(first),
                    documentList: [],
                    minds: kept,
                  },
                ];
                return {
                  folders: shownFolders,
                  ...readingLine(shownFolders),
                  ...(line !== null && { notShared: line }),
                  ...(examplesLine !== null && { examplesNote: examplesLine }),
                  ...(left !== undefined && { left }),
                };
              };
              const fitted = fitWhile(firstNotes.length, buildFirstMore);
              if (fitted.count === 0) {
                const left = joinLeft(
                  fitted.result.left,
                  cantFitNotes(firstNotes.length),
                  firstAllCanvases.length > 0
                    ? canvasLeft(firstAllCanvases.length, `fc:${first.id}|`)
                    : undefined,
                );
                return { ...fitted.result, ...(left !== undefined && { left }) };
              }
              return fitted.result;
            }
            if (firstAllCanvases.length > 0) {
              return pageFoldersFrom(tail, undefined, { canvasId: "" });
            }
            return pageFoldersFrom(restFolders);
          }
          const buildFolderChunk = (folderCount: number, documentsEach: number): AgentMindList => {
            const kept = tail.slice(0, folderCount);
            const rest = tail.slice(folderCount);
            const restNotes = rest.reduce((s, f) => s + f.minds.length, 0);
            const docsTrimmed = kept.some((f) => f.documents > shownCount(f, documentsEach));
            const lastFolder = kept.at(-1);
            const left = joinLeft(
              lastFolder ? folderLeft(rest.length, restNotes, `f:${lastFolder.id}`) : undefined,
              docsTrimmed ? t("agents.mind.listDocsTrimmed") : undefined,
            );
            const shownFolders: AgentMindList["folders"] = kept.map((folder) => ({
              id: folder.id,
              name: folder.name,
              ...(folder.path !== undefined && { path: folder.path }),
              documents: folder.documents,
              ...partsFields(folder),
              ...documentsShown(folder, documentsEach),
              minds: folder.minds,
              ...(folder.canvases && { canvases: folder.canvases }),
            }));
            return {
              folders: shownFolders,
              ...readingLine(shownFolders),
              ...(line !== null && { notShared: line }),
              ...(examplesLine !== null && { examplesNote: examplesLine }),
              ...(left !== undefined && { left }),
            };
          };
          const fittedFolders = fitWhile(tail.length, (fc) => buildFolderChunk(fc, 0));
          if (fittedFolders.count > 0) {
            const docsEach = fitWhile(MAX_LISTED_DOCUMENTS, (each) =>
              buildFolderChunk(fittedFolders.count, each),
            ).count;
            return buildFolderChunk(fittedFolders.count, docsEach);
          }
          // Even the first Folder with all of its Notes and Canvases exceeded the bound: page it.
          const buildOne = (
            noteCount: number,
            documentsEach: number,
            canvasCount: number,
          ): AgentMindList => {
            const kept = first.minds.slice(0, noteCount);
            const restInFirst = first.minds.length - noteCount;
            const last = kept.at(-1);
            const keptCanvases = firstAllCanvases.slice(0, canvasCount);
            const restCanvases = firstAllCanvases.length - canvasCount;
            const lastCanvas = keptCanvases.at(-1);
            const docsTrimmed = first.documents > shownCount(first, documentsEach);
            const left = joinLeft(
              restInFirst > 0 && last
                ? noteLeft(
                    restInFirst + restFolderNotes,
                    `fn:${first.id}|${createdById.get(last.id) ?? ""}|${last.id}`,
                  )
                : restCanvases > 0
                  ? canvasLeft(restCanvases, `fc:${first.id}|${lastCanvas?.id ?? ""}`)
                  : folderLeft(restFolders.length, restFolderNotes, `f:${first.id}`),
              docsTrimmed ? t("agents.mind.listDocsTrimmed") : undefined,
            );
            const shownFolders: AgentMindList["folders"] = [
              {
                id: first.id,
                name: first.name,
                ...(first.path !== undefined && { path: first.path }),
                documents: first.documents,
                ...partsFields(first),
                ...documentsShown(first, documentsEach),
                minds: kept,
                ...(keptCanvases.length > 0 && { canvases: keptCanvases }),
              },
            ];
            return {
              folders: shownFolders,
              ...readingLine(shownFolders),
              ...(line !== null && { notShared: line }),
              ...(examplesLine !== null && { examplesNote: examplesLine }),
              ...(left !== undefined && { left }),
            };
          };
          const reserved = Math.min(first.minds.length, 20);
          const docsEach = fitWhile(MAX_LISTED_DOCUMENTS, (each) =>
            buildOne(reserved, each, 0),
          ).count;
          const fitted = fitWhile(first.minds.length, (count) => buildOne(count, docsEach, 0));
          if (fitted.count === 0 && first.minds.length > 0) {
            const left = joinLeft(
              fitted.result.left,
              cantFitNotes(first.minds.length),
              firstAllCanvases.length > 0
                ? canvasLeft(firstAllCanvases.length, `fc:${first.id}|`)
                : undefined,
            );
            return { ...fitted.result, ...(left !== undefined && { left }) };
          }
          if (fitted.count === first.minds.length && firstAllCanvases.length > 0) {
            const fittedCanvases = fitWhile(firstAllCanvases.length, (cc) =>
              buildOne(fitted.count, docsEach, cc),
            );
            if (fittedCanvases.count === 0) {
              const left = joinLeft(
                folderLeft(restFolders.length, restFolderNotes, `f:${first.id}`),
                cantFitCanvases(firstAllCanvases.length),
              );
              return { ...fittedCanvases.result, ...(left !== undefined && { left }) };
            }
            return fittedCanvases.result;
          }
          return fitted.result;
        };

        let result: AgentMindList;
        if (after !== null) {
          if (after.startsWith("n:")) {
            const sep = after.indexOf("|", 2);
            if (sep < 0) throw new AgentRefusedError("invalid", t("agents.mind.afterUnknown"));
            const cAt = after.slice(2, sep);
            const cId = after.slice(sep + 1);
            if (cAt === "" || cId === "") {
              throw new AgentRefusedError("invalid", t("agents.mind.afterUnknown"));
            }
            const remaining = allNotes.filter((each) => afterNote(each.id, cAt, cId));
            const buildMore = (count: number): AgentMindList => {
              const shown = new Set(remaining.slice(0, count).map((each) => each.id));
              const rest = remaining.length - count;
              const last = remaining[count - 1];
              const left = last ? noteLeft(rest, noteCursor(last.id)) : undefined;
              return {
                folders: folders
                  .map((folder) => ({
                    id: folder.id,
                    name: folder.name,
                    ...(folder.path !== undefined && { path: folder.path }),
                    documents: folder.documents,
                    documentList: [],
                    minds: folder.minds
                      .filter((each) => shown.has(each.id))
                      .sort(compareStableNote),
                  }))
                  .filter((folder) => folder.minds.length > 0),
                ...(line !== null && { notShared: line }),
                ...(examplesLine !== null && { examplesNote: examplesLine }),
                ...(left !== undefined && { left }),
              };
            };
            const fitted = fitWhile(remaining.length, buildMore);
            result =
              fitted.count === 0 && remaining.length > 0
                ? { ...fitted.result, left: cantFitNotes(remaining.length) }
                : fitted.result;
          } else if (after.startsWith("c:")) {
            const body = after.slice(2);
            let cFolderId = "";
            let cCanvasId = "";
            if (body !== "") {
              const sep = body.indexOf("|");
              if (sep < 0) throw new AgentRefusedError("invalid", t("agents.mind.afterUnknown"));
              cFolderId = body.slice(0, sep);
              cCanvasId = body.slice(sep + 1);
              if (cFolderId === "" || cCanvasId === "") {
                throw new AgentRefusedError("invalid", t("agents.mind.afterUnknown"));
              }
            }
            const remaining = allCanvases.filter((each) => afterCanvas(each, cFolderId, cCanvasId));
            const buildMoreCanvases = (count: number): AgentMindList => {
              const shown = remaining.slice(0, count);
              const byFolder = new Map<string, (typeof shown)[number]["canvas"][]>();
              for (const entry of shown) {
                const bucket = byFolder.get(entry.folderId);
                if (bucket) bucket.push(entry.canvas);
                else byFolder.set(entry.folderId, [entry.canvas]);
              }
              const rest = remaining.length - count;
              const last = shown.at(-1);
              const left = last
                ? canvasLeft(rest, `c:${last.folderId}|${last.canvas.id}`)
                : undefined;
              return {
                folders: stableFolders
                  .filter((folder) => (byFolder.get(folder.id)?.length ?? 0) > 0)
                  .map((folder) => ({
                    id: folder.id,
                    name: folder.name,
                    ...(folder.path !== undefined && { path: folder.path }),
                    documents: folder.documents,
                    documentList: [],
                    minds: [],
                    canvases: byFolder.get(folder.id) ?? [],
                  })),
                ...(line !== null && { notShared: line }),
                ...(examplesLine !== null && { examplesNote: examplesLine }),
                ...(left !== undefined && { left }),
              };
            };
            const fitted = fitWhile(remaining.length, buildMoreCanvases);
            result =
              fitted.count === 0 && remaining.length > 0
                ? { ...fitted.result, left: cantFitCanvases(remaining.length) }
                : fitted.result;
          } else if (after.startsWith("fd:")) {
            const sep = after.lastIndexOf("|");
            const folderId = after.slice(3, Math.max(3, sep));
            const toldCount = Number(after.slice(sep + 1));
            const folder = folders.find((each) => each.id === folderId);
            const told = listedDocuments.get(folderId)?.slice(0, toldCount);
            if (
              folder === undefined ||
              sep < 3 ||
              !Number.isInteger(toldCount) ||
              told === undefined ||
              told.length < toldCount
            ) {
              throw new AgentRefusedError("invalid", t("agents.mind.afterUnknown"));
            }
            const toldIds = new Set(told);
            const remaining = byName(deps.documentsIn([folderId]))
              .filter((each) => !toldIds.has(each.id))
              .map((each) => ({ ...each, name: clipLabel(each.name) }));
            const buildDocuments = (count: number): AgentMindList => {
              const rest = remaining.length - count;
              const shown = documentsShown(
                { id: folder.id, documents: remaining.length, documentList: remaining },
                count,
                toldCount,
              );
              return {
                folders: [
                  {
                    id: folder.id,
                    name: folder.name,
                    ...(folder.path !== undefined && { path: folder.path }),
                    documents: folder.documents,
                    ...shown,
                    minds: [],
                  },
                ],
                ...(line !== null && { notShared: line }),
                ...(examplesLine !== null && { examplesNote: examplesLine }),
                left:
                  rest > 0
                    ? t(
                        rest === 1
                          ? "agents.mind.listDocsLeft.one"
                          : "agents.mind.listDocsLeft.other",
                        {
                          count: rest,
                        },
                      )
                    : t("agents.mind.listDocsEnd"),
              };
            };
            result = remember(fitWhile(remaining.length, buildDocuments).result, {
              folderId,
              told,
            });
          } else if (after.startsWith("f:")) {
            const afterFolderId = after.slice(2);
            if (afterFolderId === "") {
              throw new AgentRefusedError("invalid", t("agents.mind.afterUnknown"));
            }
            const afterKey = folderKey(afterFolderId);
            const tail = stableFolders.filter((f) => folderKey(f.id) > afterKey);
            result = pageFoldersFrom(tail);
          } else if (after.startsWith("fn:")) {
            const parts = after.slice(3).split("|");
            const [folderId, cAt, cId] = parts;
            if (parts.length !== 3 || !folderId || !cAt || !cId) {
              throw new AgentRefusedError("invalid", t("agents.mind.afterUnknown"));
            }
            const key = folderKey(folderId);
            const tail = stableFolders.filter((f) => folderKey(f.id) >= key);
            if (tail[0]?.id === folderId) {
              result = pageFoldersFrom(tail, { createdAt: cAt, id: cId });
            } else {
              result = pageFoldersFrom(tail.filter((f) => folderKey(f.id) > key));
            }
          } else if (after.startsWith("fc:")) {
            const sep = after.indexOf("|", 3);
            if (sep < 0) throw new AgentRefusedError("invalid", t("agents.mind.afterUnknown"));
            const folderId = after.slice(3, sep);
            const canvasId = after.slice(sep + 1);
            if (folderId === "") {
              throw new AgentRefusedError("invalid", t("agents.mind.afterUnknown"));
            }
            const key = folderKey(folderId);
            const tail = stableFolders.filter((f) => folderKey(f.id) >= key);
            if (tail[0]?.id === folderId) {
              result = pageFoldersFrom(tail, undefined, { canvasId });
            } else {
              result = pageFoldersFrom(tail.filter((f) => folderKey(f.id) > key));
            }
          } else {
            throw new AgentRefusedError("invalid", t("agents.mind.afterUnknown"));
          }
        } else {
          const buildAllFolders = (
            noteCount: number,
            documentsEach: number,
            canvasCount: number,
          ): AgentMindList => {
            const shown = new Set(allNotes.slice(0, noteCount).map((each) => each.id));
            const shownCanvases = allCanvases.slice(0, canvasCount);
            const canvasesByFolder = new Map<string, (typeof shownCanvases)[number]["canvas"][]>();
            for (const entry of shownCanvases) {
              const bucket = canvasesByFolder.get(entry.folderId);
              if (bucket) bucket.push(entry.canvas);
              else canvasesByFolder.set(entry.folderId, [entry.canvas]);
            }
            const docsTrimmed = folders.some((f) => f.documents > shownCount(f, documentsEach));
            const last = allNotes[noteCount - 1];
            const restCanvases = allCanvases.length - canvasCount;
            const lastCanvas = shownCanvases.at(-1);
            const left = joinLeft(
              last ? noteLeft(allNotes.length - noteCount, noteCursor(last.id)) : undefined,
              restCanvases > 0
                ? canvasLeft(
                    restCanvases,
                    lastCanvas ? `c:${lastCanvas.folderId}|${lastCanvas.canvas.id}` : "c:",
                  )
                : undefined,
              docsTrimmed ? t("agents.mind.listDocsTrimmed") : undefined,
            );
            const shownFolders: AgentMindList["folders"] = folders.map((folder) => {
              const keptCanvases = canvasesByFolder.get(folder.id);
              return {
                id: folder.id,
                name: folder.name,
                ...(folder.path !== undefined && { path: folder.path }),
                documents: folder.documents,
                ...partsFields(folder),
                ...documentsShown(folder, documentsEach),
                minds: folder.minds.filter((each) => shown.has(each.id)).sort(compareStableNote),
                ...(keptCanvases && keptCanvases.length > 0 && { canvases: keptCanvases }),
              };
            });
            return {
              folders: shownFolders,
              ...readingLine(shownFolders),
              ...(line !== null && { notShared: line }),
              ...(examplesLine !== null && { examplesNote: examplesLine }),
              ...(left !== undefined && { left }),
            };
          };
          const allFoldersFit = resultFits(buildAllFolders(Math.min(allNotes.length, 1), 0, 0));
          if (allFoldersFit) {
            const allCanvasesFit = resultFits(
              buildAllFolders(Math.min(allNotes.length, 1), 0, allCanvases.length),
            );
            const reservedNotes = Math.min(allNotes.length, 20);
            if (allCanvasesFit) {
              const documentsEach = fitWhile(MAX_LISTED_DOCUMENTS, (each) =>
                buildAllFolders(reservedNotes, each, allCanvases.length),
              ).count;
              const fitted = fitWhile(allNotes.length, (count) =>
                buildAllFolders(count, documentsEach, allCanvases.length),
              );
              result =
                fitted.count === 0 && allNotes.length > 0
                  ? pageFoldersFrom(stableFolders)
                  : fitted.result;
            } else {
              const documentsEach = fitWhile(MAX_LISTED_DOCUMENTS, (each) =>
                buildAllFolders(reservedNotes, each, 0),
              ).count;
              const notesFit = fitWhile(allNotes.length, (count) =>
                buildAllFolders(count, documentsEach, 0),
              );
              if (notesFit.count === 0 && allNotes.length > 0) {
                result = pageFoldersFrom(stableFolders);
              } else {
                result = fitWhile(allCanvases.length, (cc) =>
                  buildAllFolders(notesFit.count, documentsEach, cc),
                ).result;
              }
            }
          } else {
            // Too many Folders to show on one page: page Folders whole in stable key order.
            result = pageFoldersFrom(stableFolders);
          }
        }
        const finalListing = after?.startsWith("fd:") ? result : remember(result);
        const touchedDocuments = finalListing.folders.some((folder) => folder.documents > 0);
        return {
          result: finalListing,
          count: finalListing.folders.reduce((sum, folder) => sum + folder.minds.length, 0),
          documentIds: [],
          disclosedDocumentIds: disclosedInListing(finalListing),
          ...(touchedDocuments && { touchedDocuments }),
        };
      });
    },

    ...noteReadWriteMod,

    proposeChanges(input, callId) {
      const mindId = typeof input?.mindId === "string" ? input.mindId : "";
      const effects: Effect[] = [
        READ_DOCUMENTS,
        { action: "write", scope: { kind: "mind", mindId } },
      ];
      const known = deps.minds().find((mind) => mind.id === mindId);
      const named = known ? mindName(known) : "";
      let draftLanded = false;
      const runPropose = async (admitted: AdmittedPairing, hears: CallHears | null) => {
        const cancelControl = internalProposeInputs.get(input) ?? null;
        const cancelSignal = cancelControl?.signal;
        if (internalProposeInputs.has(input)) {
          if (cancelSignal?.aborted) throw stoppedCall(hears);
          notStopped(hears);
        }
        if (!admitted.propose) {
          throw new AgentRefusedError("read-only", t("agents.problem.read-only"));
        }
        const mind = mindInScope(admitted, text(input?.mindId, "mindId", 200));
        assertEditableMind(mind.id);
        const rawVersion = input?.version;
        if (rawVersion !== undefined && typeof rawVersion !== "string") {
          throw invalidNoteWrite(t, "reread", "agents.propose.version");
        }
        const version = typeof rawVersion === "string" ? rawVersion.trim() : "";
        if (version.length > 100) {
          throw invalidNoteWrite(t, "reread", "agents.propose.version");
        }
        const asked = parseChanges(input?.changes, t, () =>
          deps.mindBlocks(
            mind.id,
            (blocks) =>
              namedNote(
                blocks,
                namedWords(admitted, new Set(scopeOf(admitted, undefined)), [], undefined, mind.id),
                namingOf(wrote(admitted, mind.id)),
              ).paragraphs.at(-1)?.name ?? null,
          ),
        );
        if (version === "" && !isFirstWriteAddOnly(asked)) {
          throw invalidNoteWrite(t, "reread", "agents.propose.version");
        }
        // The request this call was made for: for reply-stream landings, the snapshotted front
        // from when the writing section opened so a newer request taken meanwhile cannot clear
        // selection or overwrite words while the landing waits (#3765, #4392).
        const activeFront =
          cancelControl?.front ?? (grant?.kind === "conversation" ? grant.front : null);
        assertUpdateCitationScope(
          activeFront ? { kind: "conversation", front: activeFront } : grant,
          mind.id,
          t,
        );
        const madeFor = activeFront && activeFront.mindId === mind.id ? { ...activeFront } : null;
        const userName = activeFront?.userName?.() ?? null;
        const reviseTarget = madeFor?.reviseProposal ?? null;
        const rawTexts = asked.flatMap((change) => (change.kind === "remove" ? [] : [change.text]));
        const visuals = await visualsFor(rawTexts);
        const inlineFiles = await resolveInlineFileCitations(rawTexts);
        const readmit = () => {
          if (cancelSignal?.aborted) throw stoppedCall(hears);
          notStopped(hears);
          const next =
            inlineFiles.read.length > 0
              ? stillReaching(
                  inlineFiles.read.filter((documentId) => !deps.citedOutside(documentId)),
                )
              : deps.admit(pairingId);
          if (!next.propose) {
            throw new AgentRefusedError("read-only", t("agents.problem.read-only"));
          }
          mindInScope(next, mind.id);
          return next;
        };
        // What the User grants may have changed while the pictures and cited files were read.
        let pairing = readmit();
        // A copy of a Note the agent wrote is the User's: its `own` check stays scoped to its own.
        let own = wrote(pairing, mind.id);
        // Outside-app changes apply at once to any Note (AI-written or User-written, #3839);
        // a Note's input writing into another User Note or revising a waiting change keeps waiting for review.
        const immediate = selectionWrite.isImmediateWrite(
          deps,
          mind.id,
          reviseTarget,
          own,
          grant !== undefined,
          madeFor?.selection,
          asked,
        );
        // Prepare the open editor only after picture and file-citation waits finish so window
        // tokens are never held across slow file indexing (#3753, #3839).
        const prepared =
          immediate && deps.openNoteEditor
            ? await deps.openNoteEditor.prepareWrite(mind.id, cancelSignal)
            : ({ open: false } as const);
        if (cancelSignal?.aborted) throw stoppedCall(hears);
        if (prepared.open && prepared.busy) {
          throw new AgentRefusedError("changed", t("agents.problem.changedByUser"));
        }
        if (immediate && deps.openNoteEditor) {
          pairing = readmit();
          own = wrote(pairing, mind.id);
        }
        const inScope = new Set(scopeOf(pairing, undefined));
        const inline = resolveInlineCitations(pairing, inScope, rawTexts, inlineFiles);
        let textAt = 0;
        const resolvedAsked: AskedChange[] = asked.map((change) => {
          if (change.kind === "remove") return change;
          const nextText = stage1.cleanWritten(inline.texts[textAt++] ?? "", mind.id).trim();
          if (nextText === "") {
            throw invalidNoteWrite(t, "empty-text", "agents.propose.text", { name: change.name });
          }
          return { ...change, text: nextText };
        });
        const tokens = tokensIn(
          pairing,
          inScope,
          resolvedAsked.flatMap((change) => (change.kind === "remove" ? [] : [change.text])),
        );
        // The Note the User asked from at its foot takes the change at once, as an edit asked of
        // the assistant does; with words selected, only a change inside them (ADR-0034).
        const front = immediate ? null : madeFor;
        let askedHere = false;
        let revisesSelection = false;
        let dropped: ReturnType<typeof selectionWrite.resolveWriteScope>["dropped"] = null;
        const fromFixAsk =
          (activeFront?.fixAsk === true && activeFront.mindId === mind.id) ||
          (!grant && deps.fixAskMindOf?.(pairing.id) === mind.id);
        const naming = namingOf(own, mind.id, reviseTarget, activeFront);
        const key = versionKey(pairing, mind.id);
        const request = deps.newId();
        const mine = (ref: { request: string }) => ref.request === request;
        const forUser = (ref: { request: string }) => !ownPending.has(ref.request);
        const mapWriteError = (error: unknown): never =>
          selectionWrite.mapWriteError(error, visuals, t);
        const reaches = reachesIn(inScope, deps.liveDocuments());
        const words = namedWords(pairing, inScope, [], undefined, mind.id);
        assertEditableMind(mind.id);
        const assertVersionAndPlace = (blocks: Y.XmlFragment) => {
          const note = namedNote(blocks, words, naming);
          const { changes, ...built } = resolveBuiltOnTold({
            blocks,
            note,
            version,
            resolvedAsked,
            versions: deps.versions,
            key,
            pairingId: pairing.id,
            mindId: mind.id,
            ...(grant?.kind === "conversation" &&
              grant.front.conversationId !== undefined && {
                conversationId: grant.front.conversationId,
              }),
            reaches,
            t,
            versionlessInsert: internalProposeInputs.has(input) && version === "",
          });
          if (note.paragraphs.length === 0 && waitingChanges(blocks, forUser) > 0) {
            throw new AgentRefusedError("waiting", t("agents.propose.firstWaiting"));
          }
          const placed = placeChanges(changes, note, t);
          return {
            ...built,
            note,
            placed,
            rewrittenBefore: prepareMeetingWrite(madeFor?.meetingNotes, blocks, note, placed, t),
          };
        };
        /** The Note as the call leaves it, as it tells the agent so. */
        const leftAs = (blocks: Y.XmlFragment) => ({
          now: namedNote(blocks, words, naming),
          settled: settledOf(blocks, pairing.id, reaches),
          rawVersion: settledOf(blocks, "", () => false).version,
          neutralSettled: settledOf(blocks, pairing.id, () => false).version,
          waitingInNote: waitingChanges(blocks, forUser),
        });
        const proposeBase = {
          request,
          cited: (token: string) => tokens.get(token)?.cited ?? null,
          notFound: t("agents.answer.notFound"),
          visuals,
          newId: deps.newId,
          wallWriting: words.wallWriting,
          ...(naming.chosen && { chosen: naming.chosen }),
          updateCitation: withNamedWords(madeFor?.purpose, input?.changes),
          cannotCite: conversationFiles,
          ...(userName !== null && {
            userName,
            ...(!activeFront?.meetingNotes && { userNameOptions: { exactOnly: true as const } }),
          }),
        };
        // Check >50% User-text rewrite (#3839) or named words past the sentence (#4637) before committing.
        let held = false;
        let pastSentence = false;
        const mayHold = immediate && resolvedAsked.some((each) => each.kind !== "add");
        if (mayHold || hasNamedUpdate(proposeBase.updateCitation)) {
          try {
            ({ held, pastSentence } = deps.mindBlocks(mind.id, (blocks) =>
              checkProposeHold({
                mindId: mind.id,
                blocks,
                mayHold,
                proposeBase,
                prepare: (liveBlocks) => {
                  const { note, placed } = assertVersionAndPlace(liveBlocks);
                  const ownProposals =
                    !immediate &&
                    reviseTarget === null &&
                    askedChangeApplies(front, placed, note, liveBlocks, hears?.own ?? ownPending)
                      ? (hears?.own ?? ownPending)
                      : undefined;
                  return { note, placed, ...(ownProposals !== undefined && { own: ownProposals }) };
                },
                agent: pairing.name,
                pairingId: pairing.id,
                createdAt: deps.now(),
                ...(own && madeFor !== null && { instruction: madeFor.words }),
              }),
            ));
          } catch (error) {
            mapWriteError(error);
          }
        }
        const write = (
          blocks: Y.XmlFragment,
          mode: "core-accept" | "editor-stage" | "held" | "standard",
        ) => {
          const {
            note,
            placed,
            rewrittenBefore,
            read,
            prevKnown,
            prevMovedFrom,
            placedAtEndFromRead,
            placedAfterAccepted,
            elsewhere,
          } = assertVersionAndPlace(blocks);
          const requestOwn = hears?.own ?? ownPending;
          const scope = selectionWrite.resolveWriteScope(
            blocks,
            mode,
            reviseTarget,
            front,
            madeFor?.selection,
            note,
            placed,
            requestOwn,
            words,
            naming,
            t,
          );
          askedHere = scope.askedHere;
          revisesSelection = scope.revisesSelection;
          dropped = scope.dropped;
          // What the request itself applied: the run's other requests' changes, though they read as
          // in, are theirs to count and to take back (#3765).
          if (!draftLanded) {
            draftLanded = true;
            hears?.landingDraft?.(mind.id, request, callId);
          }
          const before = countedBy(blocks, requestOwn);
          const isStage = mode === "editor-stage";
          const staging = isStage ? recordStaging(blocks.doc) : null;
          const proposed = proposeNamed(blocks, scope.writeNote, scope.writePlaced, {
            ...proposeBase,
            made: {
              ...revise.outsideAgentMade(
                pairing,
                deps.now(),
                !reviseTarget &&
                  !scope.revisesSelection &&
                  ((askedHere && front) || (own && madeFor !== null))
                  ? (front ?? madeFor)?.words
                  : undefined,
                mode,
                fromFixAsk,
                grant?.reportedModel?.() ?? null,
              ),
              ...(pastSentence && { pastSentence: true as const }),
            },
            ...(mode === "core-accept" && { checkpoint: () => deps.checkpoint(mind.id) }),
            ...(isStage && { allowEmptyTab: true }),
            ...(scope.writeOwn !== undefined && { own: scope.writeOwn }),
          });
          const kinds = changeKinds(blocks, mine);
          const touchedBlockIds = touchedRewriteIds(blocks, placed, note.paragraphs, mine);
          const isAccept = mode === "core-accept";
          const removedIds = new Set(
            placed.flatMap((change) =>
              change.kind === "remove" ? (note.paragraphs[change.at]?.blockId ?? []) : [],
            ),
          );
          const stagedRanges = staging?.();
          const summary = isAccept || isStage ? summarizeProposalChanges(blocks, mine) : null;
          const resolved = isAccept
            ? revise.acceptCoreProposals(blocks, mine, request, pairing.name, deps.now(), summary)
            : [];
          const aiUse =
            isAccept && blocks.doc && resolved.length > 0
              ? aiUseOfAccepted(blocks.doc, mind.id, resolved, deps.now())
              : [];
          if (askedHere) {
            ownPending.add(request);
            requestOwn.add(request);
          }
          const stateVector =
            isStage && blocks.doc ? Y.encodeStateVector(blocks.doc) : new Uint8Array();
          // The line adds up what each change reports: this one reports what it moved the count of
          // the run's changes still waiting here by, read before and after it in this one write,
          // so one that rewrites or takes out its own is never counted twice, and one the window
          // applied meanwhile is never counted against it.
          const after = countedBy(blocks, requestOwn);
          const moved = askedHere ? countsMoved(before, after) : null;
          // Applied in the Note once the request ends, as the window that asked decides it then:
          // unless they rewrite most of the User's own text, or no window is left to (#3917).
          const holds =
            askedHere && blocks.doc
              ? hears?.applies?.() === false
                ? ("window" as const)
                : turnWaits(blocks.doc, requestOwn, mind.id)
                  ? ("most" as const)
                  : null
              : null;
          // The request's earlier changes here, told they applied, now wait with this one.
          const earlierPending =
            holds === null
              ? []
              : pendingProposals(blocks).filter(
                  (each) => each.request !== request && requestOwn.has(each.request),
                );
          const earlier = earlierPending.length;
          const heldRequests = countsByRequest(earlierPending);
          const left = leftAs(blocks);
          const emptyNote = note.paragraphs.every((paragraph) => paragraph.name === "¶0");
          const removalNeighbors = revise.removalNeighborsOf(
            placed,
            note.paragraphs,
            left.now.paragraphs,
          );
          return {
            ...proposed,
            kinds,
            removedIds,
            summary,
            aiUse,
            stateVector,
            stagedRanges,
            readBefore: read,
            prevKnown,
            prevMovedFrom,
            placedAtEndFromRead,
            placedAfterAccepted,
            elsewhere,
            emptyNote,
            removalNeighbors,
            beforeLastParagraph: note.paragraphs.at(-1)?.name ?? null,
            beforeIds: new Set(note.paragraphs.map((paragraph) => paragraph.blockId)),
            ...(rewrittenBefore && { rewrittenBefore }),
            rewrittenIds: touchedBlockIds,
            moved,
            holds,
            earlier,
            heldRequests,
            adds: changeEndOf(placed, note),
            ...left,
            takenOut: takenOutBeyond(
              read,
              note,
              new Set(
                placed.flatMap((change) =>
                  change.kind === "add" ? [] : (note.paragraphs[change.at]?.blockId ?? []),
                ),
              ),
              left.now,
            ),
          };
        };
        let written: ReturnType<typeof write>;
        let step: string | null = null;
        let appliedInEditor = false;
        let appliedNow = false;
        try {
          if (immediate && held) {
            written = deps.editMind(mind.id, (blocks) => write(blocks, "held"));
          } else if (immediate && prepared.open && !prepared.busy && deps.openNoteEditor) {
            const staged = deps.editMind(mind.id, (blocks) => write(blocks, "editor-stage"));
            if (staged.waiting === 0) {
              written = staged;
              appliedNow = true;
            } else {
              const fallback = countsOf(staged.kinds);
              const summary: ProposalSummary = staged.summary ?? {
                changed: fallback.changed,
                added: fallback.added,
                tables: fallback.tables,
                ...(fallback.tablesRemoved > 0 && { tablesRemoved: true as const }),
                firstBlockId: null,
              };
              const rollbackStaged = (blocks: Y.XmlFragment) =>
                resolveProposals(blocks, mine, "reject", undefined, staged.stagedRanges);
              let editorOutcome: Awaited<ReturnType<OpenNoteEditor["acceptInEditor"]>>;
              try {
                const acceptPromise = deps.openNoteEditor.acceptInEditor(
                  {
                    mindId: mind.id,
                    request,
                    token: prepared.token,
                    stateVector: staged.stateVector,
                    changed: summary.changed,
                    added: summary.added,
                    tables: summary.tables,
                    ...(summary.tablesRemoved && { tablesRemoved: true }),
                    ...(summary.removed && { removed: summary.removed }),
                    ...(summary.named && { named: summary.named }),
                  },
                  cancelSignal,
                );
                let triggerReconcileTimeout: (() => void) | undefined;
                const racedAccept: Promise<Awaited<ReturnType<OpenNoteEditor["acceptInEditor"]>>> =
                  cancelControl
                    ? Promise.race([
                        acceptPromise,
                        new Promise<"timeout">((resolve) => {
                          triggerReconcileTimeout = () => resolve("timeout");
                        }),
                      ])
                    : acceptPromise;
                cancelControl?.markHandover(() => {
                  acceptPromise.catch(() => undefined);
                  triggerReconcileTimeout?.();
                });
                editorOutcome = await racedAccept;
              } catch (error) {
                deps.editMind(mind.id, rollbackStaged);
                throw error;
              }
              if (editorOutcome === "applied") {
                const refreshed = deps.mindBlocks(mind.id, leftAs);
                written = { ...staged, ...refreshed };
                appliedInEditor = true;
                appliedNow = true;
              } else if (editorOutcome === "held") {
                held = true;
                const refreshed = deps.editMind(mind.id, (blocks) => {
                  if (blocks.doc) {
                    const made = proposalRequestOf(blocks.doc, request);
                    if (made?.source === "outside-agent") {
                      const { staging: _staging, ...rest } = made;
                      recordProposalRequest(blocks.doc, request, { ...rest, held: true });
                    }
                  }
                  return leftAs(blocks);
                });
                written = { ...staged, ...refreshed };
              } else if (editorOutcome === "failed") {
                deps.editMind(mind.id, (blocks) => {
                  if (pendingProposals(blocks).some(mine)) rollbackStaged(blocks);
                });
                if (cancelSignal?.aborted) throw stoppedCall(hears);
                throw new AgentRefusedError("failed", t("agents.problem.failed"));
              } else if (editorOutcome === "timeout") {
                const confirmed = deps.editMind(mind.id, (blocks) => {
                  if (pendingProposals(blocks).some(mine)) {
                    rollbackStaged(blocks);
                    return "rolled-back" as const;
                  }
                  const accepted = blocks.doc ? decisionsOn(blocks.doc, request).accepted : 0;
                  return accepted > 0 ? ("applied" as const) : ("changed" as const);
                });
                if (confirmed === "applied") {
                  const refreshed = deps.mindBlocks(mind.id, leftAs);
                  written = { ...staged, ...refreshed };
                  appliedInEditor = true;
                  appliedNow = true;
                } else {
                  if (cancelSignal?.aborted) throw stoppedCall(hears);
                  throw new AgentRefusedError("changed", t("agents.problem.changedByUser"));
                }
              } else if (editorOutcome === "changed") {
                deps.editMind(mind.id, rollbackStaged);
                if (cancelSignal?.aborted) throw stoppedCall(hears);
                throw new AgentRefusedError("changed", t("agents.problem.changedByUser"));
              } else {
                let stale = false;
                deps.editMind(mind.id, (blocks) => {
                  const out = outOfDateProposals(blocks);
                  stale = pendingProposals(blocks).some((ref) => mine(ref) && out.has(ref.id));
                  rollbackStaged(blocks);
                });
                if (cancelSignal?.aborted) throw stoppedCall(hears);
                if (stale) {
                  throw new AgentRefusedError("changed", t("agents.problem.changedByUser"));
                }
                pairing = readmit();
                ({ value: written, step } = deps.editOwnMind(mind.id, (blocks) =>
                  write(blocks, "core-accept"),
                ));
                appliedNow = true;
              }
            }
          } else if (immediate) {
            ({ value: written, step } = deps.editOwnMind(mind.id, (blocks) =>
              write(blocks, "core-accept"),
            ));
            appliedNow = true;
          } else {
            ({ value: written, step } = selectionWrite.writeStandard(
              deps,
              mind.id,
              reviseTarget,
              madeFor?.selection,
              assertVersionAndPlace,
              (blocks) => write(blocks, "standard"),
            ));
          }
        } catch (error) {
          if (error instanceof AgentRefusedError) throw error;
          throw mapWriteError(error);
        }
        if (written.kinds.length === 0) {
          hears?.clearDraft?.(mind.id, callId);
        }
        recordLandedCitations(tokens, deps.citationsMade, (error) =>
          reportHookError("citationsMade", mind.id, pairing, error),
        );
        // What the agent is told applied: at once, or this run's own at the foot it was asked from.
        const unchanged = written.unchanged === true;
        const applied = !unchanged && (appliedNow || (askedHere && written.holds === null));
        const writtenInfo = writtenByChange(written.beforeIds, written.rewrittenIds, written.now);
        if (!unchanged) {
          reportMeetingWrite(
            madeFor?.meetingNotes,
            hears,
            written,
            writtenInfo.blockIds,
            request,
            appliedNow,
          );
        }
        const blockIds = [
          ...new Set([
            ...(written.summary?.firstBlockId ? [written.summary.firstBlockId] : []),
            ...writtenInfo.blockIds,
            ...written.removalNeighbors,
          ]),
        ];
        const callCounts = written.moved ?? countsOf(written.kinds);
        const wroteStretch =
          writtenInfo.names.length > 0 ? paragraphStretches(writtenInfo.names, t) : null;
        const outline =
          writtenInfo.outline.length > 0
            ? writtenInfo.outline.map((entry) => clip(entry, 160))
            : undefined;
        const outlineLeft =
          writtenInfo.outlineTotal > writtenInfo.outline.length
            ? t(`agents.propose.outlineLeft.${writtenInfo.outlineKinds}`, {
                shown: writtenInfo.outline.length,
                total: writtenInfo.outlineTotal,
              })
            : undefined;
        const nextKnown = nextKnownNames({
          prevKnown: written.prevKnown,
          prevMovedFrom: written.prevMovedFrom,
          before: written.readBefore,
          now: written.now,
          wroteNames: wroteStretch?.shown ?? [],
          outlineLines: writtenInfo.outline,
        });
        told(
          key,
          written.now,
          written.settled,
          unchanged
            ? {
                act: "given",
                readNumbers: null,
                known: nextKnown.known,
                movedFrom: nextKnown.movedFrom,
              }
            : applied
              ? {
                  act: "applied",
                  endedAt: written.adds ? resolveChangeEnd(written.adds, written.now) : null,
                  known: nextKnown.known,
                  movedFrom: nextKnown.movedFrom,
                  rawVersion: written.rawVersion,
                  neutralSettled: written.neutralSettled,
                }
              : {
                  act: "waiting",
                  waitingRequest: request,
                  waitingEnd: written.adds,
                  known: nextKnown.known,
                  movedFrom: nextKnown.movedFrom,
                  rawVersion: written.rawVersion,
                  neutralSettled: written.neutralSettled,
                },
        );
        if (!unchanged && appliedNow && !appliedInEditor && written.aiUse.length > 0) {
          try {
            deps.recordAiUse?.(written.aiUse);
          } catch (error) {
            reportHookError("recordAiUse", mind.id, pairing, error);
          }
        }
        // A Note the agent wrote, asked from at its foot, took the change already: the line counts it.
        const ownFront =
          !unchanged && own && madeFor !== null && appliedNow && (step !== null || appliedInEditor);
        if (!unchanged && (askedHere || ownFront) && hears) {
          try {
            hears.asked({
              mindId: mind.id,
              request,
              ...callCounts,
              ...(ownFront && { own: true as const }),
              ...(written.emptyNote && { filled: true as const }),
              ...(blockIds.length > 0 && { blockIds }),
            });
          } catch (error) {
            reportHookError("hears.asked", mind.id, pairing, error);
          }
        }
        if (!unchanged && appliedNow && (step !== null || appliedInEditor)) {
          if (fromFixAsk) deps.onFixAskLanded?.(request);
          const { summary } = written;
          try {
            deps.noteChanged(
              buildNoteChangedPayload(
                mind.id,
                pairing.name,
                summary,
                countsOf(written.kinds),
                appliedInEditor,
                step,
              ),
              hears ? undefined : { pairingId: pairing.id, request },
            );
          } catch (error) {
            reportHookError("noteChanged", mind.id, pairing, error);
          }
        }
        const touchedParagraphs = written.now.paragraphs.filter((p) =>
          writtenInfo.blockIds.has(p.blockId),
        );
        const citations = annotateCitationParagraphs(
          [...[...tokens.values()].map((each) => each.report), ...inline.extraReports],
          needsLook,
          (cite) => matchCitationParagraphs(cite, rawTexts, touchedParagraphs),
          (places) => paragraphStretches(places, t).text,
          t,
        );
        let left: ReturnType<typeof deps.checkTask> | null = null;
        if (own) {
          try {
            left = deps.checkTask(mind.id, inScope, false, libraryVersionOf(pairing, mind.id));
          } catch (error) {
            reportHookError("checkTask", mind.id, pairing, error);
          }
        }
        const unchecked = left?.ok ? uncheckedCount(left.value) : 0;
        const { documentIds, disclosedDocumentIds } = collectProposeDocIds(tokens.values(), inline);
        const unreadDocuments = unreadNoteWarning(hears);
        const nextToCheck = leftToCheck(unchecked, false);
        const result = {
          ...buildProposeResultBody({
            mindId: mind.id,
            applied,
            held,
            hasFront: front !== null,
            askedHere,
            revisesSelection,
            dropped,
            isConversation: grant?.kind === "conversation",
            removed: takenOutLine(written.takenOut, !applied, t),
            removedShown: applied && !appliedNow ? removedStillShown(written, t) : undefined,
            wroteText: wroteStretch?.text,
            outline,
            outlineLeft,
            nextToCheck,
            checkRequiredNow: conversationFiles
              ? deps.checksWritten() && nextToCheck !== null
              : undefined,
            unreadDocuments,
            hasNeedsLookCitation: citations.some(needsLook),
            omitUncited: conversationFiles,
            written,
            maxUncited: MAX_UNCITED,
            clipFn: clip,
            t,
            tell: (build, uncitedLeft) =>
              tellCitations(
                { kind: "note", id: mind.id },
                citations,
                leftOut(written.refused),
                build,
                uncitedLeft,
              ),
          }),
          ...keptLine(mind.id),
        };
        return buildProposeDone({
          result,
          applied,
          written,
          request,
          callCounts,
          blockIds,
          documentIds,
          disclosedDocumentIds,
        });
      };
      return call(
        "propose_changes",
        named,
        effects,
        async (admitted, hears) => {
          try {
            return await runPropose(admitted, hears);
          } finally {
            if (!draftLanded && mindId !== "") hears?.clearDraft?.(mindId, callId);
          }
        },
        undefined,
        undefined,
        undefined,
        internalProposeInputs.has(input),
      );
    },

    createMind: noteCreateMod.createMind,

    checkMind: checkEntryMod.checkMind,

    checkThisNote: checkEntryMod.checkThisNote,

    ...preloads.methods,

    checkMindYourself(input) {
      const silentPreload = preloadOffer.takeSilent();
      const mindId = typeof input?.mindId === "string" ? input.mindId : "";
      const known = deps.minds().find((mind) => mind.id === mindId);
      const effects: Effect[] = [{ action: "read", scope: { kind: "mind", mindId } }];
      return call(
        "check_mind_yourself",
        known ? mindName(known) : "",
        effects,
        async (pairing, hears) => {
          notStopped(hears);
          const mind = noteToCheck(pairing, input?.mindId);
          assertEditableMind(mind.id);
          const scopeMindId =
            grant?.kind === "check" && grant.reply ? grant.reply.scopeMindId : mind.id;
          if (!heldTasks.has(mind.id)) {
            const outdated = await deps.savedAgain?.(
              { targetId: mind.id, scopeMindId, allDocuments: allDocumentsOfGrant(grant) },
              hears?.signal,
            );
            if (outdated) throw new AgentRefusedError("changed", outdated);
            notStopped(hears);
          }
          const askedCheckHolds = deps.askedChecks.holds(pairing.id, mind.id);
          if (
            input?.sheetsFrom !== undefined &&
            (typeof input.sheetsFrom !== "number" ||
              !Number.isInteger(input.sheetsFrom) ||
              input.sheetsFrom < 0)
          ) {
            throw new AgentRefusedError("invalid", t("agents.check.sheetsFromInvalid"));
          }
          const sheetsFrom = input?.sheetsFrom;
          if (sheetsFrom !== undefined) {
            const sheetsNow = deps.checkSheets?.(
              mind.id,
              checkReach(pairing),
              libraryVersionOf(pairing, scopeMindId),
              allDocumentsOfGrant(grant),
            );
            // Models have taken sheetsFrom for paging an ordinary Note's sentences (#3948).
            if (sheetsNow?.ok && sheetsNow.value.sheets.length === 0) {
              throw new AgentRefusedError("invalid", t("agents.check.sheetsFromNotWorkbook"));
            }
            const share = shareOf(hears, mind.id, false);
            const requestedTask =
              typeof input?.task === "string" && input.task.trim() !== ""
                ? input.task.trim()
                : undefined;
            let activeDelivery: SheetDeliveryRecord | undefined;
            if (share) {
              const targetTask = requestedTask ?? heldTasks.get(mind.id) ?? null;
              if (!targetTask || !tasksGiven.includes(targetTask)) {
                throw new AgentRefusedError("invalid", t("agents.check.sheetsFromNoTask"));
              }
              const entry = share.tasks.get(targetTask);
              if (!entry || entry.givenBack) {
                throw new AgentRefusedError("changed", t("agents.check.taskChanged"));
              }
              const found = sheetDelivery.forTask(connection, targetTask);
              if (!found || found.mindId !== mind.id) {
                throw new AgentRefusedError("invalid", t("agents.check.sheetsFromNoTask"));
              }
              activeDelivery = found;
            } else {
              const targetTask = requestedTask ?? lastDirectTaskByMind.get(mind.id);
              if (!targetTask) {
                throw new AgentRefusedError("invalid", t("agents.check.sheetsFromNoTask"));
              }
              const found = sheetDelivery.forTask(connection, targetTask, pairing.id);
              if (!found || found.mindId !== mind.id) {
                throw new AgentRefusedError("invalid", t("agents.check.sheetsFromNoTask"));
              }
              activeDelivery = found;
            }
            if (activeDelivery.stale) {
              throw notJudged("changed", mind, pairing);
            }
            if (activeDelivery.sheetsKey !== "" && sheetsNow) {
              if (!sheetsNow.ok) throw notJudged(sheetsNow.reason, mind, pairing);
              if (JSON.stringify(sheetsNow.value.sheets) !== activeDelivery.sheetsKey) {
                activeDelivery.stale = true;
                throw notJudged("changed", mind, pairing);
              }
            }
            const deliveryPlan = planOfDelivery(activeDelivery);
            const buildPart = (
              partSheets: string[],
              sheetsNext: number | undefined,
            ): AgentCheckTask => {
              const omitted =
                sheetsNext === undefined && deliveryPlan && sheetsFrom < deliveryPlan.autoEnd
                  ? omittedSheetLines(deliveryPlan)
                  : [];
              const baseHow =
                sheetsNext !== undefined
                  ? t("agents.check.sheetsMore", { from: sheetsNext })
                  : t("agents.check.sheetsDone");
              return {
                mindId: mind.id,
                title: clipLabel(mindName(mind)),
                task: activeDelivery.task,
                sentences: [],
                how: omitted.length > 0 ? `${baseHow}\n${omitted.join("\n")}` : baseHow,
                ...(partSheets.length > 0 && { sheets: partSheets }),
                ...(sheetsNext !== undefined && { sheetsNext }),
              };
            };
            const packed = packWorkbookSheets({
              sheets: [...activeDelivery.framingSheets],
              framingSheets: [...activeDelivery.framingSheets],
              plan: deliveryPlan,
              from: sheetsFrom,
              buildResult: buildPart,
              maxTokens: bound.tokens,
              maxBytes: bound.bytes,
            });
            if (packed.deliveredEnd > sheetsFrom) {
              addCoveredRange(activeDelivery.covered, sheetsFrom, packed.deliveredEnd);
              const deliveryEntries = deliveryPlan
                ? deliveryPlan.entries
                : flattenFramingSheets(activeDelivery.framingSheets);
              workbookSheets.recordContinuation(
                activeDelivery.sheetsKey,
                deliveryEntries,
                sheetsFrom,
                packed.deliveredEnd,
              );
            }
            return {
              result: buildPart(packed.sheets, packed.sheetsNext),
              count: 0,
              documentIds: [],
            };
          }
          const { aside, notReadIds: checkNotReadIds } = besideCheck(pairing, mind);
          const carried =
            typeof input?.task === "string" && input.task.trim() !== ""
              ? input.task.trim()
              : undefined;
          // The call just after a check's rules came alone gives the page they had no room for.
          const afterAlone = rulesTracker.takeAfterAlone(mind.id, carried);
          const shareTask = (drawnTaskId: string) => {
            if (grant?.kind === "check") grant.onShareTask?.(drawnTaskId);
            else if (grant?.kind === "conversation") hears?.onShareTask?.(mind.id, drawnTaskId);
          };
          // A Note with nothing left gives no sheets: there is no sentence to read them for, and
          // sheetsFrom on its task has nothing to page (#4339).
          const nothingLeftOf = async (
            taskId: string,
            clippedTitle: string,
            tooLongNotice: string | undefined,
          ) => {
            const given = {
              mindId: mind.id,
              title: clippedTitle,
              task: taskId,
              sentences: [] as AgentCheckTask["sentences"],
              ...(aside.notRead !== undefined && { notRead: aside.notRead }),
            };
            const doneHow = [
              nothingLeftHow(
                tooLongNotice,
                () =>
                  sentencesNow(
                    pairing,
                    mind.id,
                    true,
                    scopeMindId,
                    reportRunScopeFor(pairing.id, mind.id),
                  ),
                joinLeft,
                t,
              ),
              ...omittedChosenNotices(deps.chosenScopeOmitted?.(mind.id), t, false),
            ].join(" ");
            const doneWith = (checked?: AgentCheckedNote): AgentCheckTask => ({
              ...given,
              how: doneHow,
              ...(checked && { checked }),
            });
            if (grant?.kind === "check" && grant.reply) {
              return {
                result: doneWith(),
                count: 0,
                documentIds: [],
                ...(checkNotReadIds.length > 0 && { disclosedDocumentIds: checkNotReadIds }),
                effects,
                rules: { mindId: mind.id, ended: true },
                nothingLeft: true as const,
              };
            }
            // A Note checked already, in this chat or another: what the User asks is answered from its marks (#3465).
            const { note, listed, read, readsUnknown } = await checkedNote(mind.id);
            notStopped(hears);
            return {
              result: fitChecked(note, listed, doneWith),
              count: 0,
              documentIds: read,
              ...(checkNotReadIds.length > 0 && { disclosedDocumentIds: checkNotReadIds }),
              ...(readsUnknown && { readsUnknown: true }),
              effects: [...effects, READ_DOCUMENTS],
              rules: { mindId: mind.id, ended: true },
              usageMeta: { mindId: mind.id, askedCheckHolds },
              nothingLeft: true as const,
            };
          };
          const share = silentPreload ? silentPreload.offerShare : shareOf(hears, mind.id, true);
          if (share) {
            const isConversation = grant?.kind === "conversation";
            const writes = (isConversation && hears?.writesTo?.(mind.id)) || 0;
            const writeCheck = writes > 0;
            let only: OnlyScope | undefined;
            let onlyMatchedIds: readonly string[] | undefined;
            if (isConversation && !silentPreload && input?.only !== undefined) {
              if (
                !Array.isArray(input.only) ||
                input.only.length === 0 ||
                input.only.some((each) => typeof each !== "string")
              ) {
                throw new AgentRefusedError("invalid", t("agents.check.onlyInvalid"));
              }
              const matched = deps.onlyCheck?.matchOnly(
                mind.id,
                input.only,
                allDocumentsOfGrant(grant),
                narrowCheck.narrowOf(grant),
              );
              if (matched?.ok === false) {
                const texts = matched.unmatched.map((each) => JSON.stringify(each)).join(", ");
                throw new AgentRefusedError(
                  "invalid",
                  t(
                    matched.unmatched.length === 1
                      ? "agents.check.onlyNoMatch.one"
                      : "agents.check.onlyNoMatch.other",
                    { texts },
                  ),
                );
              }
              only = matched?.scope;
              onlyMatchedIds = matched?.ids;
            }
            if (
              isConversation &&
              !silentPreload &&
              only === undefined &&
              input?.again !== true &&
              !afterAlone &&
              !writeCheck
            ) {
              const held = conversationHeld.get(mind.id);
              if (conversationHeld.isActive(held, share, heldTasks.get(mind.id))) {
                const fresh = deps.onlyCheck
                  ? deps.onlyCheck.isTaskFresh(held.task, mind.id, held.sheetsKey)
                  : true;
                if (fresh) {
                  const repeated = conversationHeld.repeatResult(
                    held,
                    t("agents.check.reportPageFirst"),
                    resultFits,
                  );
                  return {
                    result: repeated,
                    count: repeated.sentences.length,
                    documentIds: [],
                    effects,
                  };
                }
                conversationHeld.delete(mind.id);
              }
            }
            if (isConversation && !silentPreload) {
              if (input?.again !== true) {
                only ??= conversationHeld.goingOnly(mind.id, share, writes, deps.onlyCheck?.follow);
              }
              const gone = only?.narrow.targets.length === 0;
              conversationHeld.keepOnly(
                mind.id,
                only && !gone ? { share, scope: only, writes } : undefined,
              );
              if (gone) throw new AgentRefusedError("changed", t("agents.check.onlyGone"));
            }
            if (!silentPreload) {
              preloadOffer.clearPendingFor(mind.id);
              conversationHeld.delete(mind.id);
              giveBackHeldTasks(tasksGiven, share, deps.giveBack);
              heldTasks.delete(mind.id);
              shareChanged("given-back");
              if (onlyMatchedIds !== undefined) {
                for (const id of onlyMatchedIds) {
                  const holder = share.held.get(id);
                  if (holder !== undefined && !tasksGiven.includes(holder)) continue;
                  if (holder !== undefined) share.held.delete(id);
                  share.landed.delete(id);
                  share.landedResults.delete(id);
                  share.refused.delete(id);
                }
              }
            }
            const title = clipLabel(mindName(mind));
            const checkRunKey = reportRunScopeFor(pairing.id, mind.id);
            const buildDrawn = (part: DrawnPart) => {
              const facts = afterAlone
                ? undefined
                : isConversation
                  ? part.facts
                  : sharedFacts(share, part, false);
              return drawnTask(
                mind,
                facts === undefined
                  ? part
                  : { ...part, how: `${facts}\n${part.how ?? RULES_GIVEN}` },
                aside,
              );
            };
            let sent: JudgingRules | undefined;
            const { howOf, givenHow } = checkRulesCallbacks(rulesTracker, {
              mindId: mind.id,
              folderId: allDocumentsOfGrant(grant) ? null : mind.folderId,
              offerFolderId: mind.folderId,
              notRead: aside.notRead !== undefined,
              way: afterAlone ? "afterAlone" : carried === undefined ? "call" : "again",
              isConversation,
              withPassages: Boolean(isConversation && silentPreload),
              onSent: (nextSent) => {
                sent = nextSent;
              },
            });
            const drawn = await drawShared(
              pairing,
              mind.id,
              share,
              input?.again === true,
              buildDrawn,
              (part) => drawnTask(mind, part, aside),
              howOf,
              true,
              shareTask,
              isConversation
                ? {
                    scopeMindId,
                    runKey: checkRunKey,
                    handed: false,
                    afterAlone,
                    ...(writeCheck && { writeCheck: true }),
                    ...(only && { only: true, onlyNarrow: only.narrow }),
                    numbering: silentPreload
                      ? silentPreload.numbering
                      : hears?.checkNumbering?.(mind.id),
                    ...(silentPreload && {
                      offer: {
                        taskSuffix: silentPreload.taskSuffix,
                        onPlainFallback: (plainTask) =>
                          silentPreload.setPlainFallback?.(plainTask, sent),
                      },
                    }),
                    ...(givenHow && { givenHow }),
                  }
                : undefined,
            );
            notStopped(hears);
            if (!drawn.ok) throw notJudged(drawn.reason, mind, pairing);
            if (!silentPreload) workOut.checks(pairing.id, mind.id);
            const { task, sentences, passages } = drawn.value;
            if (drawn.value.waits) {
              const callAgain = callFor(isConversation && input?.again === true);
              const delivered = rulesTracker.deliverAlone({
                mindId: mind.id,
                rules: drawn.value.how ?? RULES_GIVEN,
                sent,
                from: carried,
                singleResult: {
                  ...buildDrawn({
                    task,
                    sentences,
                    ...(passages !== undefined && { passages }),
                    left: share.left,
                    how: drawn.value.how,
                    ...(drawn.value.facts !== undefined && { facts: drawn.value.facts }),
                  }),
                  more: t("agents.check.rulesAlone", { call: callAgain }),
                },
                call: callAgain,
                prefixes: [drawn.value.facts],
              });
              return {
                result: delivered.result,
                count: 0,
                documentIds: [],
                ...(checkNotReadIds.length > 0 && { disclosedDocumentIds: checkNotReadIds }),
                effects,
                rules: delivered.rules,
              };
            }
            // Rules drawn for sentences that all turned out too long were never given.
            if (sentences.length === 0) sent = undefined;
            const othersHold = [...share.held.keys()].some(
              (line) => !share.landed.has(line) && !share.refused.has(line),
            );
            const tooLongVerdicts = drawn.value.tooLongVerdicts;
            // A Note with nothing to check is answered from its marks, below, as by the link.
            if (
              sentences.length > 0 ||
              othersHold ||
              (grant?.kind === "check" && share.all.size > 0)
            ) {
              const packedResult =
                sentences.length > 0
                  ? packDrawn(mind.id, pairing.id, drawn.value, share.left, buildDrawn)
                  : { mindId: mind.id, title, task, sentences, how: t("agents.check.allGiven") };
              if (isConversation && !silentPreload && sentences.length > 0) {
                if (only) conversationHeld.setOnlyScope(task, only);
                if (!writeCheck) {
                  conversationHeld.set(mind.id, {
                    share,
                    task,
                    result: packedResult,
                    ...(drawn.value.sheets &&
                      drawn.value.sheets.length > 0 && {
                        sheetsKey: JSON.stringify(drawn.value.sheets),
                      }),
                  });
                }
              }
              return {
                result: packedResult,
                count: sentences.length,
                documentIds: [...new Set((passages ?? []).map((each) => each.documentId))],
                ...(sentences.length > 0 &&
                  checkNotReadIds.length > 0 && { disclosedDocumentIds: checkNotReadIds }),
                effects: isConversation ? effects : [...effects, READ_DOCUMENTS],
                rules: { mindId: mind.id, sent },
                ...(silentPreload && { bound: DEFAULT_RESULT_BOUND }),
                ...(tooLongVerdicts &&
                  tooLongVerdicts.length > 0 && {
                    checkReport: {
                      mindId: mind.id,
                      verdicts: tooLongVerdicts,
                      finished: false,
                      unkept: 0,
                    },
                  }),
              };
            }
            const longCount = drawn.value.tooLongCount ?? 0;
            const tooLongNotice =
              longCount > 0
                ? t(
                    longCount === 1
                      ? "agents.check.sentenceTooLong.one"
                      : "agents.check.sentenceTooLong.other",
                    { count: longCount },
                  )
                : undefined;
            // Nothing is left to check and no run holds any sentence: never fall through to a
            // direct task while this turn holds a share (#4057).
            conversationHeld.keepOnly(mind.id);
            const nothingLeft = await nothingLeftOf(task, title, tooLongNotice);
            if (tooLongVerdicts && tooLongVerdicts.length > 0) {
              return {
                ...nothingLeft,
                checkReport: {
                  mindId: mind.id,
                  verdicts: tooLongVerdicts,
                  finished: grant?.kind !== "check",
                  unkept: 0,
                },
              };
            }
            return nothingLeft;
          }
          if (!silentPreload) preloadOffer.clearPendingFor(mind.id);
          // A check of every sentence again that is going on goes on for any call of this AI, so a
          // plain call from another chat gets what is left of it instead of dropping it, unless it
          // has landed nothing yet and began over a plain check: that one goes on (#3948).
          // Otherwise a plain call goes on with a plain check not ended, and any other begins one.
          const asked = input?.again === true;
          const going = directCheck(pairing.id, mind.id);
          const againGoing = going.again !== undefined && !going.again.done && !going.ended;
          const resumed = !asked && againGoing && going.landed.size === 0 ? going.over : undefined;
          if (resumed) resumeCheck(pairing.id, mind.id, resumed);
          const every = !resumed && (asked || againGoing);
          const goesOn =
            resumed ??
            (againGoing || (!every && going.again === undefined && !going.ended)
              ? going
              : undefined);
          const check = goesOn ?? directCheck(pairing.id, mind.id, true);
          // A call that begins a check of every sentence again while a plain one goes on is told
          // what that one holds and how to carry it on: a model that lost its context reaches for
          // again: true to start over (#3948).
          const over = every && going.again === undefined && !going.ended ? going : undefined;
          if (every) {
            check.again ??= {
              ids: new Set(),
              byTask: new Map(),
              done: false,
              apart: randomUUID(),
            };
            if (over) check.over = over;
          }
          const runKey = checkRunOf(pairing.id, mind.id);
          const next = directPage(
            pairing,
            mind,
            every,
            scopeMindId,
            aside,
            runKey,
            afterAlone ? "afterAlone" : "call",
            goesOn ? check : (over ?? null),
            (page) => page,
            undefined,
            carried,
          );
          if (next.kind === "page" || next.kind === "alone") {
            return {
              result: next.result,
              count: next.kind === "page" ? next.count : 0,
              documentIds: [],
              ...(checkNotReadIds.length > 0 && { disclosedDocumentIds: checkNotReadIds }),
              rules: next.kind === "alone" ? next.rules : { mindId: mind.id, sent: next.sent },
              usageMeta: { mindId: mind.id, askedCheckHolds },
            };
          }
          if (next.kind === "waits") {
            throw new Error("Only a report's result leaves a page to the next call.");
          }
          return nothingLeftOf(next.task, next.title, next.tooLongNotice);
        },
        undefined,
        undefined,
        silentPreload,
      );
    },

    reportCheck(input) {
      const mindId = typeof input?.mindId === "string" ? input.mindId : "";
      const known = deps.minds().find((mind) => mind.id === mindId);
      const effects: Effect[] = [
        READ_DOCUMENTS,
        { action: "write", scope: { kind: "mind", mindId } },
      ];
      const targetId = grant?.kind === "check" ? grant.mindId : mindId;
      const run = withReportRefusal(
        targetId,
        input?.task,
        input?.results,
        async (pairing, hears, reportRunKey) => {
          notStopped(hears);
          const mind = noteToCheck(pairing, input?.mindId);
          assertEditableMind(mind.id);
          const task = text(input?.task, "task", 200);
          const scopeMindId =
            grant?.kind === "check" && grant.reply ? grant.reply.scopeMindId : mind.id;
          let share = shareOf(hears, mind.id, false);
          const pendingOffer = preloadOffer.pending();
          if (
            grant?.kind === "conversation" &&
            pendingOffer?.mindId === mind.id &&
            pendingOffer.task === task
          ) {
            const offer = pendingOffer;
            preloadOffer.clearPending();
            const load = (all: boolean) =>
              sentencesNow(pairing, mind.id, all, scopeMindId, reportRunKey);
            share = activatePreloadOffer({
              offer,
              idsNow: (all) => new Set((load(all)?.sentences ?? []).map(sentenceIdOf)),
              existingShare: share ?? hears?.peekShare?.(mind.id),
              acquireShare: () => shareOf(hears, mind.id, true),
              numbering: hears?.checkNumbering?.(mind.id),
              refusal: (taken) => t(taken ? "agents.check.offerTaken" : "agents.check.taskChanged"),
              onClaimed: () => {
                if (offer.nonWorkbook) fallbackNonWorkbookTasks.add(offer.task);
                heldTasks.set(mind.id, offer.task);
                tasksGiven.push(offer.task);
                hears?.onShareTask?.(mind.id, offer.task);
                workOut.checks(pairing.id, mind.id);
                rulesTracker.commit({ mindId: mind.id, sent: offer.sent });
                if (offer.disclosedDocumentIds.length > 0) {
                  recordToolDisclosure(
                    "check_mind_yourself",
                    { documentIds: [], disclosedDocumentIds: [...offer.disclosedDocumentIds] },
                    { noteRead: noteSessionRead, markUnknown: markSessionUnknown },
                  );
                }
              },
            });
          }
          if (grant?.kind === "conversation" && !share) throw notJudged("changed", mind, pairing);
          if (!Array.isArray(input?.results) || input.results.length > MAX_REPORTED_SENTENCES) {
            throw new AgentRefusedError(
              "invalid",
              t("agents.check.results", { max: MAX_REPORTED_SENTENCES }),
            );
          }
          // Results (even empty) on a task that gave the rules alone would never land on sentences (#4339).
          const rulesOnly = rulesTracker.rulesOnlyCall(task);
          if (rulesOnly !== undefined) {
            throw new AgentRefusedError(
              "invalid",
              t("agents.check.rulesOnlyTask", { task, call: rulesOnly }),
            );
          }
          const liveRefreshed =
            grant?.kind === "conversation" && grant.lookupFile
              ? await refreshQuotedLiveTranscripts(
                  input.results,
                  conversationFiles,
                  grant.lookupFile,
                  deps.refreshLiveTranscripts,
                )
              : undefined;
          if (liveRefreshed && liveRefreshed.size > 0) stillReaching(liveRefreshed);
          const reach = reachOf(pairing);
          const inScope = reach.documentIds;
          const liveDocs = deps.liveDocuments();
          const liveById = new Map(liveDocs.map((doc) => [doc.id, doc]));
          const liveDocIds = new Set(liveById.keys());
          const worked = new Set<string>();
          const workings: { n: number; problem: string }[] = [];
          const resolvedCites = new Map<string, ReportCiteOutcome>();
          const moved = createMovedFiles(
            (grant?.kind === "conversation" && grant.layOutAgain) || null,
            {
              live: (id) => deps.liveDocuments().some((each) => each.id === id),
              reached: () => checkReach(deps.reachOf(pairing.id)),
            },
          );
          const fileQuotes =
            grant?.kind === "conversation" && grant.lookupFile
              ? conversationFileQuotes(deps, {
                  lookupFile: grant.lookupFile,
                  liveById,
                  usableInScope: (id) => usable(inScope, id),
                  outcomes: resolvedCites,
                  ...(liveRefreshed && { liveRefreshed }),
                })
              : null;
          const resolveFileQuote = fileQuotes ? moved.track(fileQuotes) : null;
          // A large Document is read and searched in parts here, so the results below find each
          // file quote's outcome ready (#4392).
          await fileQuotes?.allAhead(input.results, conversationFiles, hears);
          if (fileQuotes) notStopped(hears);
          const resolveReportCite = (given: ReportCiteInput) => saysSomething(lookUpCite(given));
          const lookUpCite = (given: ReportCiteInput): ReportCiteOutcome => {
            const fileQuote = resolveFileQuote
              ? parseReportFileQuote(given, conversationFiles)
              : null;
            if (fileQuote && resolveFileQuote) return resolveFileQuote(fileQuote);
            if (typeof given !== "string") return { kind: "not-found" };
            const trimmed = given.trim();
            const sentence = parseSentenceHandle(trimmed);
            if (sentence) {
              const cached = resolvedCites.get(trimmed);
              if (cached) return cached;
              const outcome = outcomeFromLiveHandle(
                resolveLiveSentenceHandle(pairing, inScope, sentence),
                () => placeOfResolve(resolvePassageCite(pairing, inScope, sentence, false)),
                liveDocIds,
              );
              resolvedCites.set(trimmed, outcome);
              return outcome;
            }
            const token = [...given.matchAll(CITATION_TOKEN)][0]?.[1] ?? trimmed;
            const cached = resolvedCites.get(token);
            if (cached) return cached;
            const kept = deps.citations.find(pairing.id, token);
            const outcome = outcomeFromKeptToken(
              kept,
              kept !== null && usable(inScope, kept.documentId),
              kept !== null && deps.notCited(kept.passageId),
              liveById,
              recheckKept,
            );
            resolvedCites.set(token, outcome);
            return outcome;
          };
          const citationsOfToken = (given: unknown): readonly Citation[] | null => {
            const outcome = resolveReportCite(parseWorkedCiteInput(given));
            return outcome.kind === "found" ? (outcome.citations ?? [outcome.citation]) : null;
          };
          const rowsApply = isRecord(input.rows) ? input.rows : undefined;
          const changedDocsByN = new Map<number, string[]>();
          const held =
            share || grant?.kind === "conversation"
              ? undefined
              : deps.checkRuns.direct.get(directKey(pairing.id, mind.id));
          // The task's check: this one, or one it came after. A report of an earlier one lands in
          // it but never carries it on in place of this one, which would end on its verdicts.
          const checks = held ? [held, ...held.before] : [];
          const holder = checks.find((each) => each.tasks.has(task));
          const byNumber = holder?.tasks.get(task);
          const drawnPage = share?.tasks.get(task);
          const lineOf = (n: number) =>
            drawnPage ? drawnPage.lines[drawnPage.numbers.indexOf(n)] : byNumber?.get(n);
          const cites = citesOfReport(input.results, resolveReportCite);
          const to = { pairingId: pairing.id, mindId: mind.id, reach };
          const runs = new Map<number, SentenceRun>();
          const reported = input.results.flatMap((each: unknown): JudgedSentence[] => {
            if (!isNumbered(each)) return [];
            const doesntAddUp = parseSumIds(each.doesntAddUp);
            const meantIds = parseSumIds(each.worksOut);
            const verdict = OWN_VERDICTS[each.verdict as OwnVerdict];
            const resolvedCites = cites.get(each);
            if (verdict === undefined || !resolvedCites) return [];
            const { otherwise, replaced, cited, outcomes, workingOutcomes } = resolvedCites;
            const change = givenChange(each.change);
            const working = isRecord(each.working)
              ? workedFrom(
                  each.working,
                  citationsOfToken,
                  cited,
                  workOut.numberOf(to, resolvedCites),
                )
              : undefined;
            const explanation = givenReason(each.explanation, documentOfCite(pairing, inScope));
            const said = { verdict, change, explanation, ...resolvedCites };
            const ran = working ? undefined : workOut.confirmed(each.run, to, lineOf(each.n), said);
            if (ran) runs.set(each.n, ran);
            const run = working ? (working.ok ? working.worked : null) : ran ? ran.worked : ran;
            if (run?.ok) for (const id of run.backing.documentIds) worked.add(id);
            const classified = classifyReportEvidence({
              verdict,
              cited,
              outcomes,
              replacedOutcomes: resolvedCites.replacedOutcomes,
              replacedMalformed: resolvedCites.replacedMalformed,
              workingOutcomes,
              workingFailed: Boolean(working && !working.ok),
              run,
            });
            if (working && !working.ok && !classified.suppressWorkingProblem) {
              workings.push({ n: each.n, problem: working.problem });
            }
            // The run's report named it too; told here beside the sentence, the agent can cite its quote.
            const writes = classified.suppressRunProblem ? null : writtenByRun(run);
            if (writes) workings.push({ n: each.n, problem: writes });
            if (classified.changedDocs.length > 0) {
              changedDocsByN.set(each.n, [...classified.changedDocs]);
              moved.sentence(each.n, [...outcomes, ...resolvedCites.replacedOutcomes]);
            }
            const dropped = droppedCitesOf([...outcomes, ...resolvedCites.replacedOutcomes]);
            return [
              {
                n: each.n,
                verdict,
                evidence: classified.evidence,
                ...(classified.worked !== undefined && { worked: classified.worked }),
                ...(classified.evidenceProblem !== undefined && {
                  evidenceProblem: classified.evidenceProblem,
                }),
                ...(classified.cantCheckCites !== undefined && {
                  cantCheckCites: classified.cantCheckCites,
                }),
                explanation,
                otherwise,
                ...(replaced.length > 0 && { replaced }),
                ...(classified.replacedUnconfirmed && { replacedUnconfirmed: true }),
                ...(dropped.length > 0 && { dropped }),
                change,
                ...(parseOpeningFlag(each.opening) === true && { opening: true }),
                ...(doesntAddUp.length > 0 && { doesntAddUp }),
                ...(meantIds.length > 0 && { worksOut: meantIds }),
                ...(rowsApply && { rowsApply }),
              },
            ];
          });
          const itsCheck = share ?? holder;
          const sentBefore = new Set(
            reported.flatMap(({ n }) => {
              const line = lineOf(n);
              return itsCheck && line !== undefined && askedAgain.has(itsCheck, line) ? [n] : [];
            }),
          );
          if (share) {
            inItsTask(
              share,
              task,
              reported.map((each) => each.n),
            );
          }
          // A report that can land no verdict, as on the task of a Note with nothing left, has no
          // sheets to read first (#3974).
          const landsNone = reported.length === 0 || task === NOTHING_LEFT_TASK;
          const pendingSheets = landsNone
            ? undefined
            : sheetDelivery.forTask(connection, task, pairing.id);
          if (pendingSheets?.stale) {
            if (share) releaseTask(mind.id, task, share);
            throw notJudged("changed", mind, pairing);
          }
          if (!landsNone && !pendingSheets && sheetDelivery.isWorkbookTask(task)) {
            const blocked: AgentReported = {
              mindId: mind.id,
              title: clipLabel(mindName(mind)),
              marked: 0,
              unconfirmed: [],
              unreported: reported.map((each) => each.n),
              next: t("agents.check.readSheetPartsFirst", { from: 0 }),
            };
            return {
              result: blocked,
              count: 0,
              documentIds: [],
              summary: "unread-sheet-parts",
            };
          }
          if (!landsNone && !pendingSheets && deps.checkSheets) {
            const live = deps.checkSheets(
              mind.id,
              checkReach(pairing),
              libraryVersionOf(pairing, scopeMindId),
              allDocumentsOfGrant(grant),
            );
            if (!live.ok) throw notJudged(live.reason, mind, pairing);
            if (live.value.sheets.length > 0) throw notJudged("changed", mind, pairing);
          }
          if (pendingSheets && pendingSheets.mindId !== mind.id) {
            throw new AgentRefusedError("invalid", t("agents.check.sheetsTaskMismatch", { task }));
          }
          if (pendingSheets) {
            const uncovered = firstUncoveredOffset(pendingSheets.covered, [
              [0, pendingSheets.requiredEnd],
            ]);
            if (uncovered !== null) {
              const blocked: AgentReported = {
                mindId: mind.id,
                title: clipLabel(mindName(mind)),
                marked: 0,
                unconfirmed: [],
                unreported: reported.map((each) => each.n),
                next: t("agents.check.readSheetPartsFirst", { from: uncovered }),
              };
              return {
                result: blocked,
                count: 0,
                documentIds: [],
                summary: "unread-sheet-parts",
              };
            }
          }
          // Asked for only on a report that can land: each of these asks is made once (#5093).
          const overPeriods = monthGaps.standing(task, reported, workings);
          const looked = conversationFiles
            ? overPeriods
            : otherLanguages.searchedResults(
                itsCheck,
                overPeriods,
                mind.id,
                allDocumentsOfGrant(grant) ? null : mind.folderId,
                lineOf,
                (n, languages) => {
                  workings.push({ n, problem: t("agents.check.otherLanguage", { languages }) });
                },
              );
          const readOn = conversationFiles
            ? looked
            : restOfSource.readResults(itsCheck, looked, lineOf, (n, documents) => {
                workings.push({ n, problem: t("agents.check.restOfSource", { documents }) });
              });
          const scaled = withoutScaleSlips({
            check: itsCheck,
            results: readOn,
            lineOf,
            contextOf: (n) => deps.givenContext?.(mind.id, task, n),
            aroundOf: ({ passageId }) => deps.passage(passageId)?.text,
            held: (n, problem) => workings.push({ n, problem }),
            t,
          });
          const judged = landOnRuns(itsCheck, scaled, runs, lineOf, workings, t);
          const sentBack = reported.flatMap((each) =>
            judged.includes(each) ? [] : [{ ...each, sentBack: "now" as const }],
          );
          const reportDocIds = [
            ...[...resolvedCites.values()].flatMap((each) =>
              each.kind === "found"
                ? (each.citations ?? [each.citation]).map((citation) => citation.documentId)
                : each.kind === "unsure-word" || each.kind === "no-text"
                  ? [each.citation.documentId]
                  : [],
            ),
            ...worked,
          ];
          const changedDocIds = [...resolvedCites.values()].flatMap((each) =>
            each.kind === "changed" && each.documentId ? [each.documentId] : [],
          );
          const reportedReadIds = sessionReads.reported([...reportDocIds, ...changedDocIds]);
          const givenAt = holder?.givenAt.get(task);
          // A result never replaces one that a check of every sentence again begun after this page
          // was given landed for the same sentence, while that result stands: the User asked for
          // every sentence again since (#3948). Nor does it mark a line left out by then (#4244).
          const passesAfter =
            givenAt === undefined
              ? []
              : checks.filter((each) => each.again !== undefined && each.began > givenAt);
          const againLanded = judged.flatMap((each) => {
            const id = byNumber?.get(each.n);
            const pass = id === undefined ? undefined : passesAfter.find((p) => p.landed.has(id));
            return id !== undefined && pass ? [{ n: each.n, id, pass }] : [];
          });
          const inNote =
            passesAfter.length > 0
              ? sentencesNow(pairing, mind.id, true, scopeMindId, reportRunKey)
              : null;
          const toJudge =
            againLanded.length > 0
              ? (sentencesNow(pairing, mind.id, false, scopeMindId, reportRunKey)?.sentences ??
                null)
              : null;
          const now = inNote ? resultsNow(inNote) : null;
          const leftOutSince = new Set(inNote?.skippedIds ?? []);
          const passHolds = new Set([
            ...againLanded.flatMap(({ n, id, pass }) =>
              now && toJudge && standsAmong(now, toJudge, pass.landed)(id) ? [n] : [],
            ),
            ...judged.flatMap(({ n }) => (leftOutSince.has(byNumber?.get(n) ?? "") ? [n] : [])),
          ]);
          let only =
            grant?.kind === "conversation" ? conversationHeld.onlyScopeOf(task) : undefined;
          // A task none of the checks of this Note by this AI kept gave is refused as unknown,
          // even one the core still holds: a later check may hold a result for its sentences.
          const landed: Judged<LandedCheck> =
            held && !holder
              ? { ok: false, reason: "unknown-task" }
              : await checkTurns.land(
                  () => notStopped(hears),
                  mind.id,
                  inScope,
                  pairing.name,
                  task,
                  [
                    ...judged.flatMap((each) =>
                      passHolds.has(each.n)
                        ? []
                        : sentBefore.has(each.n)
                          ? [{ ...each, sentBack: "before" as const }]
                          : [each],
                    ),
                    ...sentBack,
                  ],
                  libraryVersionOf(pairing, scopeMindId),
                  share,
                  reportRunKey,
                  reportedReadIds,
                  only?.narrow ?? narrowCheck.narrowOf(grant),
                  grant?.reportedModel?.() ?? null,
                  allDocumentsOfGrant(grant),
                );
          // A report on sentences that changed since is refused, and the ask stands, as the refusal
          // tells the agent to take them again: the User may go on writing while their AI checks.
          if (!landed.ok) {
            if (share && (landed.reason === "changed" || landed.reason === "unknown-task")) {
              conversationHeld.delete(mind.id);
              releaseTask(mind.id, task, share);
            } else if (
              !share &&
              holder &&
              (landed.reason === "changed" || landed.reason === "unknown-task")
            ) {
              refs.forget(holder, task);
            }
            throw notJudged(landed.reason, mind, pairing);
          }
          if (only && deps.onlyCheck) only = deps.onlyCheck.follow(mind.id, only);
          if (share) shareChanged("landed");
          deps.askedChecks.clearReportRefusals(pairing.id, targetId, reportRunKey);
          const scanPlaces = deps.citationsMade ? cantCheckScanPlaces(judged) : [];
          if (deps.citationsMade && scanPlaces.length > 0) {
            try {
              deps.citationsMade(scanPlaces);
            } catch (error) {
              reportHookError("citationsMade", mind.id, pairing, error);
            }
          }
          const leftOutNow = refs.answer(
            share,
            directKey(pairing.id, mind.id),
            mind.id,
            task,
            input.references,
          );
          const {
            marked,
            unconfirmed,
            unreported,
            unknown,
            heldElsewhere = [],
            changed,
            unknownCites = [],
            changedCites = [],
            changesNotKept,
            replacedOutsideScope = [],
            explainIn,
            explainToo,
            figureAsks = [],
            evidenceUnkept,
            left,
            results,
            rowsNotGiven = [],
            rowsNotListed = [],
            rowsNotAnswered = [],
            rowExample,
          } = landed.value;
          const { checkAnywayRefused = [] } = landed.value;
          for (const n of [...(explainIn?.sentences ?? []), ...checkAnywayRefused]) {
            const line = lineOf(n);
            if (itsCheck && line !== undefined) askedAgain.first(itsCheck, line);
          }
          for (const { n } of figureAsks) {
            const line = lineOf(n);
            if (itsCheck && line !== undefined) askedAgain.first(itsCheck, line);
          }
          workings.push(...figureAsksTold(figureAsks, t));
          for (const n of explainToo?.sentences ?? []) {
            const working = workings.find((each) => each.n === n);
            if (working && explainToo) working.problem += ` ${t(EXPLAIN_TOO[explainToo.language])}`;
          }
          narrowCheck.appendCheckAnywayWorkings(workings, checkAnywayRefused);
          const told = (rows: readonly string[]) =>
            rows.slice(0, ROWS_NOT_GIVEN).map((row) => clip(row, ROW_NAME_CHARS));
          const rowsNotMap =
            input.rows !== undefined && input.rows !== null && !isRecord(input.rows)
              ? told([JSON.stringify(input.rows)])
              : [];
          const rowsUnlisted = told(rowsNotListed);
          const rowsUnanswered = told(rowsNotAnswered);
          const rowsUnread = told(rowsNotGiven);
          const rowsTold = [
            ...new Set([...rowsNotMap, ...rowsUnlisted, ...rowsUnanswered, ...rowsUnread]),
          ].slice(0, ROWS_NOT_GIVEN);
          // Numbers no longer in the task: those whose sentences a report of this check landed, and
          // those only an earlier page of the task gave, left off a page drawn for it since.
          const landedBefore = new Set(
            unknown.filter((n) => {
              const id = byNumber?.get(n);
              return id !== undefined && holder?.landed.has(id) === true;
            }),
          );
          const offPage = unknown.filter((n) => !landedBefore.has(n) && byNumber?.has(n) === true);
          const outside = unknown.filter((n) => !landedBefore.has(n) && byNumber?.has(n) !== true);
          if (holder && byNumber) {
            // Only results that stand: not those this report is told to give again.
            const notStanding = new Set([
              ...passHolds,
              ...unknown,
              ...unconfirmed,
              ...changed,
              ...(explainIn?.sentences ?? []),
              ...evidenceUnkept.filter((each) => !each.ended).map((each) => each.n),
            ]);
            // A number given twice keeps its first result, as landing does.
            const seen = new Set<number>();
            for (const each of judged) {
              if (seen.has(each.n)) continue;
              seen.add(each.n);
              const id = byNumber.get(each.n);
              if (id === undefined || notStanding.has(each.n)) continue;
              const nothing = each.verdict === "nothing-to-check" ? null : undefined;
              const result = results.get(id) ?? nothing;
              if (result !== undefined) {
                holder.landed.set(id, result);
                if (result !== null) holder.resultTasks.add(task);
              }
            }
          }
          const trackedAgain = held?.again;
          // Only a pass IncarnaMind keeps the progress of can say it is done (#3948).
          const againUntracked =
            !share && landed.value.again === true && (holder ?? held)?.again === undefined;
          let moreAgainPending = false;
          if (trackedAgain) {
            const byN = trackedAgain.byTask.get(task);
            // A sentence refused because its framing changed or its cites weren't usable is still to judge in this pass (#3973, #4040).
            const stillToJudge = new Set([
              ...unconfirmed,
              ...changed,
              ...unknownCites,
              ...changedCites,
            ]);
            for (const each of judged) {
              if (stillToJudge.has(each.n)) continue;
              const id = byN?.get(each.n);
              if (id !== undefined) trackedAgain.ids.add(id);
            }
            if (unconfirmed.length === 0 && unreported.length === 0 && changed.length === 0) {
              trackedAgain.byTask.delete(task);
              if (left && !leftOutNow) {
                moreAgainPending = left.unskipped().some((id) => !trackedAgain.ids.has(id));
              } else {
                const leftAgain = deps.checkTask(
                  mind.id,
                  inScope,
                  true,
                  libraryVersionOf(pairing, scopeMindId),
                  undefined,
                  true,
                  reportRunKey,
                );
                moreAgainPending =
                  leftAgain.ok &&
                  leftAgain.value.sentences.some(
                    (each) => !trackedAgain.ids.has(sentenceIdOf(each)),
                  );
              }
              if (!moreAgainPending) trackedAgain.done = true;
            } else {
              moreAgainPending = true;
            }
          }
          // Told to report again what didn't land, or with more bounded pages to judge, keep the ask
          // and the run: what the run ended with evidence it couldn't keep is no page left (#3961).
          const again = unconfirmed.length > 0 || unreported.length > 0;
          const pendingNow = () => {
            if (left && !leftOutNow) return left.pending();
            const leftNow = deps.checkTask(
              mind.id,
              inScope,
              false,
              libraryVersionOf(pairing, scopeMindId),
              undefined,
              true,
              reportRunKey,
            );
            return leftNow.ok && leftNow.value.sentences.length > 0;
          };
          const morePending = !share && (moreAgainPending || pendingNow());
          const isConversation = grant?.kind === "conversation";
          const quotedHeld = (items: readonly { n: number; text?: string }[]): string[] =>
            items.flatMap(({ n, text }) =>
              text !== undefined && text !== ""
                ? [
                    t("agents.check.sentenceHeld", {
                      n: String(n),
                      text: clip(text.replace(/\r?\n/g, " "), REFUSED_SENTENCE_CHARS),
                    }),
                  ]
                : [],
            );
          const evidenceLines = evidenceUnkept.flatMap((each) => {
            const { n, cite, ended, leftOut, text } = each;
            if (each.reason === OTHER_AMOUNT.reason) {
              return [t("agents.check.scaleSlip.ended", { n: String(n) })];
            }
            if (leftOut !== undefined) {
              const again = leftOut === "own-file" ? ".ownFile" : "";
              return [
                t(`agents.check.citesItself${ended ? ".ended" : again}`, {
                  n: String(n),
                  document: clipLabel(cite.document),
                }),
                ...(!ended ? quotedHeld([{ n, text }]) : []),
              ];
            }
            const citeText =
              cite.pageFrom !== null && cite.pageTo !== null
                ? cite.pageFrom === cite.pageTo
                  ? t("agents.check.evidenceCite.unit", {
                      document: cite.document,
                      from: String(cite.pageFrom),
                    })
                  : t("agents.check.evidenceCite.units", {
                      document: cite.document,
                      from: String(cite.pageFrom),
                      to: String(cite.pageTo),
                    })
                : cite.pageFrom !== null || cite.pageTo !== null
                  ? t("agents.check.evidenceCite.incomplete", { document: cite.document })
                  : t("agents.check.evidenceCite.plain", { document: cite.document });
            return [
              t(ended ? "agents.check.evidenceUnkept.ended" : "agents.check.evidenceUnkept", {
                n: String(n),
                cite: citeText,
              }),
              ...(!ended ? quotedHeld([{ n, text }]) : []),
            ];
          });
          await moved.layOut();
          const changedOf = (ns: readonly number[]) =>
            ns.map((n) => ({ n, ...moved.changed(n, changedDocsByN.get(n) ?? []) }));
          // A page handed with this report says itself which sentences to report again (#3948).
          const linesOf = (sayAgain: boolean): string[] => [
            ...evidenceLines,
            ...(rowsNotMap.length > 0 ? [t("agents.check.rowsNotMap")] : []),
            ...(rowsUnlisted.length > 0
              ? [t("agents.check.rowsNotListed", { rows: rowsUnlisted.join(", ") })]
              : []),
            ...(rowsUnanswered.length > 0
              ? [t("agents.check.rowsNotAnswered", { rows: rowsUnanswered.join(", ") })]
              : []),
            ...(rowsUnread.length > 0 && rowExample !== undefined
              ? [
                  t("agents.check.rowsNotRead", {
                    rows: rowsUnread.join(", "),
                    example: rowExample,
                  }),
                ]
              : []),
            ...(changed.length > 0
              ? [
                  t(
                    isConversation
                      ? changed.length === 1
                        ? "agents.check.editedInConversation.one"
                        : "agents.check.editedInConversation"
                      : share
                        ? changed.length === 1
                          ? "agents.check.framingChanged.shared.one"
                          : "agents.check.framingChanged.shared"
                        : changed.length === 1
                          ? "agents.check.framingChanged.one"
                          : "agents.check.framingChanged",
                    { sentences: unitsOf(changed.map(String), deps.language()) },
                  ),
                ]
              : []),
            // On a Note with nothing left, every sentence named is outside the check: the report
            // says nothing is left instead (#3974).
            ...(outside.length > 0 && task !== NOTHING_LEFT_TASK
              ? [
                  t(
                    outside.length === 1
                      ? "agents.check.unknownSentence.one"
                      : "agents.check.unknownSentence",
                    { sentences: unitsOf(outside.map(String), deps.language()) },
                  ),
                ]
              : []),
            ...(landedBefore.size > 0
              ? [
                  t(
                    landedBefore.size === 1
                      ? "agents.check.alreadyReported.one"
                      : "agents.check.alreadyReported",
                    { sentences: numberRuns([...landedBefore]) },
                  ),
                ]
              : []),
            ...(heldElsewhere.length > 0
              ? [
                  t(
                    heldElsewhere.length === 1
                      ? "agents.check.heldElsewhere.one"
                      : "agents.check.heldElsewhere",
                    { sentences: numberRuns(heldElsewhere) },
                  ),
                ]
              : []),
            ...(offPage.length > 0
              ? [
                  t(
                    offPage.length === 1
                      ? "agents.check.offLatestPage.one"
                      : "agents.check.offLatestPage",
                    { sentences: numberRuns(offPage) },
                  ),
                ]
              : []),
            ...(passHolds.size > 0
              ? [
                  t(
                    passHolds.size === 1
                      ? "agents.check.againStands.one"
                      : "agents.check.againStands",
                    { sentences: numberRuns([...passHolds]) },
                  ),
                ]
              : []),
            // The page a report's result hands on says these by its own numbers (#4040).
            ...(sayAgain ? citeLines(changedOf(changedCites), unknownCites, moved.removed()) : []),
            ...(again && sayAgain
              ? [
                  share
                    ? t("agents.check.reportAgain.shared", { task })
                    : t("agents.check.reportAgain"),
                  ...workings.map(({ n, problem }) => `${n}: ${problem}`),
                ]
              : []),
            ...(explainIn
              ? [
                  t(
                    EXPLAIN_IN_LINES[replyTurnIdOf(mind.id) === null ? "note" : "reply"][
                      explainIn.language
                    ],
                    {
                      sentences: unitsOf(explainIn.sentences.map(String), deps.language()),
                    },
                  ),
                  ...quotedHeld(explainIn.texts ?? []),
                ]
              : []),
            ...NOT_KEPT_LINES.flatMap(([why, key]) => {
              const matched = changesNotKept.filter((each) => each.why === why);
              return matched.length > 0
                ? [
                    t(key, {
                      sentences: unitsOf(
                        matched.map(({ n }) => String(n)),
                        deps.language(),
                      ),
                      max: CHANGE_CHARS,
                    }),
                    ...(ACTIONABLE_CHANGE_NOT_KEPT.has(why) ? quotedHeld(matched) : []),
                  ]
                : [];
            }),
            ...(replacedOutsideScope.length > 0
              ? [
                  t(
                    replacedOutsideScope.length === 1
                      ? "agents.check.replacedOutsideScope.one"
                      : "agents.check.replacedOutsideScope",
                    { sentences: unitsOf(replacedOutsideScope.map(String), deps.language()) },
                  ),
                ]
              : []),
          ];
          const lines = linesOf(true);
          if (task === NOTHING_LEFT_TASK && lines.length === 0) {
            lines.push(t("agents.check.reportNothingLeft"));
          }
          if (againUntracked && !again) lines.push(t("agents.check.againUntracked"));
          if (
            !share &&
            !again &&
            explainIn === null &&
            lastDirectTaskByMind.get(mind.id) === task
          ) {
            lastDirectTaskByMind.delete(mind.id);
          }
          const title = clipLabel(mindName(mind));
          const reportOf = (said: readonly string[], end?: CheckEnd): AgentReported => {
            const fullNext = said.length > 0 ? said.join("\n") : null;
            const fullReport: AgentReported = {
              mindId: mind.id,
              title,
              marked,
              unconfirmed,
              unreported,
              ...(changed.length > 0 && { changed }),
              ...(rowsTold.length > 0 && { rowsNotGiven: rowsTold }),
              next: fullNext,
              ...end,
            };
            if (resultFits(fullReport)) return fullReport;
            const buildReported = (
              uCount: number,
              rCount: number,
              nextChars: number,
              cCount = 0,
            ): AgentReported => {
              const omitted =
                unconfirmed.length -
                uCount +
                (unreported.length - rCount) +
                (changed.length - cCount) +
                (fullNext !== null && nextChars < fullNext.length ? 1 : 0);
              const baseNext =
                fullNext === null
                  ? undefined
                  : nextChars >= fullNext.length
                    ? fullNext
                    : `${safeSlice(fullNext, nextChars)}…`;
              const nextText =
                joinLeft(
                  baseNext,
                  omitted > 0 ? t("agents.check.reportLeft", { count: omitted }) : undefined,
                ) ?? null;
              return {
                mindId: mind.id,
                title,
                marked,
                unconfirmed: unconfirmed.slice(0, uCount),
                unreported: unreported.slice(0, rCount),
                ...(cCount > 0 && { changed: changed.slice(0, cCount) }),
                ...(rowsTold.length > 0 && { rowsNotGiven: rowsTold }),
                next: nextText,
                ...end,
              };
            };
            const nextMax = fullNext?.length ?? 0;
            const uKept = fitWhile(unconfirmed.length, (u) =>
              buildReported(u, 0, Math.min(nextMax, 2000)),
            ).count;
            const rKept = fitWhile(unreported.length, (r) =>
              buildReported(uKept, r, Math.min(nextMax, 2000)),
            ).count;
            const cKept = fitWhile(changed.length, (c) =>
              buildReported(uKept, rKept, Math.min(nextMax, 2000), c),
            ).count;
            return fitWhile(nextMax, (n) => buildReported(uKept, rKept, n, cKept)).result;
          };
          const baseReport = reportOf(lines);
          const { aside, notReadIds: checkNotReadIds } = besideCheck(pairing, mind);
          // A check asked for in chat hands its next page on here too, unless the report asks for
          // something else first. Sentences given no result, or one IncarnaMind couldn't confirm,
          // come first on it, named, so a model that left them out once doesn't again (#3948).
          const asksFirst =
            explainIn !== null ||
            (!isConversation && changed.length > 0) ||
            evidenceUnkept.some((each) => !each.ended);
          let shareRedo: Redo | undefined;
          let shareReportBase = baseReport;
          const withDraw = (part: DrawnPart): AgentReported => ({
            ...shareReportBase,
            next:
              joinLeft(
                isConversation ? part.facts : share ? sharedFacts(share, part, true) : undefined,
                part.redoLead,
                shareReportBase.next ?? undefined,
                isConversation ? undefined : t("agents.check.more"),
                part.references && t("agents.check.references"),
                part.sheetsNext !== undefined
                  ? t("agents.check.sheetsMore", { from: part.sheetsNext })
                  : undefined,
                ...(part.sheetNotes ?? []),
              ) ?? null,
            task: part.task,
            ...(part.how !== undefined && { how: part.how }),
            ...(part.frames && part.frames.length > 0 && { frames: part.frames }),
            sentences: part.sentences,
            ...citedNumbersIn(mind.id, part.sentences),
            ...(part.references && { references: part.references }),
            ...(part.passages !== undefined && { passages: part.passages }),
            left: part.left,
            ...(part.slides && { slides: part.slides }),
            ...(part.sheets && part.sheets.length > 0 && { sheets: part.sheets }),
            ...(part.sheetsNext !== undefined && { sheetsNext: part.sheetsNext }),
            ...aside,
          });
          let sent: JudgingRules | undefined;
          // Only the task held now draws more, not a report again on an earlier one (#3946).
          // Marks already landed: a search failure while drawing the next batch must never turn
          // this report into a refusal or count toward the repeat rule (#3961).
          let more: Awaited<ReturnType<typeof drawShared>> | null = null;
          let drawError: string | null = landed.value.settingsReadOnly
            ? t("error.mind.newerVersionEdit")
            : null;
          let drawReadOnly = landed.value.settingsReadOnly === true;
          const reportWriteCheck = isConversation && (hears?.writesTo?.(mind.id) ?? 0) > 0;
          if (
            !drawReadOnly &&
            share &&
            task === heldTasks.get(mind.id) &&
            (!isConversation || !asksFirst) &&
            !(grant?.kind === "check" && grant.stopped?.())
          ) {
            if (isConversation) conversationHeld.delete(mind.id);
            if (isConversation && (again || changedCites.length > 0 || unknownCites.length > 0)) {
              const shareEntry = share.tasks.get(task);
              const shareByNumber = shareEntry
                ? new Map(
                    shareEntry.numbers.flatMap((n, index) => {
                      const line = shareEntry.lines[index];
                      return line === undefined ? [] : [[n, line] as const];
                    }),
                  )
                : undefined;
              shareRedo = redoOf(shareByNumber, unreported, unconfirmed, workings, {
                changed: changedOf(changedCites),
                unknown: unknownCites,
              });
              if (shareRedo.why.size > 0) {
                deps.giveBack(task, share, new Set(shareRedo.why.keys()));
                shareReportBase = reportOf(linesOf(false));
              }
            }
            const { howOf, givenHow } = checkRulesCallbacks(rulesTracker, {
              mindId: mind.id,
              folderId: allDocumentsOfGrant(grant) ? null : mind.folderId,
              notRead: aside.notRead !== undefined,
              way: "handed",
              isConversation,
              withPassages: isConversation && rulesTracker.givenPassages(mind.id),
              onSent: (nextSent) => {
                sent = nextSent;
              },
            });
            try {
              more = await drawShared(
                pairing,
                mind.id,
                share,
                false,
                withDraw,
                (part) => drawnTask(mind, part, aside),
                howOf,
                false,
                (drawnTaskId) => {
                  if (grant?.kind === "check") grant.onShareTask?.(drawnTaskId);
                  else if (grant?.kind === "conversation")
                    hears?.onShareTask?.(mind.id, drawnTaskId);
                },
                isConversation
                  ? {
                      scopeMindId,
                      runKey: reportRunKey,
                      handed: true,
                      afterAlone: false,
                      ...(reportWriteCheck && { writeCheck: true }),
                      ...(only && { only: true, onlyNarrow: only.narrow }),
                      redo: shareRedo,
                      numbering: hears?.checkNumbering?.(mind.id),
                      ...(givenHow && { givenHow }),
                    }
                  : undefined,
              );
            } catch (error) {
              if (error instanceof StoppedCall) {
                if (grant?.kind !== "check" || marked === 0) throw error;
              } else if (error instanceof MindReadOnlyError) {
                drawError = readOnlyMessage(error);
                drawReadOnly = true;
              } else if (error instanceof AgentRefusedError) drawError = error.message;
              else {
                deps.reportError(error);
                drawError = t("agents.check.nextDrawFailed");
              }
            }
          }
          let page: DirectPage<AgentReported> | null = null;
          if (
            !drawReadOnly &&
            !share &&
            !isConversation &&
            !asksFirst &&
            morePending &&
            !againUntracked
          ) {
            const redo = again
              ? redoOf(byNumber, unreported, unconfirmed, workings, {
                  changed: changedOf(changedCites),
                  unknown: unknownCites,
                })
              : undefined;
            const redoReport = again ? reportOf(linesOf(false)) : baseReport;
            try {
              page = directPage(
                pairing,
                mind,
                moreAgainPending,
                scopeMindId,
                aside,
                reportRunKey,
                "handed",
                null,
                ({ mindId: _mindId, title: _title, ...given }, facts) => ({
                  ...redoReport,
                  ...given,
                  next: joinLeft(facts, redoReport.next ?? undefined) ?? null,
                }),
                redo,
              );
            } catch (error) {
              if (error instanceof StoppedCall) throw error;
              if (error instanceof MindReadOnlyError) {
                drawError = readOnlyMessage(error);
                drawReadOnly = true;
              } else if (error instanceof AgentRefusedError) {
                drawError = error.message;
              } else {
                deps.reportError(error);
                drawError = t("agents.check.nextPageFailed", { call: callFor(moreAgainPending) });
              }
            }
          }
          if (page?.kind === "alone") {
            throw new Error("A report's result never carries the rules alone.");
          }
          const drawProblem =
            drawError ??
            (more !== null && !more.ok ? notJudged(more.reason, mind, pairing).message : null);
          const next = more?.ok && more.value.sentences.length > 0 ? more.value : null;
          const drawnWaits = more?.ok === true && more.value.waits === true;
          if (
            share &&
            !next &&
            task === heldTasks.get(mind.id) &&
            (isConversation ? !asksFirst : !again)
          ) {
            heldTasks.delete(mind.id);
          }
          // What was left may all have been too long to give.
          const askedCheckHolds = deps.askedChecks.holds(pairing.id, mind.id);
          const shareHasMore =
            share !== undefined &&
            (next !== null ||
              drawnWaits ||
              drawProblem !== null ||
              share.left > 0 ||
              [...share.held.keys()].some(
                (line) => !share.landed.has(line) && !share.refused.has(line),
              ));
          const ended = share
            ? !shareHasMore
            : !againUntracked && (!morePending || page?.kind === "none");
          const checkEnds =
            !drawReadOnly &&
            (isConversation
              ? !asksFirst && ended
              : !again && changed.length === 0 && explainIn === null && ended);
          const checkStopsReadOnly = drawReadOnly;
          let finalizedUnkept = 0;
          if (checkStopsReadOnly) {
            conversationHeld.delete(mind.id);
            stopNewerVersionCheck(pairing.id, mind.id, { directCheck: held });
          } else if (checkEnds) {
            conversationHeld.delete(mind.id);
            conversationHeld.keepOnly(mind.id);
            const unkept =
              grant?.kind === "check"
                ? 0
                : (deps.finalizeUnkept?.(mind.id, share, reportRunKey, only?.narrow) ?? 0);
            finalizedUnkept = unkept;
            checkRuns.delete(mind.id);
            // An ended check stays known, for a report of it heard late.
            if (trackedAgain) trackedAgain.done = true;
            if (held) held.ended = true;
            deps.askedChecks.end(pairing.id, mind.id, unkept > 0 ? { unkept } : undefined);
          } else if (!share) {
            checkRuns.set(mind.id, { scope: reportRunKey, going: true });
          }
          // The AI tells the User the check's results, and its own count of what it reported has
          // been wrong: it is given the page's. A check run answers no one, and a report on a Note
          // with nothing left was given the page's counts by check_mind_yourself already.
          const reached =
            checkEnds && task !== NOTHING_LEFT_TASK && grant?.kind !== "check"
              ? await reachedRecord(mind.id)
              : undefined;
          const end = reached && checkEnd(reached.record, reached.chosenCovered);
          // A model that lost its context told the User its earlier pages' results were in doubt, from
          // the last result alone, which its reply is written after (#3948).
          const pagesGiven = share
            ? [...share.tasks.values()].filter((entry) => entry.numbers.length > 0).length
            : deps.fileCheckTarget?.(mind.id)
              ? [...(held?.tasks.values() ?? [])].filter((numbers) => numbers.size > 0).length
              : [...(held?.resultTasks ?? [])].filter((id) => held?.tasks.has(id)).length;
          const standsLine = pagesGiven > 1 ? [t("agents.check.countedStands")] : [];
          // What the User checked against Documents this AI can't read counts as not checked here,
          // though their page shows its result (#3465): the line says so, so no count is contradicted.
          const unseen = reached
            ? reached.record.sentences.filter((item) =>
                isMarkScopeBeyondReach(
                  item.scope,
                  item.userLibrary === true,
                  reached.chosenCovered,
                ),
              ).length
            : 0;
          const countedLine =
            unseen === 0
              ? t("agents.check.counted")
              : t(
                  unseen === 1
                    ? "agents.check.countedUnseen.one"
                    : "agents.check.countedUnseen.other",
                  { count: unseen },
                );
          // Marks already landed for a background check must not turn into a refusal if another
          // worker stops the check (e.g. disk full) while the next batch is being drawn.
          if (grant?.kind !== "check" || marked === 0) notStopped(hears);
          const endedUnkept = evidenceUnkept.filter((each) => each.ended).length;
          const shown = page?.kind === "page" ? page : null;
          // Rules drawn for sentences that all turned out too long, or left to the next call, were
          // never given.
          const given = shown ? shown.sent : next ? sent : undefined;
          const drawnTooLongCount = more?.ok ? (more.value.tooLongCount ?? 0) : 0;
          const drawnTooLong =
            !next && drawnTooLongCount > 0
              ? t(
                  drawnTooLongCount === 1
                    ? "agents.check.sentenceTooLong.one"
                    : "agents.check.sentenceTooLong.other",
                  { count: drawnTooLongCount },
                )
              : undefined;
          const marksTooLong =
            page?.kind === "waits" || page?.kind === "none" ? page.tooLongNotice : drawnTooLong;
          const after = marksTooLong !== undefined ? [...lines, marksTooLong] : lines;
          const omittedScope = end
            ? omittedChosenNotices(deps.chosenScopeOmitted?.(mind.id), t, false)
            : [];
          const packedNext =
            !end && next && share
              ? packDrawn(mind.id, pairing.id, next, share.left, withDraw)
              : null;
          if (packedNext && isConversation && share && next) {
            if (only) conversationHeld.setOnlyScope(next.task, only);
            if (!reportWriteCheck) {
              const cached = conversationHeld.taskFromReported(packedNext, next.how ?? RULES_GIVEN);
              if (cached) {
                conversationHeld.set(mind.id, {
                  share,
                  task: next.task,
                  result: cached,
                  ...(next.sheets &&
                    next.sheets.length > 0 && { sheetsKey: JSON.stringify(next.sheets) }),
                });
              }
            }
          }
          const result = end
            ? reportOf([...after, countedLine, ...standsLine, ...omittedScope], end)
            : packedNext
              ? packedNext
              : shown
                ? shown.result
                : drawProblem !== null
                  ? reportOf([...after, drawProblem])
                  : drawnWaits || page?.kind === "waits"
                    ? reportOf([
                        ...after,
                        t("agents.check.nextOnCall", {
                          call: callFor(!share && moreAgainPending),
                        }),
                      ])
                    : marksTooLong !== undefined
                      ? reportOf(after)
                      : baseReport;
          const nothingAsked =
            share !== undefined &&
            result === baseReport &&
            result.next === null &&
            rowsTold.length === 0;
          const reportDisclosed = [...changedDocIds, ...(next || shown ? checkNotReadIds : [])];
          return {
            result,
            rules: {
              mindId: mind.id,
              sent: given,
              ...((checkEnds || checkStopsReadOnly) && { ended: true }),
            },
            count: Math.max(0, marked - endedUnkept),
            documentIds: [
              ...new Set([
                ...[...resolvedCites.values()].flatMap((each) =>
                  each.kind === "found" ? [each.citation.documentId] : [],
                ),
                ...worked,
                ...(next?.passages?.map((each) => each.documentId) ?? []),
              ]),
            ],
            ...(reportDisclosed.length > 0 && { disclosedDocumentIds: reportDisclosed }),
            checkReport: buildCheckReportUsage({
              mindId: mind.id,
              verdicts: [
                ...(landed.value.verdicts ?? []),
                ...(more?.ok ? (more.value.tooLongVerdicts ?? []) : []),
              ],
              finished: grant?.kind !== "check" && checkEnds,
              stoppedReadOnly: checkStopsReadOnly,
              unkept: finalizedUnkept,
              evidenceUnkept,
            }),
            usageMeta: { mindId: mind.id, askedCheckHolds },
            ...(nothingAsked && { nothingAsked }),
          };
        },
      );
      return call("report_check", known ? mindName(known) : "", effects, run);
    },

    runAnalysis: analysisMod.runAnalysis,

    publishCanvas: async (input) => fitResult(tellCanvas(await canvasTools.publishCanvas(input))),

    readCanvas: async (input) => fitResult(await canvasTools.readCanvas(input)),

    updateCanvas: async (input) => fitResult(tellCanvas(await canvasTools.updateCanvas(input))),

    handOverFile: handedToolMod.handOverFile,

    saveAsWord: wordToolMod.saveAsWord,

    readDeck: async (input) => fitResult(await deckEditTools.readDeck(input)),

    proposeDeckChanges: async (input) => fitResult(await deckEditTools.proposeDeckChanges(input)),

    readRequest(input) {
      const hasContinuation = input?.requestId !== undefined || input?.from !== undefined;
      const requestIdArg = typeof input?.requestId === "string" ? input.requestId.trim() : "";
      const fromArg = input?.from;
      const listed = new Map(deps.minds().map((mind) => [mind.id, mind]));
      const minds = {
        get: (mindId: string) => listed.get(mindId) ?? deps.fileCheckTarget?.(mindId),
      };
      const titleOf = (mindId: string) => {
        const mind = minds.get(mindId);
        return mind ? mindName(mind) || t("mind.untitled") : "";
      };
      const leftFor = (count: number, requestId: string, nextFrom: number) =>
        t("agents.request.left", { count, requestId, from: nextFrom });
      const hasNamedTargets = (named: RequestNamed | null): named is RequestNamed =>
        named !== null &&
        (named.open.length > 0 || named.folders.length > 0 || named.documents.length > 0);
      const verifyRequestReach = (
        pairing: AdmittedPairing,
        req: KeptRequest,
        markMissingRead: boolean,
      ): Looking | null => {
        if (req.mindId !== null) {
          const mind = minds.get(req.mindId);
          if (!mind) {
            if (markMissingRead) deps.requests.markRead(req.id);
            throw new AgentRefusedError("not-found", t("agents.problem.requestNoteDeleted"));
          }
          if (!reaches(pairing, mind)) {
            throw new AgentRefusedError("outside-scope", t("agents.problem.requestOutOfReach"));
          }
        }
        const looking = hasNamedTargets(req.named) ? lookingNow(pairing, req.named) : null;
        const [first] = [
          ...(looking?.open ?? []),
          ...(looking?.documents ?? []),
          ...(looking?.folders ?? []),
        ];
        if (looking !== null && req.mindId === null && !first) {
          if (markMissingRead) deps.requests.markRead(req.id);
          throw new AgentRefusedError("not-found", t("agents.problem.requestNoteDeleted"));
        }
        return looking;
      };
      const rebuildRemainder = (fullText: string, paged: RequestPaged): string => {
        const sliceOf = (range?: [number, number]) =>
          range ? fullText.slice(range[0], range[1]) : "";
        const openOmitted = paged.open
          ? t(
              paged.open.count === 1
                ? "agents.ask.request.document"
                : "agents.ask.request.documents",
              { documents: sliceOf(paged.open.range) },
            )
          : "";
        const scopeOmitted = paged.scope
          ? t(
              paged.scope.forRequest
                ? "agents.ask.request.scopeForRequest"
                : "agents.ask.request.scope",
              { items: sliceOf(paged.scope.range) },
            )
          : "";
        return [
          sliceOf(paged.rules),
          sliceOf(paged.inst),
          openOmitted,
          scopeOmitted,
          sliceOf(paged.sel),
        ]
          .filter((part) => part !== "")
          .join("\n\n");
      };
      const requestTitleOf = (req: KeptRequest, looking: Looking | null): string => {
        const rawTitle = req.mindId !== null ? titleOf(req.mindId) : (looking?.open[0]?.name ?? "");
        return rawTitle.length > MAX_SHOWN_NAME ||
          !resultFits({ mindId: req.mindId, title: rawTitle, request: "" })
          ? fitWhile(Math.min(rawTitle.length, MAX_SHOWN_NAME), (chars) => ({
              mindId: req.mindId,
              title: chars < rawTitle.length ? `${safeSlice(rawTitle, chars)}…` : rawTitle,
              request: "",
            })).result.title
          : rawTitle;
      };
      const gateRequestedSentences =
        (req: KeptRequest, pairing: AdmittedPairing) =>
        (sentences: readonly RequestFixQuote["sentence"][]) =>
          deps.sentenceGateFor?.(pairing.id, req.mindId ?? "", sentences) ??
          sentences.map((sentence) => {
            if (!sentence.quote || deps.allowFixQuote?.(pairing.id, req.mindId ?? "", sentence))
              return sentence;
            const { quote: _quote, ...rest } = sentence;
            return rest;
          });
      const redactFixText = (
        req: KeptRequest,
        pairing: AdmittedPairing,
        raw: string,
      ): { text: string; remaining: RequestFixQuote[] } => {
        if (req.mindId === null || (!deps.sentenceGateFor && !deps.allowFixQuote))
          return { text: raw, remaining: req.named?.fixQuotes ?? [] };
        return gateFixText(req, raw, gateRequestedSentences(req, pairing));
      };
      const redactFixSlice = (
        req: KeptRequest,
        pairing: AdmittedPairing,
        raw: string,
      ): ((from: number, to: number) => string) => {
        if (req.mindId === null || (!deps.sentenceGateFor && !deps.allowFixQuote))
          return (from, to) => raw.slice(from, to);
        return createFixSliceGate(req, raw, gateRequestedSentences(req, pairing));
      };
      const requestDisclosures = (req: KeptRequest, looking: Looking | null) => {
        const ids = [
          ...new Set([
            ...(looking?.open.map((doc) => doc.id) ?? []),
            ...(looking?.documents.map((doc) => doc.id) ?? []),
            ...(req.named?.open ?? []),
            ...(req.named?.documents ?? []),
          ]),
        ];
        return {
          ...(ids.length > 0 && { disclosedDocumentIds: ids }),
          // A check-fix request embeds earlier check reasons in its text whose backing Documents aren't carried here.
          ...(req.sentences.length > 0 && { readsUnknown: true }),
        };
      };
      if (hasContinuation) {
        const stored =
          requestIdArg !== ""
            ? deps.requests.byId
              ? deps.requests.byId(pairingId, requestIdArg)
              : (deps.requests.ofPairing(pairingId).find((each) => each.id === requestIdArg) ??
                null)
            : null;
        const effects: Effect[] = stored?.mindId
          ? [{ action: "read", scope: { kind: "mind", mindId: stored.mindId } }]
          : [];
        const storedSummary = stored?.mindId ? clipLabel(titleOf(stored.mindId)) : "";
        return call("read_request", storedSummary, effects, (pairing) => {
          const paged = stored?.readAt !== null ? stored?.named?.paged : undefined;
          if (!stored || !paged) {
            throw new AgentRefusedError("invalid", t("agents.request.fromUnknown"));
          }
          const looking = verifyRequestReach(pairing, stored, false);
          const disclosures = requestDisclosures(stored, looking);
          const remainder = rebuildRemainder(stored.text, paged);
          if (
            typeof fromArg !== "number" ||
            !Number.isInteger(fromArg) ||
            fromArg < paged.baseOffset ||
            fromArg >= paged.baseOffset + remainder.length
          ) {
            throw new AgentRefusedError("invalid", t("agents.request.fromUnknown"));
          }
          const title = requestTitleOf(stored, looking);
          const rel = fromArg - paged.baseOffset;
          const gatedSlice =
            paged.rules && (stored.named?.fixQuotes?.length ?? 0) > 0
              ? redactFixSlice(stored, pairing, stored.text)
              : null;
          const sliceTail = (chars: number): string => {
            if (gatedSlice && paged.rules) {
              const rulesLength = paged.rules[1] - paged.rules[0];
              const end = rel + chars;
              const rules =
                rel < rulesLength
                  ? gatedSlice(paged.rules[0] + rel, paged.rules[0] + Math.min(end, rulesLength))
                  : "";
              return rules + remainder.slice(Math.max(rel, rulesLength), end);
            }
            return safeSlice(remainder.slice(rel), chars);
          };
          const rawTail = remainder.slice(rel);
          const tail = sliceTail(rawTail.length);
          const wholePage: AgentReadRequest = {
            mindId: stored.mindId,
            title,
            request: tail,
          };
          if (resultFits(wholePage)) {
            return {
              result: wholePage,
              count: 1,
              documentIds: [],
              ...disclosures,
              summary: title,
              usageMeta: { isContinuation: true },
            };
          }
          const page = fitWhile(rawTail.length, (chars): AgentReadRequest => {
            const rawSlice = safeSlice(rawTail, chars);
            const slice = sliceTail(rawSlice.length);
            const omitted = rawTail.length - rawSlice.length;
            const nextFrom = fromArg + rawSlice.length;
            return {
              mindId: stored.mindId,
              title,
              request: slice,
              ...(omitted > 0 && {
                requestId: requestIdArg,
                nextFrom,
                left: leftFor(omitted, requestIdArg, nextFrom),
              }),
            };
          }).result;
          return {
            result: page,
            count: 1,
            documentIds: [],
            ...disclosures,
            summary: title,
            usageMeta: { isContinuation: true },
          };
        });
      }
      const named = typeof input?.note === "string" ? comparableName(input.note) : "";
      // The Note the User's line names, when the agent passes it on: by the name the line gave it,
      // else by its name now. A request about it that was read already is never made up for by
      // another Note's, which waits for its own line.
      const kept = deps.requests.ofPairing(pairingId);
      const given = kept.filter((each) => comparableName(each.title) === named);
      const about =
        given.length > 0
          ? given
          : kept.filter(
              (each) => each.mindId !== null && comparableName(titleOf(each.mindId)) === named,
            );
      const chosen = (named !== "" && about.length > 0 ? about : kept).find(
        (each) => each.readAt === null,
      );
      const effects: Effect[] = chosen?.mindId
        ? [{ action: "read", scope: { kind: "mind", mindId: chosen.mindId } }]
        : [];
      // Nothing waiting is a look that found nothing, not a failure of the agent's call (#3533):
      // its activity line says it looked, as it always did.
      const none = {
        result: { mindId: null, title: "", request: t("agents.request.none") },
        count: 0,
        documentIds: [],
      };
      // What a request about no Note names is not said until it is read: only then are its
      // Documents and Folders known to be the agent's to read, and named as they are by then.
      const summary = chosen?.mindId ? clipLabel(titleOf(chosen.mindId)) : "";
      return call<AgentReadRequest>("read_request", summary, effects, (pairing) => {
        if (!chosen) return none;
        const looking = verifyRequestReach(pairing, chosen, true);
        const { openItems, scopeItems } = looking
          ? lookingParts(looking, t)
          : { openItems: [], scopeItems: [] };
        const selStart =
          chosen.named?.selectionStart !== undefined
            ? Math.min(chosen.text.length, chosen.named.selectionStart)
            : null;
        const instStart =
          chosen.named?.instructionStart !== undefined
            ? Math.min(selStart ?? chosen.text.length, chosen.named.instructionStart)
            : null;
        const forRequest = instStart !== null;
        // Order (#3941): 1) fixed rules, 2) User's task/instruction, 3) open Docs & "Look only in"
        // before scope items, 4) selection or shape text.
        let rules = "";
        let instruction = "";
        let selLead = "";
        let selBody = "";
        const fixRedacted =
          instStart === null && selStart === null
            ? redactFixText(chosen, pairing, chosen.text)
            : null;
        if (instStart !== null) {
          rules = chosen.text.slice(0, instStart).trimEnd();
          instruction = chosen.text.slice(instStart, selStart ?? chosen.text.length).trim();
          selBody = selStart !== null ? chosen.text.slice(selStart).trim() : "";
        } else if (selStart !== null) {
          const head = chosen.text.slice(0, selStart).trimEnd();
          if (chosen.mindId !== null) {
            const leadAt = head.lastIndexOf("\n\n");
            if (leadAt !== -1) {
              rules = head.slice(0, leadAt).trimEnd();
              selLead = head.slice(leadAt + 2).trim();
            } else {
              rules = head;
            }
          } else {
            rules = head;
          }
          selBody = chosen.text.slice(selStart);
        } else {
          rules = fixRedacted ? fixRedacted.text : chosen.text;
        }
        const openFull =
          openItems.length > 0
            ? t(
                openItems.length === 1
                  ? "agents.ask.request.document"
                  : "agents.ask.request.documents",
                { documents: openItems.join("; ") },
              )
            : "";
        const scopeFull =
          scopeItems.length > 0
            ? t(forRequest ? "agents.ask.request.scopeForRequest" : "agents.ask.request.scope", {
                items: scopeItems.join("; "),
              })
            : "";
        const selFull = [selLead, selBody].filter((part) => part !== "").join("\n\n");
        const assembledParts: string[] = [];
        let assembledLen = 0;
        const pushPart = (value: string): [number, number] | null => {
          if (value === "") return null;
          if (assembledParts.length > 0) {
            assembledParts.push("\n\n");
            assembledLen += 2;
          }
          const start = assembledLen;
          assembledParts.push(value);
          assembledLen += value.length;
          return [start, assembledLen];
        };
        const rulesRange = pushPart(rules);
        const instRange = pushPart(instruction);
        const openRange = pushPart(openFull);
        const scopeRange = pushPart(scopeFull);
        const selRange = pushPart(selFull);
        const fullRequest = assembledParts.join("");
        const title = requestTitleOf(chosen, looking);
        const wholeResult: AgentReadRequest = {
          mindId: chosen.mindId,
          title,
          request: fullRequest,
        };
        const askedCheckHolds =
          chosen.mindId !== null && deps.askedChecks.holds(pairing.id, chosen.mindId);
        const fixAskMindId = chosen.sentences.length > 0 ? chosen.mindId : null;
        const baseNamed: RequestNamed | null =
          fixRedacted !== null && (chosen.named || fixRedacted.remaining.length > 0)
            ? (() => {
                const { fixQuotes: _dropped, ...restNamed } = chosen.named ?? {
                  open: [],
                  folders: [],
                  documents: [],
                };
                return {
                  ...restNamed,
                  ...(fixRedacted.remaining.length > 0 && { fixQuotes: fixRedacted.remaining }),
                };
              })()
            : chosen.named;
        const deliver = (
          result: AgentReadRequest,
          namedForMark: RequestNamed | null | undefined,
        ) => ({
          result,
          count: 1,
          documentIds: [],
          ...requestDisclosures(chosen, looking),
          requestId: chosen.id,
          summary: title,
          usageMeta: { ...(askedCheckHolds && { askedCheckHolds: true }), fixAskMindId },
          commit: () => {
            if (!deps.requests.markRead(chosen.id, fullRequest, namedForMark)) return none.result;
            requestRead(chosen, selBody);
            return undefined;
          },
        });
        if (resultFits(wholeResult)) {
          return deliver(wholeResult, fixRedacted !== null ? baseNamed : undefined);
        }
        const placeholder = Math.max(999_999, fullRequest.length);
        const scopeHow = (nextFrom: number) =>
          t("agents.request.scopeMore", { requestId: chosen.id, from: nextFrom });
        const formatOpen = (keptCount: number) => {
          if (openItems.length === 0 || keptCount <= 0) return "";
          if (keptCount >= openItems.length) return openFull;
          return t("agents.ask.request.documentsPartial", {
            documents: openItems.slice(0, keptCount).join("; "),
            count: openItems.length - keptCount,
          });
        };
        const scopeCountOnlyKey = () => {
          const isSingleDoc = scopeItems.length === 1 && (looking?.documents.length ?? 0) === 1;
          const isSingleFolder = scopeItems.length === 1 && (looking?.folders.length ?? 0) === 1;
          if (forRequest) {
            return isSingleDoc
              ? "agents.ask.request.scopeForRequestCountOnly.document"
              : isSingleFolder
                ? "agents.ask.request.scopeForRequestCountOnly.folder"
                : "agents.ask.request.scopeForRequestCountOnly.other";
          }
          return isSingleDoc
            ? "agents.ask.request.scopeCountOnly.document"
            : isSingleFolder
              ? "agents.ask.request.scopeCountOnly.folder"
              : "agents.ask.request.scopeCountOnly.other";
        };
        const formatScope = (keptCount: number, nextFrom: number) => {
          if (scopeItems.length === 0) return "";
          if (keptCount >= scopeItems.length) return scopeFull;
          if (keptCount > 0) {
            return t(
              forRequest
                ? "agents.ask.request.scopeForRequestPartial"
                : "agents.ask.request.scopePartial",
              {
                items: scopeItems.slice(0, keptCount).join("; "),
                count: scopeItems.length - keptCount,
                how: scopeHow(nextFrom),
              },
            );
          }
          return t(scopeCountOnlyKey(), {
            count: scopeItems.length,
            how: scopeHow(nextFrom),
          });
        };
        const assemblePart1 = (parts: {
          rulesText: string;
          instText: string;
          openCount: number;
          scopeCount: number;
          selText: string;
          nextFrom: number;
          remChars: number;
        }): AgentReadRequest => {
          const textOut = [
            parts.rulesText,
            parts.instText,
            formatOpen(parts.openCount),
            formatScope(parts.scopeCount, parts.nextFrom),
            parts.selText,
          ]
            .filter((part) => part !== "")
            .join("\n\n");
          return {
            mindId: chosen.mindId,
            title,
            request: textOut,
            ...(parts.remChars > 0 && {
              requestId: chosen.id,
              nextFrom: parts.nextFrom,
              left: leftFor(parts.remChars, chosen.id, parts.nextFrom),
            }),
          };
        };
        const withRulesOnly = assemblePart1({
          rulesText: rules,
          instText: "",
          openCount: 0,
          scopeCount: 0,
          selText: "",
          nextFrom: placeholder,
          remChars: placeholder,
        });
        let rulesShown = rules;
        let rulesOmitted = "";
        let instShown = "";
        let instOmitted = instruction;
        let openKept = 0;
        let scopeKept = 0;
        let selShown = "";
        let selOmitted = selFull;

        if (!resultFits(withRulesOnly)) {
          // Even the opening text alone exceeds the bound: keep as much as fits and page the rest.
          const fit = fitWhile(rules.length, (chars) =>
            assemblePart1({
              rulesText: safeSlice(rules, chars),
              instText: "",
              openCount: 0,
              scopeCount: 0,
              selText: "",
              nextFrom: placeholder,
              remChars: placeholder,
            }),
          );
          rulesShown = safeSlice(rules, fit.count);
          rulesOmitted = rules.slice(rulesShown.length);
        } else {
          // 1. Rules stay whole. Next: fit the User's instruction (paged if longer than the bound).
          const instWholeFits =
            instruction === "" ||
            resultFits(
              assemblePart1({
                rulesText: rules,
                instText: instruction,
                openCount: 0,
                scopeCount: 0,
                selText: "",
                nextFrom: placeholder,
                remChars: placeholder,
              }),
            );
          if (!instWholeFits) {
            const fit = fitWhile(instruction.length, (chars) =>
              assemblePart1({
                rulesText: rules,
                instText: safeSlice(instruction, chars),
                openCount: 0,
                scopeCount: 0,
                selText: "",
                nextFrom: placeholder,
                remChars: placeholder,
              }),
            );
            instShown = safeSlice(instruction, fit.count);
            instOmitted = instruction.slice(instShown.length);
          } else {
            instShown = instruction;
            instOmitted = "";
            // 2. Rules + instruction fit whole. Keep a short selection/shape text intact while
            // trimming oversized scope lists first so a short selection is never cut to 0 (#3941).
            const keepSelWhole =
              selFull !== "" &&
              resultFits(
                assemblePart1({
                  rulesText: rules,
                  instText: instruction,
                  openCount: 0,
                  scopeCount: Math.min(scopeItems.length, 1),
                  selText: selFull,
                  nextFrom: placeholder,
                  remChars: placeholder,
                }),
              );
            if (keepSelWhole) {
              selShown = selFull;
              selOmitted = "";
              openKept = fitWhile(openItems.length, (n) =>
                assemblePart1({
                  rulesText: rules,
                  instText: instruction,
                  openCount: n,
                  scopeCount: Math.min(scopeItems.length, 1),
                  selText: selFull,
                  nextFrom: placeholder,
                  remChars: placeholder,
                }),
              ).count;
              scopeKept = fitWhile(scopeItems.length, (n) =>
                assemblePart1({
                  rulesText: rules,
                  instText: instruction,
                  openCount: openKept,
                  scopeCount: n,
                  selText: selFull,
                  nextFrom: placeholder,
                  remChars: placeholder,
                }),
              ).count;
            } else {
              // Either no selection, or a long selection that must itself be paged.
              const allScopeFitsWithLead =
                selFull === ""
                  ? false
                  : resultFits(
                      assemblePart1({
                        rulesText: rules,
                        instText: instruction,
                        openCount: openItems.length,
                        scopeCount: scopeItems.length,
                        selText: [selLead, safeSlice(selBody, Math.min(selBody.length, 200))]
                          .filter(Boolean)
                          .join("\n\n"),
                        nextFrom: placeholder,
                        remChars: placeholder,
                      }),
                    );
              if (allScopeFitsWithLead) {
                openKept = openItems.length;
                scopeKept = scopeItems.length;
              } else {
                const reserveSel =
                  selBody === ""
                    ? ""
                    : [selLead, safeSlice(selBody, Math.min(selBody.length, 2_000))]
                        .filter(Boolean)
                        .join("\n\n");
                openKept = fitWhile(openItems.length, (n) =>
                  assemblePart1({
                    rulesText: rules,
                    instText: instruction,
                    openCount: n,
                    scopeCount: 0,
                    selText: reserveSel,
                    nextFrom: placeholder,
                    remChars: placeholder,
                  }),
                ).count;
                scopeKept = fitWhile(scopeItems.length, (n) =>
                  assemblePart1({
                    rulesText: rules,
                    instText: instruction,
                    openCount: openKept,
                    scopeCount: n,
                    selText: reserveSel,
                    nextFrom: placeholder,
                    remChars: placeholder,
                  }),
                ).count;
              }
              if (selBody !== "") {
                const leadFits =
                  selLead === "" ||
                  resultFits(
                    assemblePart1({
                      rulesText: rules,
                      instText: instruction,
                      openCount: openKept,
                      scopeCount: scopeKept,
                      selText: selLead,
                      nextFrom: placeholder,
                      remChars: placeholder,
                    }),
                  );
                if (!leadFits) {
                  selShown = "";
                  selOmitted = selFull;
                } else {
                  const fitSel = fitWhile(selBody.length, (chars) =>
                    assemblePart1({
                      rulesText: rules,
                      instText: instruction,
                      openCount: openKept,
                      scopeCount: scopeKept,
                      selText: [selLead, safeSlice(selBody, chars)].filter(Boolean).join("\n\n"),
                      nextFrom: placeholder,
                      remChars: placeholder,
                    }),
                  );
                  const slice = safeSlice(selBody, fitSel.count);
                  selShown = [selLead, slice].filter(Boolean).join("\n\n");
                  selOmitted = selBody.slice(slice.length);
                }
              } else {
                selShown = "";
                selOmitted = "";
              }
            }
          }
        }
        const openTail = openKept < openItems.length ? openItems.slice(openKept).join("; ") : "";
        const scopeTail =
          scopeKept < scopeItems.length ? scopeItems.slice(scopeKept).join("; ") : "";
        const openTailAt = openTail !== "" && openRange ? openFull.lastIndexOf(openTail) : -1;
        const scopeTailAt = scopeTail !== "" && scopeRange ? scopeFull.lastIndexOf(scopeTail) : -1;
        const pagedCoords = (baseOffset: number): RequestPaged => ({
          baseOffset,
          ...(rulesOmitted !== "" &&
            rulesRange && {
              rules: [rulesRange[0] + rulesShown.length, rulesRange[1]] as [number, number],
            }),
          ...(instOmitted !== "" &&
            instRange && {
              inst: [instRange[0] + instShown.length, instRange[1]] as [number, number],
            }),
          ...(openTail !== "" &&
            openRange &&
            openTailAt >= 0 && {
              open: {
                range: [openRange[0] + openTailAt, openRange[0] + openTailAt + openTail.length] as [
                  number,
                  number,
                ],
                count: openItems.length - openKept,
              },
            }),
          ...(scopeTail !== "" &&
            scopeRange &&
            scopeTailAt >= 0 && {
              scope: {
                range: [
                  scopeRange[0] + scopeTailAt,
                  scopeRange[0] + scopeTailAt + scopeTail.length,
                ] as [number, number],
                count: scopeItems.length - scopeKept,
                ...(forRequest && { forRequest: true }),
              },
            }),
          ...(selOmitted !== "" &&
            selRange && {
              sel: [selRange[1] - selOmitted.length, selRange[1]] as [number, number],
            }),
        });
        const previewCoords = pagedCoords(1);
        const remainder = rebuildRemainder(fullRequest, previewCoords);
        const preview = assemblePart1({
          rulesText: rulesShown,
          instText: instShown,
          openCount: openKept,
          scopeCount: scopeKept,
          selText: selShown,
          nextFrom: placeholder,
          remChars: remainder.length,
        });
        const baseOffset = Math.max(1, preview.request.length);
        const result = assemblePart1({
          rulesText: rulesShown,
          instText: instShown,
          openCount: openKept,
          scopeCount: scopeKept,
          selText: selShown,
          nextFrom: baseOffset,
          remChars: remainder.length,
        });
        const updatedNamed: RequestNamed | null =
          remainder.length > 0
            ? {
                ...(baseNamed ?? { open: [], folders: [], documents: [] }),
                paged: pagedCoords(baseOffset),
              }
            : baseNamed;
        return deliver(result, updatedNamed);
      });
    },
  };
}
