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
 * sentence, so an agent can cite without a second call. `ask` runs
 * IncarnaMind's own Answer on the User's chat model and returns it with its
 * Citations as tokens. Every call is recorded for the pairing's activity list.
 */

import { createHash, randomUUID } from "node:crypto";
import * as Y from "yjs";
import { ownTextLength, turnWaits, waitsForUser } from "../../shared/askedChanges";
import type { NodeJSON } from "../../shared/blockJson";
import { type ProposalSummary, summarizeProposalChanges } from "../../shared/changeSummary";
import {
  citedLocation,
  type LiveDocument,
  liveDocumentOf,
  withShownName,
} from "../../shared/citations";
import { CHANGE_CHARS, givenChange } from "../../shared/claimChange";
import type { PartVerdictWord } from "../../shared/claimReason";
import { formatFullDateTime } from "../../shared/dates";
import { MAX_DOCUMENT_NAME_LENGTH } from "../../shared/documentNames";
import { gap, unitsOf } from "../../shared/i18n/join";
import type { MessageKey, MessageParams } from "../../shared/i18n/types";
import {
  isLibraryDocumentId,
  LIBRARY_FACTS,
  libraryRow,
  sourceWords,
} from "../../shared/libraryFacts";
import { isListedMind } from "../../shared/listedMinds";
import { mindName } from "../../shared/naming";
import type { CheckRow } from "../../shared/noteHealth";
import { summarizeNoteRead } from "../../shared/noteRead";
import { noteWriterOf, recordNoteWriter } from "../../shared/noteWriter";
import {
  addsOnly,
  aiUseOfAccepted,
  type ChangeKind,
  changeKinds,
  countChanged,
  decideProposals,
  decisionsOn,
  NODE_CHARACTER,
  outOfDateProposals,
  pendingProposals,
  proposalRequestOf,
  recordProposalRequest,
  resolveProposals,
  waitingChanges,
} from "../../shared/proposals";
import { shownSpeaker } from "../../shared/speakers";
import { setTextOrigin } from "../../shared/textOrigins";
import type { AnalysisRuntime, NamedFile, OpenNoteEditor, Pictures } from "../adapters";
import type { OutsideAnswer } from "../answers";
import type {
  ChangeNotKept,
  CheckDraw,
  CheckNumbering,
  CheckShare,
  CheckTask,
  Judged,
  JudgedSentence,
  LandedCheck,
  NotJudgedReason,
  SheetDeliveryRecord,
  SheetDeliveryStore,
} from "../answers/checks/judgedOutside";
import { NOTHING_LEFT_TASK } from "../answers/checks/judgedOutside";
import type { MindCheckUsage, NotAskedReason, OutsideCheck } from "../answers/checks/mindCheck";
import type { AnswerDocuments } from "../answers/citations";
import type { Citing } from "../answers/citing";
import { matchingTerms } from "../answers/citing";
import { estimateTokens, tokenParts, tokensOfParts } from "../answers/context";
import { saidBetween, withCueMarks } from "../answers/cueMarks";
import { repeatedLength, withoutOverlap } from "../answers/documentText";
import {
  type AgentActivity,
  type AgentCitationShown,
  type AgentHandedFileInfo,
  type AgentNoteChange,
  type AgentOpened,
  type AgentSavedFile,
  type AgentToolName,
  ALL_SHARED_ID,
  type AskedSentence,
  BLOCK_ID_ATTRIBUTE,
  CITATION_NODE,
  type Citation,
  type CitationLocation,
  type CitationRecheck,
  type ClaimChange,
  type DocumentStatus,
  type Effect,
  GENERATED_MARK,
  type HandedFile,
  type LibrarySource,
  MIND_CONTENT_FIELD,
  type Mind,
  NOT_IN_A_FOLDER_ID,
  NOTE_TAB_NODE,
  type NoteCitation,
  type NoteReadBatch,
  type RecordAiUseInput,
} from "../api";
import type { CheckRecord } from "../checkRecord";
import { plainText } from "../conversations/search";
import type { CitationSource } from "../documents";
import { keywordTerms } from "../documents/keywords";
import { MAX_NAMED_PARTIAL, notReadSummary } from "../documents/notRead";
import type { SearchPage, WindowedPassage } from "../documents/search";
import type { SearchToolParameters } from "../documents/searchTool";
import { isRecord } from "../errors";
import type { WordMade, WordSaved, WordSource } from "../exports/agentWordFiles";
import type { Language } from "../language";
import { type LibraryLists, libraryVersion } from "../library/lists";
import type { NoteTranscript } from "../meetings/oneItem";
import { isKnownKind } from "../mindAccess";
import type { Footnote } from "../mindText";
import { insertBlocks } from "../noteAdding";
import type { CheckReportUsage, CheckVerdictEntry, OutsideCallInfo } from "../ownAiUsage";
import { callMarkupIn } from "../tools/callMarkup";
import type { AiRequestPlace } from "../usageEvents";
import { type Looking, lookingParts } from "./ask";
import {
  type AskedChecks,
  type CallHears,
  type CallStarting,
  type CheckRefusalCause,
  type ConversationRun,
  type RunGrant,
  replyTurnIdOf,
  type SelectedInBlock,
} from "./askedChecks";
import {
  type AgentCanvasListed,
  type AgentCanvasPublished,
  type AgentCanvasText,
  type CanvasesInput,
  type CanvasToolDeps,
  canvasReached,
  createCanvasTools,
} from "./canvases";
import {
  extractNearMalformedInner,
  formatNearCitationAdvice,
  formatOutOfRangeSentenceAdvice,
  matchCitationParagraphs,
  type NearCitationCandidate,
} from "./citationAdvice";
import { citationOf } from "./citationAttributes";
import {
  type AgentCitation,
  type AgentCitations,
  CITATION_TOKEN,
  citeTag,
  isEditDistanceOne,
  randomCiteCode,
} from "./citations";
import type { FileCiting } from "./citedFiles";
import {
  createDeckEditTools,
  type ProposeDeckChangesInput,
  type ReadDeckToolInput,
} from "./deckEdits";
import { type AgentHandedFile, createHandedFileTool, type HandedFileToolDeps } from "./handedFiles";
import {
  extractCitationTokens,
  findInlineQuoteTags,
  type ParsedInlineTag,
  parseSentenceHandle,
  rewriteInlineQuoteTags,
  type SentenceRef,
  sentenceRefKey,
  sentenceRefTag,
  trimIncompleteCitationTail,
} from "./inlineCitations";
import {
  type ChangeEnd,
  changeEndOf,
  fittedNamedPage,
  mergeReadKnown,
  movedAnchorFor,
  namedNumbersIn,
  nextKnownNames,
  nextWriteSeq,
  resolveChangeEnd,
  resolveReadBoundary,
  safeInlineBreak,
  TOP_ENDED_AT,
  type ToldVersionsState,
  versionFromOtherAgent,
  versionFromOtherNote,
} from "./namedNotePlaces";
import {
  InvalidNoteWrite,
  invalidNoteWrite,
  noteWriteProblem,
  refusedChangeProblem,
} from "./noteWriteRefusal";
import {
  type JudgingRules,
  OWN_VERDICTS,
  type OwnVerdict,
  RULES_GIVEN,
  rulesGivenLine,
  rulesText,
} from "./ownCheck";
import {
  citeSpansOf,
  createPassageCiteRegistry,
  formatCitedTimedText,
  formatCitedWindow,
  HANDLE_STAND_IN,
  type PassageCiteLookup,
  type PassageCiteRegistry,
  type PassageHandleInfo,
  type PassagePlace,
  type PassageSentenceSpan,
  sentenceSpansOf,
  sentenceTag,
} from "./passageCites";
import {
  type DocumentHits,
  documentHits,
  isPureHanPhrase,
  MAX_PHRASE_CHARS,
  MAX_PHRASE_PARTS,
  MAX_PHRASES,
  mayHold,
  mayHoldRaw,
  type Phrase,
  type PlacedSentence,
  phrasesFrom,
  rawCharactersOf,
  wordSet,
} from "./phraseMatches";
import {
  HELD_PICTURE,
  holdPictures,
  inlinePictureChars,
  NOTE_PICTURE_LIMITS,
  readPictures,
} from "./pictures";
import {
  ChangeRefused,
  type CitedToken,
  HANDLE,
  HeldParagraph,
  isEmptyNoteForFirstWrite,
  type NamedChange,
  type NamedNote,
  type NamedOptions,
  namedNote,
  newBlocks,
  proposeNamed,
  type Settled,
  settledOf,
  type TakenOut,
  takenOutBeyond,
  writtenByChange,
} from "./proposals";
import type { RunCallDeclaredScope, RunCallRead, RunCallReadPart } from "./readCoverage";
import {
  MAX_PARTED_CHARS,
  MAX_PARTED_PASSAGES,
  ONE_READ_TOKENS,
  type PartDocument,
  type PartSegment,
  planParts,
} from "./readParts";
import {
  AgentRefusedError,
  MAX_PATH_CHARS,
  NotReachedError,
  StoppedCall,
  text,
  whole,
} from "./refusals";
import type {
  AgentRequests,
  KeptRequest,
  RequestFixQuote,
  RequestNamed,
  RequestPaged,
} from "./requests";
import {
  DEFAULT_RESULT_BOUND,
  ensureResultFits,
  fitWhile as fitWhileBound,
  type JsonSize,
  joinedFits,
  joinedTokens,
  jsonSize,
  type ResultBound,
  resultFits as resultFitsBound,
  resultSize,
  safeSlice,
  sizesAdded,
} from "./resultBound";
import {
  addCoveredRange,
  buildSheetFramingPlan,
  firstUncoveredOffset,
  flattenFramingSheets,
  orderFramingSheets,
  packWorkbookSheets,
  rowsWithoutFiguresOf,
  type SheetFramingInput,
  type SheetFramingPlan,
  type SheetLineEntry,
  sheetEntryKeys,
  sheetNameOfCellRef,
} from "./sheetParts";
import {
  MAX_SHORT_HANDLE_SENTENCES,
  SHORT_CHECK_STAND_IN,
  shortSentenceTag,
} from "./shortCiteHandles";
import type { AgentSorting, SortingBatch, SortingProposal, SortingTaken } from "./sorting";
import type { DraftTargetResolver } from "./streamedDrafts";
import { openTabs, TAB_FENCE } from "./tabs";
import { recordToolDisclosure } from "./toolDisclosure";
import { CHART_FENCE, type NoteVisuals, type VisualRefused } from "./visuals";
import { type AgentWordFile, createWordFileTool, type SaveAsWordInput } from "./wordFiles";
import {
  type AgentAnalysed,
  type AgentReach,
  type AgentWorkings,
  createWorkOut,
  pythonRuns,
  type WorkFor,
  workedFrom,
} from "./workings";

// ---------------------------------------------------------------------------
// The interface

export interface AgentSearchInput {
  /** What to look for, in the words a Document would use. */
  query?: string;
  /**
   * Or the words of the sentences to find in every Document in scope (#3970): each sentence that
   * holds one comes back with its handle, grouped by Document.
   */
  phrases?: string[];
  /** Only these of the pairing's Folders; all of them when absent. */
  folderIds?: string[];
  /** Which page of results, from 1. */
  page?: number;
  /** 0-based hit offset to continue from when an earlier page was trimmed to fit (#3941). */
  from?: number;
  /** Prefix each complete sentence with a pairing-scoped `[cite:…]` handle for one-call Note writing (#3753). */
  cited?: boolean;
}

/**
 * A Passage as an agent gets it from a search: compact, and with no Citation, which `cite` makes
 * of the words a claim rests on. A ready one of its best sentence went after claims on other words.
 */
export interface AgentPassage {
  passageId: string;
  documentId: string;
  /** The Document's name. */
  document: string;
  /** Where it is, e.g. "p. 12" or "slide 4"; null when the Document has no such units. */
  location: string | null;
  timedText?: string;
  /** The Passage's text, at most `PASSAGE_CHARS` characters around its sentence that best matches. */
  text: string;
  /** In a result for each Document: how many more of its Passages hold a search word (#3989). */
  more?: number;
}

export interface AgentSearchResult {
  passages: AgentPassage[];
  page: number;
  /** There are more results on the next page or from `nextFrom`. */
  more: boolean;
  /** Present when hits on this page didn't fit (#3941): pass as `from` so none are skipped. */
  nextFrom?: number;
  /**
   * What the whole search matched: the Passages whose text holds a word of it, and the Documents
   * whose text or name does (#3989). Absent when there was nothing to search.
   */
  matched?: { passages: number; documents: number };
  /** The words of the search that no Document searched holds (#3989). */
  unmatched?: string[];
  /** In plain words: nothing to search, or a page past the last one (#3989). */
  note?: string;
  /** Present when the User has more than the agent reaches (`holdsMore`): one line, naming nothing. */
  notShared?: string;
  /** Present when built-in example Documents exist in the Library but aren't lent to this connection (#3918). */
  examplesNote?: string;
  /** When not every Passage on this page fits (#3941): how many didn't fit, and how to read them. */
  left?: string;
  /** Present when any Document in the searched scope was read in part (#3962). */
  notRead?: string;
  /** Present when any Document in it has no Passages yet: still being read, failed or no text. */
  unread?: string;
}

export interface AgentReadInput {
  /** Or read a part of the Documents filed in this Folder, as `list_minds` counts its parts (#3970). */
  folderId?: string;
  /** Or read a part of these Documents, in this order (#3970). */
  documentIds?: string[];
  /** Which part of the Folder's or the Documents', from 1. */
  part?: number;
  /** The plan part 1 or `list_minds` gave: each part after the first is read from it (#3970). */
  plan?: string;
  /** Read around this Passage. */
  passageId?: string;
  /** Or read these specific Passages in one bounded call (#3989). */
  passageIds?: string[];
  /** Or read this Document from its start, whole or its first part (`READ_PART_TOKENS`). */
  documentId?: string;
  /** Or read on from this Passage, a part's `next`, in a part as large. */
  from?: string;
  /** Passages before `passageId` to read too; more than `MAX_AROUND` reads `MAX_AROUND`. */
  before?: number;
  /** Passages after `passageId` to read too; more than `MAX_AROUND` reads `MAX_AROUND`. */
  after?: number;
  /** Prefix each complete sentence with a pairing-scoped `[cite:…]` handle for one-call Note writing (#3753). */
  cited?: boolean;
}

export interface AgentReadResult {
  documentId: string;
  document: string;
  /** In a part, each Passage's text leaves out what it repeats of the one before it. */
  passages: { passageId: string; location: string | null; text: string; timedText?: string }[];
  /** The Passage before the first one read, to read on backwards; null at the start. */
  previous: string | null;
  /** The Passage after the last one read, to read on; null at the end. */
  next: string | null;
  /**
   * Whether this gives all of the Document, its end, or where the rest is: how many more Passages
   * `next` leads to, which later parts hold it (#3586, #3970).
   */
  state: string;
  /** Present when parts of this Document weren't read for search (#3962). */
  notRead?: string;
  /** Present when not every requested Passage fit in one answer (#3989). */
  left?: string;
}

/** Specific Passages read across more than one Document (`read_passages` with `passageIds`, #3989). */
export interface AgentReadManyPassagesResult {
  documents: {
    documentId: string;
    document: string;
    passages: { passageId: string; location: string | null; text: string; timedText?: string }[];
    state: string;
  }[];
  left?: string;
  notRead?: string;
}

/** A part of many Documents (#3970). */
export interface AgentPartResult {
  part: number;
  /** How many parts the Documents take: each is asked for by its number. */
  parts: number;
  /** The plan the parts are read from, read in its `cited` whatever a later part asks (#3970). */
  plan: string;
  documents: {
    documentId: string;
    document: string;
    /** Its Passages, in a part of a plan made without `cited`. */
    passages?: AgentReadResult["passages"];
    /**
     * Its text as one, a `[cite:…]` handle before each sentence, in a part of a plan made with
     * `cited`: the handles say which Passage each sentence is in (#3970).
     */
    text?: string;
    /** Where to read on when the part didn't hold all it should of the Document. */
    next?: string;
    /** As a read of one Document says it: all of it, its end, or where the rest is (#3970). */
    state: string;
  }[];
  /**
   * Said when one Document's part was asked with a wider plan that holds it in other parts, or
   * with a plan of other Documents so the part comes from the Document's own plan (#3970).
   */
  alone?: string;
  /** Said when the call's `cited` is not its plan's, whose `cited` the parts come in (#3970). */
  handles?: string;
  /** The Documents this part held as counted that are deleted, moved or not shared since. */
  gone?: string;
  notRead?: string;
  /** The Documents asked for that aren't read, still being read, failed or with no text. */
  unread?: string;
  /** The Documents read, changed or moved since these parts were counted, so not in them (#3970). */
  since?: string;
  /** Their ids, for `read_passages` by `documentIds`. */
  sinceIds?: string[];
  /** Documents split over parts that changed before this part after their earlier parts were read. */
  reread?: string;
  /** Their ids, to read them again by `documentIds` from part 1. */
  rereadIds?: string[];
  /** Remaining Documents of this part that didn't fit the current bound, and how to read them (#3948). */
  more?: string;
  /** Continuation plan handle holding the remaining Documents of this part (#3948). */
  morePlan?: string;
  /** How many parts `morePlan` takes at the current bound (#3948). */
  moreParts?: number;
}

/** A Note's Folder, as the request from the Note's conversation names it (#3970). */
export interface AgentNoteFolderParts {
  folderId: string;
  /** Empty for the Documents in no Folder. */
  name: string;
  documents: number;
  /** Its Documents' whole text; none when they hold more than a plan reads. */
  whole?: {
    parts: number;
    /**
     * All its parts together, by the token estimate: the ceiling the parts are planned on can be
     * twice a model's count, and this is the number a whole read is weighed against (#3970).
     */
    tokens: number;
    /** What its parts are read with, `cited`, when they are more than one. */
    plan?: string;
  };
  /** Its Documents hold more than the Folder's line counts into parts (#3970): they are searched. */
  tooMuch?: true;
  /** Its Documents not read, still being read, failed or with no text. */
  unread?: string;
  /** Document ids named by `unread`, for conversation read-set tracking (#4050). */
  unreadDocumentIds?: readonly string[];
}

/** A sentence a phrase search found, with what a Citation of it needs. */
export interface AgentPhraseSentence {
  /** The `[cite:…]` to put after a claim it supports; none where the Document isn't cited. */
  cite?: string;
  /** The sentence, word for word. */
  quote: string;
  /** Where it is; left out where it is where the sentence before it is. */
  location?: string;
}

/** What a phrase search found in every Document in scope (#3970). */
export interface AgentPhraseResult {
  /** Each phrase, how many Documents hold it and how many don't. */
  phrases: { phrase: string; documents: number; without: number }[];
  documents: {
    documentId: string;
    document: string;
    sentences?: AgentPhraseSentence[];
    /** How many more of its sentences hold a phrase. */
    more?: number;
    /** The phrases none of its sentences holds. */
    missing?: string[];
  }[];
  more: boolean;
  nextFrom?: number;
  notShared?: string;
  examplesNote?: string;
  notRead?: string;
  /** The Documents in scope not read, still being read, failed or with no text, and how many were. */
  unread?: string;
  left?: string;
}

export interface AgentCiteInput {
  /** Each quote from a Passage, or from a file on this computer named by its full path (#3509). */
  citations: { passageId?: string; path?: string; quote: string }[];
}

export interface AgentCited {
  /** The Passage the quote was found in; null for a file's quote not found. */
  passageId: string | null;
  quote: string;
  /** "found": the quote is word for word at that Location. Never a verdict on the claim. */
  check: "found" | "not-found" | "cant-check";
  /** The Citation to write, when found; null otherwise. */
  cite: string | null;
  document: string | null;
  location: string | null;
  /** When not found: the Passage's text, to copy the quote from exactly; never a file's. */
  text: string | null;
  /** When not found in a file read in part: which pages, form fields or sheets weren't read (#3995). */
  notRead?: string;
}

export interface AgentCiteResult {
  citations: AgentCited[];
  /** When every quote's answer wouldn't fit in `READ_PART_TOKENS`: how many of the last are left. */
  left?: string;
}

export interface AgentCheckInput {
  /** A draft, with the Citations IncarnaMind gave as they were given. */
  text?: string;
  /** Or the Note, Canvas or file a write made, whose Citations that need a look it didn't all list. */
  written?: string;
  /** The first of them to list, as the result before said. */
  from?: number;
}

export interface AgentCheckedCitation {
  cite: string;
  /** "unknown": IncarnaMind never gave this Citation, or not for this agent's Folders. */
  check: "found" | "not-found" | "cant-check" | "unknown";
  document: string | null;
  location: string | null;
  quote: string | null;
  /** The Document changed since it was cited: it was checked against its text now. */
  changed: boolean;
  /** Plain-words detail when an inline citation wasn't attached, with Passage text when available (#3753). */
  text?: string;
}

export interface AgentCheckResult {
  citations: AgentCheckedCitation[];
  /** Sentences of the draft with no Citation in them, at most `MAX_UNCITED`. */
  uncited: string[];
  /** How to cite in a chat outside IncarnaMind. */
  forChat: string;
  /** When not every Citation fits in one result (#3941): how many are left, and the call for them. */
  left?: string;
}

/** A Canvas published, its Citations told as a write tells them (#3941): only those not given listed. */
export type AgentCanvasTold = AgentCanvasPublished & Omit<AgentToldCitations, "citations">;

/** What a write says of its Citations (#3941): the found ones counted, the rest listed while they fit. */
export interface AgentToldCitations {
  /** Each Citation that needs a look (not found, unknown, unchecked or not attached), in order. */
  citations: AgentCheckedCitation[];
  /** How many were found in their Documents: nothing to do for those. */
  found: number;
  /** When not all of them fit: how many are left, and the call that lists them. */
  left?: string;
}

export interface AgentShowInput {
  /** A Citation IncarnaMind gave, e.g. "[cite:k3x9a2b7]". */
  cite?: string;
  /** Or, without one, what the agent made to show again (#3534): a Note's id, a handed-over file's or a Canvas's. */
  note?: string;
  file?: string;
  canvas?: string;
}

export interface AgentShown {
  shown: true;
  /** The Citation's Document, or the name of the Note, file or Canvas shown. */
  document: string;
  location: string | null;
}

export interface AgentMindList {
  folders: {
    id: string;
    name: string;
    /** Its names from the outermost Folder the agent reaches it in, when that is another (#3394). */
    path?: string;
    /** How many Documents are filed in it, not in the Folders inside it, each listed apart. */
    documents: number;
    /**
     * How many parts `read_passages` reads them in, by `folderId` and `part` (#3970), holding the
     * Documents read so far; none when none is read yet, when there is too much to read whole, or
     * once the Folders listed before it took all the text a listing weighs.
     */
    parts?: number;
    /** With `parts`: their whole text's size in tokens, by the estimate. */
    tokens?: number;
    /** The plan those parts are read from, with `cited`, when there are two or more (#3970). */
    plan?: string;
    /** Why there are no `parts` though Documents are read: too much to count, or the listing ran out of room (#3970). */
    noParts?: string;
    /** Its Documents not read, still being read, failed or with no text, and how many were. */
    unread?: string;
    /** Its Documents by name, the first `MAX_LISTED_DOCUMENTS`: never their text (#3363, #3364). */
    documentList: { id: string; name: string; kind: string; notRead?: string }[];
    /** When it holds more Documents than are listed: `after` to list the next of them (#3989). */
    documentsAfter?: string;
    /**
     * `yours`: this agent wrote it, so its changes there apply at once (#3371). `meeting` or
     * `voiceMemo`: the Note holds one, whose Transcript is listed only here (#3384).
     */
    minds: {
      id: string;
      title: string;
      updatedAt: string;
      yours?: true;
      meeting?: AgentHeldCall;
      voiceMemo?: AgentHeldCall;
    }[];
    /** The Canvases in it the agent reaches (#3406), when there are any. */
    canvases?: AgentCanvasListed[];
  }[];
  /** How to read Folders that carry `parts` and `plan`, when any listed Folder does (#3970). */
  reading?: string;
  /** As `AgentSearchResult.notShared`. */
  notShared?: string;
  /** As `AgentSearchResult.examplesNote`. */
  examplesNote?: string;
  /** When not every Note fits (#3941): how many older ones are left, and the call that lists them. */
  left?: string;
}

/** A Meeting or voice memo a Note holds, as `list_minds` marks the Note (#3384). */
export interface AgentHeldCall {
  /** When it started, as Answers give a call's date to a model; null when that isn't known. */
  started: string | null;
  /** Its Transcript's documentId, to search and read as any Document. */
  transcript: string;
}

export interface AgentReadMindInput {
  mindId: string;
  /** Where to go on reading, from an earlier result's `nextOffset`. */
  offset?: number;
  /** Each paragraph after its name (¶1, ¶2…), each Citation as its token, to propose changes. */
  named?: boolean;
  /** With `named`: paragraph name or exact unique Markdown heading to start from. */
  from?: string;
  /** With `named`: inclusive end, as a paragraph name or exact unique Markdown heading. */
  to?: string;
}

export interface AgentMindText {
  mindId: string;
  title: string;
  folder: string;
  /**
   * The Mind as Markdown, each Citation inline with its token and a mark to its source; or,
   * `named`, a paragraph to a line after its name, each Citation as its token.
   */
  markdown: string;
  offset: number;
  /** Where the next part starts; null when this is the end. */
  nextOffset: number | null;
  /** With `named`: the next paragraph name to pass as `from` when more follows (#4033). */
  nextFrom?: string;
  /** When there is more (#3941): how much, and the call that reads on. */
  left?: string;
  /** With `named`: the Note as read, which `propose_changes` names its changes against. */
  version?: string;
  /** In a Note this agent wrote: how many of its sentences hold no check result yet (#3432). */
  next?: string | null;
}

/** One change an agent proposes, for the paragraph `read_mind` named. */
export interface AgentChange {
  /** "¶3" rewrites or takes out ¶3; "¶3+" adds after ¶3; "¶+" adds after the change before. */
  paragraph: string;
  /** The new text, as Markdown, cited only with IncarnaMind's tokens. */
  text?: string;
  /** Take the paragraph out, with "¶n". */
  remove?: boolean;
}

export interface AgentProposeInput {
  mindId: string;
  /** `version` from `read_mind` with `named` or the last `propose_changes`; omit only for a first add into an empty Note. */
  version?: string;
  changes: AgentChange[];
}

export interface AgentProposed extends AgentToldCitations {
  mindId: string;
  /**
   * "applied": the changes are in the Note, one step the User can undo: at once in a Note this
   * agent wrote (#3371), once the request ends in the Note it was asked from (ADR-0034);
   * "waiting": they wait for the User to accept or reject.
   */
  status: "applied" | "waiting";
  /** How many of its changes wait for the User in the Note; 0 once they applied. */
  waiting: number;
  /** How many changes wait for the User in the Note in all, this agent's and any before them. */
  waitingInNote: number;
  /** What a next change is built on; the Note's text isn't sent back (#3941): `read_mind` reads it. */
  version: string;
  /** What the change took out beyond the names it gave: a table with its rows, or paragraphs (#4033). */
  removed?: string;
  /** Paragraph names this call wrote, as stretches (e.g. "¶12 to ¶19"), or waiting notice (#4033). */
  wrote?: string;
  /** Plain-language note when opening `¶+` landed at the end because the last call was a read (#4033). */
  placed?: string;
  /** Headings and tables this call wrote, in the named read's form, at most 12 (#4033). */
  outline?: string[];
  /** Present when more than 12 headings/tables were written, saying the total and how to read the rest (#4033). */
  outlineLeft?: string;
  /** The last paragraph's name in this version (e.g. "¶7"), or null when the Note has none (#3941). */
  lastParagraph: string | null;
  /** Sentences of the text with no Citation in them, each named by its paragraph, at most `MAX_UNCITED`. */
  uncited: string[];
  /** Each picture or chart that isn't in the Note, and why: the Note has a line saying so (#3413). */
  refused: VisualLeftOut[];
  /**
   * In a Note this agent wrote, how many of its sentences hold no check result now, and that
   * `check_mind_yourself` gives them (#3378); null when none do, and in any other Note.
   */
  next: string | null;
  /** In the Note the User asked from at its foot, why a change waits for them: it goes beyond their selection. */
  why?: string;
  /** Shown when Documents in the asked set were not yet read in full (#3977). */
  unreadDocuments?: string;
}

export interface AgentCreateInput {
  /** The Note's name. */
  title: string;
  /** Its text, as Markdown, cited with `[cite:passageId: exact quote]` or IncarnaMind's tokens. */
  markdown: string;
  /**
   * The Folder to make it in, of the pairing's, or `NOT_IN_A_FOLDER_ID` for none; may be left
   * out when it has one Folder, or none and reads the Documents in no Folder.
   */
  folderId?: string;
}

export interface AgentCreated extends AgentToldCitations {
  mindId: string;
  title: string;
  folder: string;
  /** Sentences of the text with no Citation in them, at most `MAX_UNCITED`. */
  uncited: string[];
  /** Each picture or chart that isn't in the Note, and why: the Note has a line saying so (#3413). */
  refused: VisualLeftOut[];
  /** How many of its sentences hold no check result, and whether they wait for the User (#3576). */
  next: string | null;
  /** Shown when Documents in the asked set were not yet read in full (#3977). */
  unreadDocuments?: string;
}

/** A picture or chart an agent wrote that isn't in the Note: what it wrote, and why, in words. */
export interface VisualLeftOut {
  item: string;
  reason: string;
}

export interface AgentCheckMindInput {
  /** A Note the agent wrote with `create_mind`. */
  mindId: string;
}

export interface AgentCheckYourselfInput extends AgentCheckMindInput {
  /** Every sentence, its result or not: the agent judges the Note again. */
  again?: boolean;
  /** Row offset from `sheetsNext` to read the next part of a large workbook's sheets before judging (#3974). */
  sheetsFrom?: number;
  /** Optional task id when reading remaining sheet parts with `sheetsFrom` (#3974). */
  task?: string;
}

/** One part of a multi-part checked claim, strictly inside the agent's reach. */
export interface AgentCheckedClaimPart {
  word: PartVerdictWord;
  says: string | null;
  document: string | null;
}

/** A claim of a checked Note that needs a look, isn't checked or can be cited. */
export interface AgentCheckedClaim {
  sentence: string;
  /** The count of the Note's page it is in. */
  group: "needLook" | "notChecked" | "canBeCited";
  /** "supported" only for a sentence that can be cited, "citation-not-found" for one with a Citation whose quote isn't found. */
  result:
    | "supported"
    | "citation-not-found"
    | "unsupported"
    | "overstated"
    | "partly-supported"
    | "units-may-differ"
    | "contradicted"
    | "not-found"
    | "not-checked"
    | "needs-recheck"
    | "changed";
  /**
   * Why a "not-checked" claim shows no verdict, as the check names it ("rate-limit", "cost-cap"),
   * or "beyond-reach": the User had it checked against Documents this agent may not read.
   */
  reason: string | null;
  /** What the Document says, in the check's words; null when it gave none or only parts carry reasons. */
  says: string | null;
  /** The Passage it was judged on: its Document, Location and quote; null when none backs it. */
  document: string | null;
  location: string | null;
  quote: string | null;
  /** A token to cite that quote by, when it is found in its Document now. */
  cite: string | null;
  /** Per-part verdict, reason and Document when the sentence was judged in parts, inside reach. */
  parts?: AgentCheckedClaimPart[];
}

/** How many of a Note's sentences its page counts in each result. */
export interface AgentCheckCounts {
  /** How many sentences the Note's page counts as supported. */
  supported: number;
  /** How many need a look: unsupported, contradicted, or a quote not found. */
  needLook: number;
  /** How many weren't checked: no verdict, or one the User's wider check made on Documents this agent can't read. */
  notChecked: number;
  /** How many are supported by a Passage no Citation of theirs holds yet: the page's "can be cited". */
  canBeCited: number;
  /** How many sentences the check found to be the writer's own view (#3322): none needs a look. */
  ownViews: number;
}

/** A Note's results, counted as its page counts them. */
export interface AgentCheckedNote extends AgentCheckCounts {
  /** The models that judged, as the Note's check record names them. */
  models: string[];
  /** The first `MAX_CHECKED_CLAIMS` of the sentences that need a look, then those not checked, then those that can be cited, each in the Note's order. */
  claims: AgentCheckedClaim[];
  /** When not every claim fits (#3941): how many more are in the Note. */
  left?: string;
}

export interface AgentMindCheck extends AgentCheckedNote {
  mindId: string;
  title: string;
  /**
   * "running": the check goes on, and the same call again gives its result.
   * "stopped": it ended early, and `stopped` says why.
   */
  status: "checked" | "running" | "stopped";
  stopped: string | null;
}

/** Deduplicated structural frame shared by sentences in a check response (#3973). */
export interface AgentCheckFrame {
  id: number;
  heading?: string;
  above?: string;
  table?: string;
  headers?: string;
  rowLine?: string;
}

/** A sentence to judge, with the Passages a check started by IncarnaMind reads first (#3946). */
export interface AgentCheckSentence {
  n: number;
  text: string;
  grouped?: string;
  frame?: number;
  cell?: string;
  row?: string;
  column?: string;
  rowText?: string;
  /** The `ref` of each Passage its Citations quote, then of those a search for its words found. */
  passages?: string[];
  /** The [cite:…] of each quote it cites, as `report_check` takes it. */
  cited?: string[];
}

/** A Passage given with a check's sentences, named once by its `ref` for all of them. */
export interface AgentCheckPassage extends AgentPassage {
  ref: string;
}

/** A Note's sentences that hold no result yet, for the agent to judge with its own model (#3342). */
export interface AgentCheckTask {
  mindId: string;
  title: string;
  /** Hands the results back to this task: `report_check` refuses another state of the Note. */
  task: string;
  /** How to judge the sentences and hand the results back; with none, that none is left. */
  how: string;
  /** Distinct Note framing entries referenced by `sentences[].frame`, sent once per result (#3973). */
  frames?: AgentCheckFrame[];
  sentences: AgentCheckSentence[];
  /** In a check IncarnaMind started, the Passages its sentences name (#3946). */
  passages?: AgentCheckPassage[];
  /** In a check IncarnaMind started, how many sentences are still to be given out after these. */
  left?: number;
  /** For a workbook, each sheet's text (titles, units, notes and headings) as context (#3506). */
  sheets?: string[];
  /** When present, pass as `sheetsFrom` to `check_mind_yourself` to read remaining sheet parts before judging (#3974). */
  sheetsNext?: number;
  /** Present when any Document in the Note's scope was read in part (#3962). */
  notRead?: string;
  /** With no sentence left, the results the Note holds (#3465). */
  checked?: AgentCheckedNote;
  /** When not every sentence or sheet fits (#3941): how many remain, and the call for them. */
  more?: string;
}

export interface AgentReportInput {
  mindId: string;
  task: string;
  results: {
    n: number;
    verdict: string;
    cites?: string[];
    /** The id of a run IncarnaMind made for this agent in this check (#3363). */
    run?: string;
    /**
     * A figure the agent worked out itself (#3393): each input's number with the Citation of its
     * quote, the expression over their names and the figure it gives.
     */
    working?: {
      inputs: { name: string; value: number; cite: string }[];
      expression: string;
      figure: string;
    };
    explanation?: string;
    /** Of `cites`, each one whose quote says otherwise than the sentence (#3715). */
    otherwise?: string[];
    /** The change that makes the sentence state what its quotes say (#3715). */
    change?: ClaimChange;
  }[];
  /**
   * For a workbook, what each row of `sheets` without figures applies to: "all", every figure on
   * its sheet, or the figures it applies to, by their rows or cells (#3986). Any value is taken:
   * what can't be read is said back, and its rows count for every figure.
   */
  rows?: unknown;
}

export interface AgentReported {
  mindId: string;
  title: string;
  /** How many sentences got a mark in the Note. */
  marked: number;
  /**
   * Supported or contradicted with no Citation IncarnaMind could confirm: marked Not checked; and
   * any result naming a run that isn't this agent's, of this check, in its reach: marked nothing.
   */
  unconfirmed: number[];
  unreported: number[];
  /** Sentences whose enclosing framing changed before this report, left unmarked to draw again (#3973). */
  changed?: number[];
  /** What of `rows` couldn't be read, as the agent wrote it (#3986). */
  rowsNotGiven?: string[];
  /** What to do about those, or with the next sentences; null when there is nothing. */
  next: string | null;
  /**
   * In a check IncarnaMind started, the next sentences to judge while any are left, with their
   * task and Passages, as `check_mind_yourself` gives them (#3946).
   */
  task?: string;
  frames?: AgentCheckFrame[];
  sentences?: AgentCheckSentence[];
  passages?: AgentCheckPassage[];
  left?: number;
  /** How to judge the next sentences: the rules, or that this check gave them (#3948). */
  how?: string;
  /** Updated workbook sheet context when the sheets changed since the last draw (#3920). */
  sheets?: string[];
  /** When present, pass as `sheetsFrom` to `check_mind_yourself` to read remaining sheet parts before judging (#3974). */
  sheetsNext?: number;
  /** Present with the next sentences when any Document in the Note's scope was read in part (#3962). */
  notRead?: string;
  /** With the next sentences of a check asked for in chat, how many remain after them (#3948). */
  more?: string;
  /** When a check that answers the User ends, its Note's results as the page counts them. */
  counts?: AgentCheckCounts;
  /** With `counts`, the first `LOOK_LISTED` sentences the page says need a look, in Note order (#3948). */
  toLook?: AgentLookSentence[];
  /** How many more need a look than `toLook` lists. */
  toLookMore?: number;
}

/** A sentence a Note's page says needs a look, named for the reply to the User (#3948). */
export interface AgentLookSentence {
  /** Its place among the Note's checked sentences, in Note order, from 1. */
  n: number;
  /** Its first words. */
  words: string;
  result: AgentCheckedClaim["result"];
}

/** What the report that ends a check asked for in chat gives for the reply to the User. */
interface CheckEnd {
  counts: AgentCheckCounts;
  toLook: AgentLookSentence[];
  toLookMore?: number;
}

interface NoteCheckSummary extends Omit<CheckEnd, "counts"> {
  counts: Omit<AgentCheckCounts, "canBeCited">;
}

export type AgentThisNoteCheck =
  | { status: "running"; progress?: { done: number; total: number } }
  | { status: "unavailable"; message: string }
  | ({ status: "checked" } & NoteCheckSummary)
  | ({ status: "failed" | "stopped"; message: string } & Partial<NoteCheckSummary>);

/** Sentences drawn from a shared check, with the workbook sheets this connection is still to be given (#3974). */
interface DrawnTask {
  task: string;
  frames?: AgentCheckFrame[];
  sentences: AgentCheckSentence[];
  passages?: AgentCheckPassage[];
  /** How to judge them: the rules, or that they were given (#3948). */
  how?: string;
  facts?: string;
  redoLead?: string;
  tooLongCount?: number;
  tooLongVerdicts?: readonly CheckVerdictEntry[];
  /** None of them fits beside the rules or a report, though each fits a page of its own (#3948). */
  waits?: boolean;
  sheets?: string[];
  framingSheets?: string[];
  sheetFraming?: readonly SheetFramingInput[];
  /** Sheets this connection was given whole for an earlier task, which count as given for this one. */
  inheritedSheets?: {
    sheetsKey: string;
    framingSheets: readonly string[];
    plan?: SheetFramingPlan;
    requiredEnd: number;
    totalEntries: number;
  };
}

/** What a draw puts in a Tool's result: its sentences, and the part of its sheets that fits (#3974). */
interface DrawnPart {
  task: string;
  frames?: AgentCheckFrame[];
  sentences: AgentCheckSentence[];
  passages?: AgentCheckPassage[];
  left: number;
  how?: string;
  facts?: string;
  redoLead?: string;
  sheets?: string[];
  sheetsNext?: number;
  /** Sheets whose rows past the cap are left to read with `sheetsFrom`, one line each. */
  sheetNotes?: readonly string[];
}

/** A check page built with its part of a workbook's sheets (#3974). */
type SheetsBuild<P> = (
  useSheets: string[] | undefined,
  sheetsNext: number | undefined,
  sheetNotes: readonly string[],
) => P;

/** The next page of a check its own AI was asked for in chat, or what is left when none is (#3948). */
type DirectPage<R> =
  | { kind: "page"; result: R; count: number; sent?: JudgingRules }
  | { kind: "alone"; result: R; sent: JudgingRules }
  | { kind: "waits"; tooLongNotice?: string }
  | {
      kind: "none";
      task: string;
      title: string;
      tooLongNotice?: string;
      sheets?: string[];
      sheetFraming?: readonly SheetFramingInput[];
      packSheets: <P extends object>(
        listed: readonly { cell?: string }[],
        build: SheetsBuild<P>,
        track?: boolean,
      ) => P;
    };

/**
 * Where a check page goes, for what it says of the rules (#3948): to a call, to the call just after
 * the rules came alone, or in a report's result.
 */
type RulesWay = "call" | "afterAlone" | "handed";

/** Sentences of a report's task its result's page gives first, to report again (#3948). */
interface Redo {
  /** By sentence id: given no result, or a supported or contradicted one IncarnaMind couldn't confirm. */
  why: ReadonlyMap<string, "unreported" | "unconfirmed">;
  /** By sentence id, what the working or run the report gave for it got wrong. */
  problems: ReadonlyMap<string, readonly string[]>;
  /** By sentence id, the Documents whose cited Passage changed since it was read (#4040). */
  changedCites: ReadonlyMap<string, readonly string[]>;
  /** The sentences whose Citations aren't known, by id (#4040). */
  unknownCites: ReadonlySet<string>;
}

/** Code to run over a sheet's or CSV file's rows, or the Library's lists, as `run_analysis` takes it. */
export interface AgentAnalysisInput {
  title?: string;
  inputs?: unknown;
  code?: string;
  /** An earlier run's id from `left`, to read more of its report (#3941). */
  runId?: string;
  /** Where to read on from in that run's report. */
  offset?: number;
}

export interface AgentAskInput {
  question: string;
  /** Only these of the pairing's Folders; all of them when absent. */
  folderIds?: string[];
}

/** Which of the pairing's waiting requests `read_request` reads, or which continuation page (#3941). */
export interface AgentReadRequestInput {
  note?: string;
  requestId?: string;
  from?: number;
}

export interface AgentReadRequest {
  /** The Note it is about; null for a request about no Note, and for the answer that none waits. */
  mindId: string | null;
  title: string;
  /** What the User asked, beyond the line they sent: which Note, which sentences, what to do. */
  request: string;
  /** Present when the request continues on later pages (#3941). */
  requestId?: string;
  /** Next character offset to pass as `from` on `read_request` when more remains (#3941). */
  nextFrom?: number;
  /** How much of the request remains and the `read_request` call that reads it. */
  left?: string;
}

export interface AgentAnswer {
  status: "done" | "stopped";
  /** IncarnaMind's Answer in Markdown, each Citation as its token. */
  answer: string;
  /** Its Citations, each found by the Citation check, in order. */
  citations: { cite: string; document: string; location: string | null; quote: string }[];
  /** Citations whose quote wasn't found, or can't be checked: marked in the text, with no token. */
  unchecked: number;
  /** When the Answer doesn't fit in one result (#3941): how much was left out. */
  left?: string;
}

export interface AgentReadNamedRef {
  documentId?: string;
  documentIds?: readonly string[];
  passageId?: string;
  passageIds?: readonly string[];
  folderId?: string;
}

export interface AgentReadNamed {
  readonly items: readonly { readonly id: string; readonly name: string }[];
  readonly folder?: { readonly id: string; readonly name: string };
}

/** Everything an outside agent can do: the methods of the core interface every transport uses. */
export interface AgentAccess {
  requestTrace?(): import("./requestTrace").RequestTrace | undefined;
  /** Result-size bound for the connected AI program (#3941). */
  readonly resultBound?: ResultBound;
  /** The bound of a part of many Documents' text for the connected AI program (#3970). */
  readonly partBound?: ResultBound;
  /** Tools advertised on `tools/list` for this connection when narrower than all Tools (#4043). */
  readonly allowedTools?: readonly AgentToolName[];
  /**
   * The Folder a Note is in as the request from its conversation names it, with the parts its
   * Documents' whole text is read in, counted now for `cited`; null for a Folder not reached.
   */
  noteFolderParts(mindId: string): AgentNoteFolderParts | null;
  /**
   * Resolves a streamed `propose_changes` call's target Note mode and paragraph anchors (#4046);
   * returns null when the pairing cannot write to `mindId`.
   */
  draftTarget(
    mindId: string,
    front: Pick<ConversationRun["front"], "mindId" | "selection">,
    version?: string,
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
  listSorting(after?: string): Promise<SortingBatch>;
  proposeSorting(proposals: SortingProposal[]): Promise<SortingTaken>;
  /** `after`: the last Note a list before named in its `left`, to list the older ones. */
  listMinds(input?: { after?: unknown }): Promise<AgentMindList>;
  readMind(input: AgentReadMindInput): Promise<AgentMindText>;
  ask(input: AgentAskInput, signal?: AbortSignal): Promise<AgentAnswer>;
  /**
   * Changes a Note: at once in a Note this agent wrote, as a step the User can undo (#3371);
   * in any other, as changes that wait for the User (#352).
   */
  proposeChanges(input: AgentProposeInput, callId?: string): Promise<AgentProposed>;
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

export { AgentRefusedError } from "./refusals";

/** A completed Note reply after resolving inline handles and quotes into durable Citation tokens (#3889). */
export interface PersistedReplyCitations {
  reply: string;
  /** Unconfirmed, not-found or cant-check reply Citations stored beside minted tokens. */
  citations: NoteCitation[];
}

// ---------------------------------------------------------------------------
// Limits

/** Results per page of a search. */
export const SEARCH_PAGE_SIZE = 5;
/**
 * The most Passages of one Document its result shows in a search by Document (#3989).
 */
export const SEARCH_PASSAGES_PER_RESULT = 2;
/** The most characters of a Passage a result carries. */
export const PASSAGE_CHARS = 1200;
/** The most Passages read before or after one. */
export const MAX_AROUND = 3;
/**
 * The most tokens one part of a Document carries, as `estimateTokens` counts its result: an
 * hour-long interview in two or three parts. Codex cuts the middle out of a Tool result over
 * 10,000 tokens, Claude Code saves one over 25,000 to a file (#3573).
 */
export const READ_PART_TOKENS = 8_000;
const PART_BATCH = 64;
/**
 * The most quotes one `cite` call checks, in order while their answers fit in `READ_PART_TOKENS`:
 * a Note's, for an agent that read its Documents whole (#3585). A quote by path reads its file.
 */
export const MAX_CITES = 40;
/** The most sentences `check_citations` lists as uncited. */
export const MAX_UNCITED = 20;
/** The most characters of a Mind one `read_mind` returns. */
export const MIND_PAGE_CHARS = 20_000;
/** The longest search, quote, Question or draft accepted, in characters. */
const MAX_QUERY_CHARS = 1_000;
const MAX_QUOTE_CHARS = 2_000;
export const MAX_DRAFT_CHARS = 100_000;
/** The most changes one `propose_changes` call makes: bounded by the call's characters (#4033). */
export const MAX_CHANGES = MAX_DRAFT_CHARS;
/** The longest text of one `propose_changes` call, in characters (#4033). */
export const MAX_CHANGE_CHARS = MAX_DRAFT_CHARS;
/** The most versions of a Note a pairing was told that a change may still be built on. */
const MAX_TOLD = 8;
/** The longest name of a Note an agent writes. */
const MAX_TITLE_CHARS = 200;
/** The most Notes one pairing writes in an hour. */
export const MAX_NOTES_AN_HOUR = 20;
/** The most checks of its Notes one pairing starts in an hour. */
export const MAX_CHECKS_AN_HOUR = 20;
/** The most results one `report_check` takes: more than a Note an agent writes holds. */
const MAX_REPORTED_SENTENCES = 2000;

/** The call for the next sentences, which in a check of every sentence again must say so. */
/**
 * How many sentences that need a look the report that ends a check names: a model that lost its
 * context named only its last page's to the User (#3948).
 */
const LOOK_LISTED = 20;
/** About how many tokens of a sentence's first words name it there. */
const LOOK_WORDS_TOKENS = 10;

const firstWords = (text: string): string => {
  let wide = 0;
  let other = 0;
  let end = 0;
  for (const char of text) {
    const part = tokenParts(char);
    if (tokensOfParts(wide + part.wide, other + part.other) > LOOK_WORDS_TOKENS) break;
    wide += part.wide;
    other += part.other;
    end += char.length;
  }
  if (end >= text.length) return text;
  const start = text.slice(0, end);
  const space = start.lastIndexOf(" ");
  return `${(space > 0 ? start.slice(0, space) : start).trimEnd()}…`;
};

const callFor = (again: boolean) =>
  again ? "check_mind_yourself (again: true)" : "check_mind_yourself";
/**
 * A check IncarnaMind starts hands out a Note's sentences a few at a time, each with its Passages
 * found first, so its marks land as it goes (#3946): the first few soon, then more at a time.
 */
const FIRST_DRAW = 3;
const NEXT_DRAW = 10;
/** Most sentences handed on one conversation check page, beside the 32,000-byte result bound (#4057). */
export const CONVERSATION_CHECK_PAGE_SENTENCES = 90;
/** The Passages a search for a drawn sentence's words gives it, beside those its Citations quote. */
const SEARCHED_PASSAGES = 3;
/** The most Documents `list_minds` names in one Folder; `documents` counts them all. */
export const MAX_LISTED_DOCUMENTS = 50;
/** The part plans one connection keeps (#3970). */
const MAX_PART_PLANS = 16;
/** The places a follow from a part's planned segment reads on from that one connection keeps. */
const MAX_SEGMENT_PLACES = 1_000;
/** Passages whose size and repeated start one connection keeps: more than a listing weighs. */
const MAX_SERVED_SIZES = 20_000;
/** How many parts' worth of a grown end a part reads at most, whatever of it shows (#3970). */
const MAX_TAIL_PARTS = 4;
/**
 * The most Passage text `list_minds` weighs into parts, all Folders together (#3970): over a
 * hundred parts even in English, more than one turn asks for, so a large Library lists quickly.
 */
const MAX_LISTED_PART_CHARS = 4_000_000;
/** The most Documents one page of a phrase search weighs (#3970). */
const MAX_PHRASE_PAGE_DOCUMENTS = 400;
/** How many times `check_mind` reads its record while what the agent reaches changes under it. */
const MAX_RECORD_READS = 3;
/** Checks asked for in chat kept at once, all AIs' together: the oldest beyond is forgotten. */
const DIRECT_CHECKS_KEPT = 200;
/** The checks of a Note by one AI kept before the one going on, for their reports heard late. */
const DIRECT_CHECKS_BEFORE = 16;

/** The most claims `check_mind` lists as needing a look. */
export const MAX_CHECKED_CLAIMS = 60;
/**
 * How long a Note check Tool waits before it answers "running": under the shortest Tool
 * time limit of the agents there are (a minute).
 */
export const CHECK_WAIT_MS = 45_000;
const HOUR_MS = 3_600_000;
/** The longest summary kept of a call for the activity list. */
const SUMMARY_CHARS = 300;
/** The longest sentence of a search result a result's text is centred on, and of a quote given back. */
const READY_QUOTE_CHARS = 300;
/** The longest explanation of a check's result kept: one sentence, which the card shows whole. */
const EXPLANATION_CHARS = 1_000;
/** The longest Location a result names: a heading's path, a page, a time. */
const LOCATION_CHARS = 200;
/**
 * The longest naming of the results a check holds that leads its pages: past it they are counted
 * by task, then by how many tasks gave them. The line leads the rules, and a page that cannot fit
 * both would lose the rules' end (#3948).
 */
const HELD_CHARS = 2_000;
/** The most of `rows` a report tells back it couldn't read, each as long as this at most. */
const ROWS_NOT_GIVEN = 20;
const ROW_NAME_CHARS = 100;

const FOR_CHAT =
  "In external chat outside IncarnaMind, replace each found token with its document name and location if given. Keep the exact tokens in Notes, Note-conversation replies, and check drafts.";

const WORKINGS_NOT_CITED =
  "That Passage is from the User's own working file, which is read but never cited.";
/** Token budget for Passage excerpts carried on unconfirmed inline citations (#3753). */
const INLINE_EXCERPT_BUDGET = Math.floor(READ_PART_TOKENS / 2);

/** The line `next` gives for each reason a change wasn't kept, in this order. */
const NOT_KEPT_LINES: readonly (readonly [ChangeNotKept, MessageKey])[] = [
  ["takes-none", "agents.check.changeTakesNone"],
  ["same", "agents.check.changeSame"],
  ["not-once", "agents.check.changeNotOnce"],
  ["citation", "agents.check.changeCitation"],
  ["line-break", "agents.check.changeLineBreak"],
  ["object", "agents.check.changeObject"],
  ["too-long", "agents.check.changeTooLong"],
];

const rowsSaid = (rows: number, t: Say) =>
  t(rows === 1 ? "agents.mind.rows.one" : "agents.mind.rows.other", { rows });

const MAX_NAME_STRETCHES = 5;

/** Names as stretches of names in a row, "¶4 to ¶9, ¶12", then how many paragraphs more. */
function paragraphStretches(names: readonly string[], t: Say): { text: string; shown: string[] } {
  const stretches: { from: string; to: string; names: string[] }[] = [];
  for (const name of names) {
    const last = stretches.at(-1);
    if (last && Number(name.slice(1)) === Number(last.to.slice(1)) + 1) {
      last.to = name;
      last.names.push(name);
    } else stretches.push({ from: name, to: name, names: [name] });
  }
  const listed = stretches.slice(0, MAX_NAME_STRETCHES);
  const said = listed.map(({ from, to }) =>
    from === to ? from : t("agents.propose.namesFromTo", { from, to }),
  );
  const shown = listed.flatMap((each) => each.names);
  const more = names.length - shown.length;
  if (more > 0) said.push(t("agents.propose.namesMore", { count: more }));
  return { text: said.join(t("agents.propose.namesJoin")), shown };
}

/**
 * What a call took out beyond the names it gave, so an answer of "applied" hides none of it; of a
 * call whose changes wait for the User, what it takes out once the User applies them.
 */
function takenOutLine(taken: TakenOut, waits: boolean, t: Say): string | null {
  const lines = taken.tables.map(({ name, rows }) =>
    t(waits ? "agents.propose.tableTakenOutWaits" : "agents.propose.tableTakenOut", {
      name,
      rows: rowsSaid(rows, t),
    }),
  );
  if (taken.names.length > 0) {
    const one = taken.names.length === 1;
    lines.push(
      t(
        waits
          ? one
            ? "agents.propose.alsoTakesOutWaits.one"
            : "agents.propose.alsoTakesOutWaits.other"
          : one
            ? "agents.propose.alsoTookOut.one"
            : "agents.propose.alsoTookOut.other",
        { count: taken.names.length, names: paragraphStretches(taken.names, t).text },
      ),
    );
  }
  return lines.length === 0 ? null : lines.join(" ");
}

/** Reasons a change wasn't kept that ask the agent to re-report that sentence (#3973). */
const ACTIONABLE_CHANGE_NOT_KEPT: ReadonlySet<ChangeNotKept> = new Set([
  "not-once",
  "citation",
  "line-break",
  "object",
  "too-long",
]);

/** Max characters quoted per refused sentence in `report_check` feedback (#3973). */
const REFUSED_SENTENCE_CHARS = 200;

/**
 * The line `next` gives for results to explain again in the language of the text checked: a
 * Note's, or a reply's own, as a reply's check marks the reply (#3886).
 */
const EXPLAIN_IN_LINES: Readonly<Record<"note" | "reply", Readonly<Record<Language, MessageKey>>>> =
  {
    note: { "zh-CN": "agents.check.explainInChinese", en: "agents.check.explainInEnglish" },
    reply: {
      "zh-CN": "agents.check.replyExplainInChinese",
      en: "agents.check.replyExplainInEnglish",
    },
  };

// ---------------------------------------------------------------------------
// What it needs

/** A pairing allowed to call now. */
export interface AdmittedPairing {
  shareTagNames?: boolean;
  id: string;
  name: string;
  folderIds: string[];
  /** When the User connected it: no Note it wrote is older. */
  createdAt: string;
  /** The User let it propose changes to the Notes in its Folders. */
  propose: boolean;
}

/**
 * The versions of a Note a pairing was told, newest last, and its settled version (`settledOf`)
 * right after the pairing's last change: a change built on one it was told is placed by the Blocks
 * it named then while the Note's words stand as they were, and is refused for its true cause once
 * they don't (#3917).
 */
export type ToldVersions = ToldVersionsState;

/** Lets go what pairings were told of Notes, for a pairing removed or a Note deleted (#3917). */
export function forgetTold(
  versions: Map<string, ToldVersions>,
  gone: (pairingId: string, mindId: string) => boolean,
): void {
  for (const key of versions.keys()) {
    const [pairingId = "", mindId = ""] = key.split("\u0000");
    if (gone(pairingId, mindId)) versions.delete(key);
  }
}

export interface AgentAccessDeps {
  sorting: AgentSorting;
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
  /** The Folder ids a pairing may be granted after Folder walls are applied. */
  foldersInScope(folderIds: readonly string[]): string[];
  /** A live Folder and the live Folders inside it up to the next wall, its own wall aside. */
  foldersInside(folderId: string): string[];
  /** The ids of the live Documents filed in exactly these Folders, never those inside them;
   * `NOT_IN_A_FOLDER_ID` stands for those in no Folder now.
   */
  documentsIn(folderIds: readonly string[]): string[];
  /**
   * Monotonic store write counter: when unchanged between two checks of a call, the Folders and
   * Documents a pairing reaches haven't changed in SQLite, avoiding a second 10,000-Document scope
   * scan while still checking `admit` (#3989).
   */
  reachVersion?(): number;
  /** Every live Transcript that belongs to a Note (#2528). */
  noteTranscripts(): readonly NoteTranscript[];
  /** Indexes confirmed words in these live Meeting Transcripts, returning any whose text changed; undefined when none are live. */
  refreshLiveTranscripts(
    documentIds: readonly string[],
  ): Promise<readonly string[] | undefined> | undefined;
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
    options: { perDocument?: number; offset: number; count: number },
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
  wholeFile?: import("./workings").WorkOutDeps["wholeFile"];
  unreadParts?: import("./workings").WorkOutDeps["unreadParts"];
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
  citing: Pick<Citing, "citeQuote" | "locate">;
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
  /** Exact stored filenames for unrenamed non-web Documents in `documentIds` (#4043). */
  documentFileNames?(documentIds: readonly string[]): ReadonlyMap<string, string>;
  /** Live non-missing Documents among `documentIds` with unread visible parts, in one query (#3962). */
  unreadPartial?(documentIds?: readonly string[]): { id: string; name: string; notRead: string }[];
  /** The Documents among `documentIds` with no Passages to read, in that order (#3970). */
  withoutPassages?(
    documentIds: readonly string[],
  ): { id: string; name: string; status: DocumentStatus }[];
  /** The live Documents' names: what a Citation is shown with, when its Document was renamed since. */
  liveDocuments(): readonly LiveDocument[];
  /** Reads a Mind's Blocks, leaving it unloaded if it was. */
  mindBlocks<T>(mindId: string, look: (blocks: Y.XmlFragment) => T): T;
  /** Changes a Mind's Blocks in one Yjs transaction, stored and sent to its open windows. */
  editMind<T>(mindId: string, change: (blocks: Y.XmlFragment) => T): T;
  /**
   * `editMind` for a change that applies at once in a Note the agent wrote (#3371): one step the
   * User's Undo takes back, by `step`; null when it changed nothing.
   */
  editOwnMind<T>(
    mindId: string,
    change: (blocks: Y.XmlFragment) => T,
  ): { value: T; step: string | null };
  /** Saves a Checkpoint of a Mind as it is, just before an agent's change applies there. */
  checkpoint(mindId: string): void;
  /** Records AI use entries for outside-agent changes accepted on the core path (#3839). */
  recordAiUse?(inputs: RecordAiUseInput[]): void;
  /** Tells the windows of a Note an agent wrote, or changed at once (#3371). */
  noteChanged(change: AgentNoteChange): void;
  /** Reaches a mounted editable Note editor in the host window for lossless immediate writes (#3839). */
  openNoteEditor?: OpenNoteEditor;
  /** Awaited once an admitted Tool call starts, before it runs; tests hold a call open here. */
  beforeCall?(tool: AgentToolName, summary: string): Promise<void> | void;
  /** A Mind as Markdown, each Citation's footnote as `footnote` words it (see ../exports). */
  mindMarkdown(mindId: string, footnote: (attributes: Record<string, unknown>) => Footnote): string;
  /** A new, empty Mind in a Folder, or in none; with no `title`, its text names it. */
  createMind(title: string, folderId: string | null): Mind;
  /** How many Notes the pairing wrote since `since` (ISO 8601, UTC). */
  notesWrittenSince(pairingId: string, since: string): number;
  /** IncarnaMind's Answer to a Question from these Documents, on the default chat model. */
  answer(question: string, documentIds: string[], signal: AbortSignal): Promise<OutsideAnswer>;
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
  ): Judged<CheckTask>;
  /** Reads a workbook Note's resolved sheets and framing rows without drawing or altering tasks (#3974). */
  checkSheets?(
    mindId: string,
    documentIds: ReadonlySet<string>,
    libraryVersion?: string | null,
  ): Judged<{
    sheets: string[];
    framingSheets: string[];
    sheetFraming?: readonly SheetFramingInput[];
  }>;
  /** Core-owned per-task sheet delivery store shared across connections of a run (#3974). */
  sheetDelivery?: SheetDeliveryStore;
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
  ): Judged<LandedCheck>;
  /** Finalizes any sentences still awaiting repair from unretainable evidence when a check ends (#3961). */
  finalizeUnkept?(mindId: string, share?: CheckShare, runKey?: string): number;
  /** Clears per-run refusal history when a new check starts on the same connection (#3961). */
  clearOutsideRun?(runKey: string): void;
  /** Gives the sentences a drawn task holds with no result back to its share, for another draw. */
  giveBack(task: string, share: CheckShare, redoIds?: ReadonlySet<string>): void;
  /** Keeps a drawn task's first `kept` sentences and gives the rest back to its share. */
  trim(mindId: string, task: string, share: CheckShare, kept: number): void;
  /** Keeps only the listed sentence numbers on an own-check task (for bounded pages, #3941). */
  keepTaskOnly(mindId: string, task: string, ns: readonly number[]): void;
  /** Marks sentences that exceed one bounded result as Not checked ("too-long") (#3941). */
  markTooLong(
    mindId: string,
    documentIds: ReadonlySet<string>,
    agent: string,
    task: string,
    ns: readonly number[],
    libraryVersion?: string | null,
    share?: CheckShare,
  ): Judged<number>;
  /**
   * What a Note's checks found, sentence by sentence, as its check record lists them for an agent
   * that reaches `reach` and the Library lists at `libraryVersion` (null when it has no grant).
   */
  checkRecord(
    mindId: string,
    reach: ReadonlySet<string>,
    libraryVersion?: string | null,
  ): Promise<Pick<CheckRecord, "models" | "sentences"> & Partial<Pick<CheckRecord, "notChecked">>>;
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
  /** Whether what is written is checked as it lands (Settings › AI), else it waits for the User's Check. */
  checksWritten(): boolean;
  citations: AgentCitations;
  /** The connected AI program's result-size bound (#3941); defaults to `DEFAULT_RESULT_BOUND`. */
  resultBound?(pairingId: string): ResultBound;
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
    changes: readonly import("../exports/pptxPatch/deckChanges").DeckChange[];
    stillAllowed?: () => void;
  }): Promise<import("../decks/proposals").DeckProposal>;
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

/**
 * The Checks agents started (#3317): each Note's until a call has had its end, so a second call
 * joins it and one that stopped waiting still learns how it ended, and when each pairing started
 * one, by `clock`, for the hour's limit.
 */
export interface CheckRuns {
  running: Map<string, Promise<OutsideCheck>>;
  started: Map<string, number[]>;
  /**
   * Each AI's check of a Note it was asked for in chat, by pairing and Note, so another of its
   * connections carries it on (#3948).
   */
  direct: Map<string, DirectCheck>;
  /** How many of those checks began or gave a task, so which came first is known. */
  order: { last: number };
}

/** An AI's check of a Note asked for in chat, whichever of its connections it goes on in. */
export interface DirectCheck {
  /**
   * The tasks it handed out, the last given last, so a call that names one is of this check, with
   * the sentence each number of each named.
   */
  tasks: Map<string, Map<number, string>>;
  /**
   * Each sentence a report of it landed, with the id of the result that report put on it, or null
   * for one reported nothing to check, which a list of every sentence leaves out. The result stands
   * as its own while the sentence holds that id: any later check gives it another (#3948).
   */
  landed: Map<string, string | null>;
  /** Whether a report ended it; it is kept so a late report of it is still known as its own. */
  ended: boolean;
  /**
   * In a check of every sentence again (#3941), the sentences judged in it, by `lineId`, and the
   * sentence each number of each task named; `done` once every sentence was. `apart` names its
   * tasks apart from another such check's of the same sentences.
   */
  again?: {
    ids: Set<string>;
    byTask: Map<string, Map<number, string>>;
    done: boolean;
    apart: string;
  };
  /** For a check of every sentence again begun while a plain one was going on, that one. */
  over?: DirectCheck;
  /** When it began, in `CheckRuns.order`. */
  began: number;
  /** When each of its tasks was last given, in `CheckRuns.order`. */
  givenAt: Map<string, number>;
  /**
   * The checks of this Note by this AI that came before it, the latest first, so a report of one
   * heard late is still known as its own (#3948); past `DIRECT_CHECKS_BEFORE`, its report is
   * refused as a task IncarnaMind doesn't hold.
   */
  before: DirectCheck[];
}

export const createCheckRuns = (): CheckRuns => ({
  running: new Map(),
  started: new Map(),
  direct: new Map(),
  order: { last: 0 },
});

// ---------------------------------------------------------------------------
// Helpers

/** What `run` gives before the time limit or cancellation, otherwise null. */
async function within<T>(run: Promise<T>, ms: number, signal?: AbortSignal): Promise<T | null> {
  if (signal?.aborted) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel = () => {};
  const late = new Promise<null>((resolve) => {
    cancel = () => resolve(null);
    timer = setTimeout(cancel, ms);
    signal?.addEventListener("abort", cancel, { once: true });
  });
  try {
    return await Promise.race([run, late]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}

/** How a Check that sent something to the AI model ended. */
const SENT: ReadonlySet<string> = new Set(["checked", "failed", "cancelled"]);

const CLAIM_RESULTS = {
  // A supported sentence or a view is told only when one of its Citations isn't found: it needs a look.
  supported: "citation-not-found",
  ownView: "citation-not-found",
  unsupported: "unsupported",
  contradicted: "contradicted",
  notFound: "not-found",
  notChecked: "not-checked",
  needsRecheck: "needs-recheck",
  changed: "changed",
} as const satisfies Record<string, AgentCheckedClaim["result"]>;

/**
 * The rows of the Note's check card an agent is told sentences of, with the count the page gives
 * each, in the order `claims` lists them: what needs a look first, so the cap never hides it.
 */
const CLAIM_GROUPS: readonly (readonly [readonly CheckRow[], AgentCheckedClaim["group"]])[] = [
  [["look"], "needLook"],
  [["toCheck", "cantCheck"], "notChecked"],
  [["notYetCited"], "canBeCited"],
];

const READ_DOCUMENTS: Effect = { action: "read", scope: { kind: "documents" } };

/** Between a Passage's id and where a part ended inside it, in a part's `next` (#3941). */
const PIECE = "~";

/** Where a piece of a long Passage ends at or before `end`: after a sentence or a space when near. */
function pieceEnd(text: string, end: number): number {
  if (end >= text.length) return text.length;
  const near = Math.max(0, end - 200);
  for (let at = end; at > near; at--) {
    if (STOPS.has(text[at - 1] ?? "") || /\s/.test(text[at - 1] ?? "")) return at;
  }
  return end;
}

const clip = (text: string, max: number) =>
  text.length <= max ? text : `${safeSlice(text, max - 1).trimEnd()}…`;

const joinLeft = (...parts: (string | undefined)[]): string | undefined => {
  const kept = parts.filter((part): part is string => Boolean(part));
  return kept.length > 0 ? kept.join("\n") : undefined;
};

type AgentCheckRecord = Awaited<ReturnType<AgentAccessDeps["checkRecord"]>>;

/** A mark the User's wider or whole-Library check left says what Documents beyond the agent's Folders hold. */
const beyondReach = (item: AgentCheckRecord["sentences"][number]) =>
  item.scope.widened || item.scope.chosen != null || item.userLibrary === true;

/** Told as not checked, whatever the wider check found: what a Document it can't read holds stays there. */
const toldRow = (item: AgentCheckRecord["sentences"][number]): CheckRow | null =>
  beyondReach(item) ? "toCheck" : item.row;

/** A Citation the AI has something to do about: not found, unknown, unchecked, changed, or not attached. */
const needsLook = (citation: AgentCheckedCitation) =>
  citation.check !== "found" || citation.changed || citation.text !== undefined;

/** A Citation as a result tells it (#3941): its quote to its sentence, a Passage's text to its window. */
const brief = (citation: AgentCheckedCitation): AgentCheckedCitation => ({
  ...citation,
  quote: citation.quote === null ? null : clip(citation.quote, READY_QUOTE_CHARS),
  ...(citation.text !== undefined && { text: clip(citation.text, PASSAGE_CHARS + 200) }),
});

/** A text's sentences, each trimmed, line by line: a heading or list item is one of its own. */
export const sentencesOf = (text: string): string[] =>
  sentenceSpansOf(text).map((each) => each.text);

const HAN = /\p{Script=Han}/gu;

/** Folders in the order of their paths: each right after the one it is inside. */
function comparePaths(a: readonly string[], b: readonly string[]): number {
  for (let at = 0; at < Math.min(a.length, b.length); at++) {
    const order = (a[at] ?? "").localeCompare(b[at] ?? "");
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

/** Long enough to be a claim: four words, or ten Chinese characters. */
function makesAClaim(sentence: string): boolean {
  const han = sentence.match(HAN)?.length ?? 0;
  if (han >= 10) return true;
  return sentence.split(/\s+/).filter((word) => /\p{L}|\p{N}/u.test(word)).length >= 4;
}

/** The part of a Passage's text an agent gets: all of it, or `PASSAGE_CHARS` around `quote`. */
function excerptWindow(text: string, quote: string | null) {
  if (text.length <= PASSAGE_CHARS) return { start: 0, end: text.length };
  const at = quote ? Math.max(0, text.indexOf(quote)) : 0;
  const centre = at + (quote?.length ?? 0) / 2;
  const start = Math.max(
    0,
    Math.min(text.length - PASSAGE_CHARS, Math.round(centre - PASSAGE_CHARS / 2)),
  );
  return { start, end: start + PASSAGE_CHARS };
}

function excerpt(text: string, quote: string | null): string {
  const { start, end } = excerptWindow(text, quote);
  if (start === 0 && end === text.length) return text;
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

/**
 * The sentence of a Passage that holds the most of the search's words; the first on a tie. When
 * only a heading or another short line holds one, that line, so the result is placed where it is.
 */
function bestSentence(text: string, terms: readonly string[]): string | null {
  const sentences = sentencesOf(text);
  let best: string | null = null;
  let bestScore = -1;
  for (const sentence of sentences) {
    if (!makesAClaim(sentence)) continue;
    const score = matchingTerms(terms, sentence).length;
    if (score > bestScore) {
      best = sentence;
      bestScore = score;
    }
  }
  if (bestScore <= 0) {
    best = sentences.find((sentence) => matchingTerms(terms, sentence).length > 0) ?? best;
  }
  return best === null ? null : clip(best, READY_QUOTE_CHARS).replace(/…$/, "");
}

/**
 * The sentences of `texts` that make a claim with no Citation `counts`, returning at most
 * `MAX_UNCITED` and how many more were omitted. Headings and table rows aren't claims of their own.
 */
function uncitedIn(
  texts: readonly string[],
  counts: (token: string) => boolean,
): { listed: string[]; more: number } {
  const CITED = "\u0000";
  const all = texts
    .flatMap((each) =>
      sentencesOf(
        marksBeforeTheirStop(
          citationMarks(
            each
              .replace(/^#{1,6}\s.*$/gm, "")
              .replace(/^\s*\|.*$/gm, "")
              .replace(/^\s*(?:>\s*)*(?:[-*+]|\d{1,9}[.)])?\s+/gm, ""),
            counts,
            CITED,
          ),
          CITED,
        ),
      ),
    )
    .filter((sentence) => !sentence.includes(CITED) && makesAClaim(sentence));
  return {
    listed: all.slice(0, MAX_UNCITED).map((sentence) => clip(sentence, 200)),
    more: Math.max(0, all.length - MAX_UNCITED),
  };
}

/**
 * A draft's words without its pictures, its charts' blocks and its tabs' titles, which make no
 * claim to cite.
 */
function proseOf(text: string): string {
  const kept: string[] = [];
  let fence: string | null = null;
  for (const line of holdPictures(openTabs(text)).text.replace(HELD_PICTURE, "").split("\n")) {
    if (fence !== null) {
      const trimmed = line.trim();
      if (trimmed.startsWith(fence) && trimmed.replaceAll(fence[0] ?? "", "") === "") fence = null;
      continue;
    }
    const opens = /^ {0,3}(`{3,}|~{3,})[ \t]*(\S*)/.exec(line);
    if (opens?.[1] && (opens[2] === CHART_FENCE || opens[2] === TAB_FENCE)) fence = opens[1];
    else kept.push(line);
  }
  return kept.join("\n");
}

/**
 * A new Note's Blocks under its title, as a Note written in the window is named by its title
 * heading, so the name follows the heading whoever changes it (#3378). A text that begins with a
 * heading 1, or with a heading in the words of `title`, keeps it as its title; any other gets
 * `title` as its heading above it, as the page shows no title of its own (#3466). A text in tabs
 * begins inside its first, and so does a title heading written above it (#3414). `named`: the
 * Note takes `title` as its own name, its heading being in other words.
 */
function underItsTitle(
  title: string,
  made: readonly NodeJSON[],
): { nodes: NodeJSON[]; named: boolean } {
  const [above, start] = made;
  const nodes =
    above?.type === "heading" && above.attrs?.level === 1 && start?.type === NOTE_TAB_NODE
      ? [start, above, ...made.slice(2)]
      : [...made];
  const opens = nodes[0]?.type === NOTE_TAB_NODE ? 1 : 0;
  const first = nodes[opens];
  const ownHeading = first?.type === "heading";
  const titleHeading = ownHeading && first.attrs?.level === 1 && (first.content?.length ?? 0) > 0;
  const titled =
    titleHeading ||
    (ownHeading &&
      comparableName((first.content ?? []).map((each) => each.text ?? "").join("")) ===
        comparableName(title));
  const heading: NodeJSON = {
    type: "heading",
    attrs: { level: 1 },
    content: [{ type: "text", text: title, marks: [{ type: GENERATED_MARK }] }],
  };
  return {
    nodes: titled ? nodes : [...nodes.slice(0, opens), heading, ...nodes.slice(opens)],
    named: titled && !titleHeading,
  };
}

// Scanned by hand, never by a pattern that backtracks: a draft runs to `MAX_DRAFT_CHARS`, and a
// long run of spaces or full stops with no token after it took a pattern seconds (#3378).

/**
 * `text` with each token that `counts` as `mark`, and each that doesn't gone, each with the spaces
 * before it, as the sentence reads without it.
 */
function citationMarks(text: string, counts: (token: string) => boolean, mark: string): string {
  let out = "";
  let at = 0;
  for (const match of text.matchAll(CITATION_TOKEN)) {
    let end = match.index;
    while (end > at && (text[end - 1] === " " || text[end - 1] === "\t")) end--;
    out += text.slice(at, end) + (counts(match[1] ?? "") ? mark : "");
    at = match.index + match[0].length;
  }
  return out + text.slice(at);
}

const STOPS = new Set([".", "!", "?", "。", "！", "？"]);
const CLOSERS = new Set(['"', "'", "”", "’", ")", "]"]);

/**
 * `text` with each `mark` written after a sentence's full stop moved before it: a Citation there
 * cites that sentence, not the next.
 */
function marksBeforeTheirStop(text: string, mark: string): string {
  let out = "";
  let copied = 0;
  let at = 0;
  while (at < text.length) {
    if (!STOPS.has(text.charAt(at))) {
      at++;
      continue;
    }
    let end = at;
    while (STOPS.has(text.charAt(end))) end++;
    while (CLOSERS.has(text.charAt(end))) end++;
    let marked = end;
    while (marked < text.length && text.charAt(marked) === mark) marked++;
    if (marked > end) {
      out += text.slice(copied, at) + text.slice(end, marked) + text.slice(at, end);
      copied = marked;
    }
    at = marked;
  }
  return out + text.slice(copied);
}

/** A change as asked, its paragraph's name read but not yet found in the Note. */
type AskedChange =
  | { kind: "rewrite"; name: string; n: number; text: string }
  | { kind: "remove"; name: string; n: number }
  | { kind: "add"; name: string; n: number | null; end?: true; text: string };

/** "¶3", "¶3+", "¶+" or "¶end+"; "¶3✓", as read_mind marks this run's own change, is ¶3. */
const PARAGRAPH_NAME = /^¶(?:(\d{1,5})[✓✗]?(\+?)|(end)\+|\+)$/;

/** A message in the interface language. */
type Say = (key: MessageKey, params?: MessageParams) => string;

/** A change's text: non-empty words without call markup, returning trimmed text and counted chars. */
function changeText(value: unknown, name: string, t: Say): { text: string; chars: number } {
  if (typeof value !== "string" || value.trim() === "") {
    throw invalidNoteWrite(t, "empty-text", "agents.propose.text", { name });
  }
  refuseCallMarkup(value, "text", t);
  return { text: value.trim(), chars: value.length - inlinePictureChars(value) };
}

/** Text that holds the call's own markup is a malformed call's, never words for the Note (#3476). */
function refuseCallMarkup(value: string, argument: string, t: Say): void {
  const markup = callMarkupIn(value, argument);
  if (markup !== null) {
    throw invalidNoteWrite(t, "markup", "agents.problem.callMarkup", { argument, markup });
  }
}

function parseChanges(value: unknown, t: Say, lastName?: () => string | null): AskedChange[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_CHANGES) {
    throw invalidNoteWrite(t, "change-count", "agents.propose.list", { max: MAX_CHANGES });
  }
  let totalChars = 0;
  return value.map((entry): AskedChange => {
    const change = isRecord(entry) ? entry : {};
    const name = typeof change.paragraph === "string" ? change.paragraph.trim() : "";
    const read = PARAGRAPH_NAME.exec(name);
    if (!read) {
      const last = lastName?.() ?? null;
      throw new InvalidNoteWrite(
        last !== null
          ? t("agents.propose.name.last", { name: clip(name, 20), last })
          : t("agents.propose.name", { name: clip(name, 20) }),
        "paragraph",
      );
    }
    const n = read[1] === undefined ? null : Number(read[1]);
    if (change.remove !== undefined && typeof change.remove !== "boolean") {
      throw invalidNoteWrite(t, "paragraph", "agents.propose.removeChoice");
    }
    if (change.remove === true) {
      if (n === null || read[2] === "+" || change.text !== undefined) {
        throw invalidNoteWrite(t, "paragraph", "agents.propose.removeOnly", { name });
      }
      return { kind: "remove", name, n };
    }
    const { text: written, chars } = changeText(change.text, name, t);
    totalChars += chars;
    if (totalChars > MAX_CHANGE_CHARS) {
      throw invalidNoteWrite(t, "too-long", "agents.propose.textTooLong", {
        max: MAX_CHANGE_CHARS,
      });
    }
    const isEnd = read[3] === "end";
    if (isEnd) return { kind: "add", name, n: null, end: true, text: written };
    if (n === null || read[2] === "+") return { kind: "add", name, n, text: written };
    return { kind: "rewrite", name, n, text: written };
  });
}

/**
 * A paragraph's words as plain text, as the window reads a Block for a selection
 * (src/renderer/src/ownAiInNote.ts): no Markdown, a line break as a space, and each Citation or
 * footnote as one mark, so a change that drops one is a change there.
 */
const plainWords = (markdown: string) =>
  plainText(
    markdown
      .replace(/\\\n/g, "\n")
      .replace(CITATION_TOKEN, NODE_CHARACTER)
      .replace(HANDLE, NODE_CHARACTER),
  ).replace(/\s+/g, " ");

/**
 * Whether every change stays inside the words the User selected (ADR-0034): each one rewrites a
 * paragraph the selection is in and leaves its words outside the selection as they were, as plain
 * text, so bold or shorter is inside. The spacing right next to the selection may change with it:
 * a figure written out in Chinese characters drops the spaces around it. A new paragraph, a
 * removed one not selected whole, or words read differently from the window's (`before` and
 * `after` not found where they were) is not.
 */
function insideSelection(
  placed: readonly NamedChange[],
  note: NamedNote,
  selection: readonly SelectedInBlock[],
): boolean {
  const selected = new Map(selection.map((each) => [each.blockId, each]));
  return placed.every((change) => {
    if (change.kind === "add") return false;
    const paragraph = note.paragraphs[change.at];
    const kept = paragraph && selected.get(paragraph.blockId);
    if (!paragraph || !kept) return false;
    const before = kept.before.replace(/\s+/g, " ").trimStart();
    const after = kept.after.replace(/\s+/g, " ").trimEnd();
    const was = plainWords(paragraph.text);
    if (!was.startsWith(before) || !was.endsWith(after)) return false;
    if (change.kind === "remove") return before === "" && after === "";
    const now = plainWords(change.text);
    const words = { before: before.trimEnd(), after: after.trimStart() };
    return (
      now.length >= words.before.length + words.after.length &&
      now.startsWith(words.before) &&
      now.endsWith(words.after)
    );
  });
}

/** Whether a conversation-originated change applies straight in under the active front selection. */
function askedChangeApplies(
  front: { selection: readonly SelectedInBlock[] | null } | null,
  placed: readonly NamedChange[],
  note: NamedNote,
): boolean {
  return (
    front !== null && (front.selection === null || insideSelection(placed, note, front.selection))
  );
}

interface ChangeCounts {
  changed: number;
  added: number;
  removed: number;
  tables: number;
  tablesRemoved: number;
}

const NONE_COUNTED: ChangeCounts = {
  changed: 0,
  added: 0,
  removed: 0,
  tables: 0,
  tablesRemoved: 0,
};

/** Every non-table paragraph/heading change removes whole Blocks and adds or edits none. */
function removesOnlyParagraphs(kinds: readonly ChangeKind[]): boolean {
  let removed = false;
  for (const kind of kinds) {
    if (kind === "table-added" || kind === "table-removed" || kind === "kept") continue;
    if (kind === "removed" || kind === "title-removed") removed = true;
    else return false;
  }
  return removed;
}

/** A change's paragraphs and tables as the line and Note card count them. */
function countsOf(kinds: readonly ChangeKind[]): ChangeCounts {
  const total = countChanged(kinds);
  const added = addsOnly(kinds) ? total : 0;
  const tablesAdded = kinds.filter((kind) => kind === "table-added").length;
  const tablesRemoved = kinds.filter((kind) => kind === "table-removed").length;
  return {
    changed: added > 0 ? 0 : total,
    added,
    removed: removesOnlyParagraphs(kinds) ? total : 0,
    tables: tablesAdded + tablesRemoved,
    tablesRemoved,
  };
}

/** What the changes of these requests in a Note count, each as it counts alone (`countsOf`). */
function countedBy(blocks: Y.XmlFragment, requests: Iterable<string>): ChangeCounts {
  const total = { ...NONE_COUNTED };
  for (const request of requests) {
    const each = countsOf(changeKinds(blocks, (ref) => ref.request === request));
    total.changed += each.changed;
    total.added += each.added;
    total.removed += each.removed;
    total.tables += each.tables;
    total.tablesRemoved += each.tablesRemoved;
  }
  return total;
}

/** Whether every change is an add that can land in an empty Note without a prior read (#4033). */
const isFirstWriteAddOnly = (changes: readonly AskedChange[]): boolean =>
  changes.every(
    (change) =>
      change.kind === "add" && (change.end === true || change.n === null || change.n === 0),
  );

/** The changes, each for the named paragraph it is for, by its place in `note`. */
function placeChanges(asked: readonly AskedChange[], note: NamedNote, t: Say): NamedChange[] {
  const titled = note.paragraphs[0]?.name === "¶0";
  const count = note.paragraphs.length - (titled ? 1 : 0);
  const last = note.paragraphs.at(-1)?.name ?? null;
  const endN = last !== null ? Number(last.slice(1)) : 0;
  const named = new Set<number>();
  let before: number | null = null;
  return asked.map((change): NamedChange => {
    const n = change.kind === "add" && change.end ? endN : (change.n ?? before ?? endN);
    const at = note.paragraphs.findIndex((paragraph) => paragraph.name === `¶${n}`);
    if (at < 0) {
      // "¶0+" adds at the top, in a Note with no title as in one with nothing yet (#3747).
      if (n === 0 && change.kind === "add") {
        before = n;
        return { kind: "add", after: null, text: change.text };
      }
      throw new InvalidNoteWrite(
        note.paragraphs.length === 0
          ? t("agents.propose.noParagraphs", { name: change.name })
          : titled && count === 0
            ? t("agents.propose.outOfRange.titleOnly", { name: change.name })
            : t(titled ? "agents.propose.outOfRange.titled" : "agents.propose.outOfRange", {
                name: change.name,
                count,
              }),
        "paragraph",
      );
    }
    before = n;
    if (change.kind === "add") return { kind: "add", after: at, text: change.text };
    if (named.has(at)) {
      throw invalidNoteWrite(t, "paragraph", "agents.propose.twice", { name: change.name });
    }
    named.add(at);
    return change.kind === "remove"
      ? { kind: "remove", at }
      : { kind: "rewrite", at, text: change.text };
  });
}

/** A sentence a phrase search looks in, with the Passage it is read from and its handle's span. */
interface CountedDocument {
  version: string;
  /** Each Passage by its place and a fingerprint of its words: a new version renumbers them all. */
  passages: readonly { position: number; words: string }[];
}

function samePlan(a: PartPlan, b: PartPlan): boolean {
  return JSON.stringify([a.ids, a.plan]) === JSON.stringify([b.ids, b.plan]);
}

/** A short fingerprint of a Passage's words, to tell one that changed from one only stored again. */
function wordsPrint(text: string): string {
  let hash = 0x811c9dc5;
  for (let at = 0; at < text.length; at += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(at), 0x01000193);
  }
  return `${text.length}:${(hash >>> 0).toString(36)}`;
}

/** The Documents a plan's parts were asked for by. */
type PartsAsked = { folderId: string } | { documentIds: string[] };

/** Parts of many Documents as planned, and the Documents read when they were (#3970). */
export interface PartPlan {
  /** What a part names it by: random, so one from before the app started again names no other. */
  handle: string;
  asked: PartsAsked;
  /** Whether its Passages are served, and were weighed, with their sentences' handles. */
  cited: boolean;
  /** Counted by `list_minds`, which counts again what changed since. */
  listed: boolean;
  ids: readonly string[];
  /** Each Document's name as counted, to say which one is gone since. */
  names: ReadonlyMap<string, string>;
  plan: PartSegment[][];
  /** Each Document split over parts as counted: its version, and its Passages' words in order. */
  split: ReadonlyMap<string, CountedDocument>;
  /** Each Document's last Passage as counted, and its length: what is past it grew since. */
  ends: ReadonlyMap<string, { position: number; chars: number }>;
  /** The split Documents a part has named as changed before it: each once a plan. */
  reread: Set<string>;
  /** Outer plan's `later` target for Documents whose passages after `segment.to` live in later outer parts (#3948). */
  continued?: ReadonlyMap<string, LaterParts | undefined>;
  /** Outer plan's target when this plan continues an overflowing stored part (#3948). */
  parentAsked?: PartsAsked;
  /** Its whole text's size by the estimate: from `ONE_READ_TOKENS` its parts are read a few at a time. */
  tokens: number;
}

/** Parts of a plan, `from` to `to`. */
interface PartRange {
  from: number;
  to: number;
}

/** Later parts of the plan named by `plan`, which hold the rest of a Document. */
interface LaterParts extends PartRange {
  plan: string;
  /** The plan's whole text is `ONE_READ_TOKENS` or more: an answer may go without them, and says so. */
  beyondOneRead: boolean;
}

/**
 * What a read says of a Document it gives (#3970): all of it; its end, after what came before or
 * what `parts` gave; the rest in later `parts`; or `count` more Passages by `next`, then the rest
 * in later `parts` or none.
 */
type DocumentState =
  | { kind: "whole" }
  | { kind: "end" }
  | { kind: "endAfter"; parts: PartRange }
  | { kind: "later"; parts: LaterParts }
  | { kind: "nextLater"; count: number; parts: LaterParts }
  | { kind: "next"; count: number; total: number };

/** A number as long as a state's numbers get: a plan holds fewer Passages than this. */
const WIDEST = 99_999;

/** How long a plan's handle is: random, among 32 to the power of it. */
const PLAN_HANDLE_LENGTH = 6;
const SOME_PLAN = "p".repeat(PLAN_HANDLE_LENGTH);

const ANY_STATE: readonly DocumentState[] = [
  { kind: "whole" },
  { kind: "end" },
  { kind: "endAfter", parts: { from: 1, to: 2 } },
  ...[false, true].flatMap((beyondOneRead): DocumentState[] => [
    { kind: "later", parts: { from: 1, to: 2, plan: SOME_PLAN, beyondOneRead } },
    { kind: "nextLater", count: 0, parts: { from: 1, to: 2, plan: SOME_PLAN, beyondOneRead } },
  ]),
  { kind: "next", count: 0, total: 0 },
];

const larger = (a: JsonSize, b: JsonSize): JsonSize => ({
  wide: Math.max(a.wide, b.wide),
  other: Math.max(a.other, b.other),
  ascii: Math.max(a.ascii, b.ascii),
  bytes: Math.max(a.bytes, b.bytes),
});

/** The Transcript versions whose text before each Passage one connection keeps counted. */
const MAX_COUNTED_VERSIONS = 8;

/** A Passage a part gives, and the window of its text it gives. */
interface PartEntry {
  passage: WindowedPassage;
  window: { start: number; end: number };
  /** Overlap-trimmed start of this Passage's required span for full-read tracking (#3977). */
  requiredStart?: number;
  /** The rest of a Passage that grew past its counted end, after the planned window of it. */
  rest?: true;
}

/** Entries in reading order, a Passage's planned window and its rest joined into one. */
function joinedWindows(entries: readonly PartEntry[]): PartEntry[] {
  const joined: PartEntry[] = [];
  for (const entry of entries) {
    const before = joined.at(-1);
    if (
      before?.passage.passageId === entry.passage.passageId &&
      before.window.end === entry.window.start
    ) {
      joined[joined.length - 1] = {
        passage: before.passage,
        window: { start: before.window.start, end: entry.window.end },
        ...(before.requiredStart !== undefined && { requiredStart: before.requiredStart }),
      };
    } else {
      joined.push(entry);
    }
  }
  return joined;
}

interface PhraseSentence extends PlacedSentence {
  from: WindowedPassage;
  span: PassageSentenceSpan | null;
}

/** A Document with no Passages to read, and why in a word (#3970). */
interface Unread {
  id: string;
  name: string;
  why: "reading" | "failed" | "noText";
}

const UNREAD_WHY = ["reading", "failed", "noText"] as const;
/** The statuses of a Document whose text is still to come. */
const BEING_READ: ReadonlySet<DocumentStatus> = new Set([
  "queued",
  "extracting",
  "waiting-for-model",
  "embedding",
]);
/** How long a phrase search scans before it lets a Stop through. */
const PHRASE_SCAN_SLICE_MS = 50;
/** How many Documents not read a line names before it counts the rest. */
const MAX_UNREAD_NAMED = 10;
/** The Passages read at a time past a Document's counted end, while a part still has room. */
const TAIL_BATCH = 32;
/**
 * The most Documents read after a part was counted that the part gives by id; past it, the part
 * says how to count every part anew.
 */
const MAX_SINCE_IDS = 50;
/** The most of each name such a line shows. */
const MAX_UNREAD_NAME = 100;

/** What a call returns, with what its activity row says of it. */
interface Done<T> {
  result: T;
  count: number | null;
  documentIds: string[];
  /** Extra Document ids whose names, excerpts or check reasons appeared in the result (#4050). */
  disclosedDocumentIds?: string[];
  /** True when a shown result rested on an unknown read set (safe side under a wall, #4050). */
  readsUnknown?: boolean;
  effects?: Effect[];
  /** The request the call read (`read_request`). */
  requestId?: string;
  /** What its activity line says, when only the call knows (`read_request`: the names it gave). */
  summary?: string;
  /** The file it saved in the Output location, for the step a Note's conversation shows (#3751). */
  saved?: AgentSavedFile;
  /** A check's rules this result gave, or its rules alone with no sentence beside them (#3948). */
  rules?: { mindId: string; sent?: JudgingRules; alone?: boolean };
  /** The file it handed over to the Library, for the step a Note's conversation shows (#3653). */
  handed?: AgentHandedFileInfo;
  /** Bounded Document names and total count for a multi-Document read step (#3977). */
  readBatch?: NoteReadBatch;
  /** Continuation and restart cursors for a `read_passages` call, used if delivery is cut (#3948). */
  readCursor?: { next?: string; restart?: string };
  /** `check_mind_yourself` found no unchecked sentences left to judge. */
  nothingLeft?: true;
  /** Exact Document coverage delivered by read Tools during this call (#3977). */
  reads?: readonly RunCallRead[];
  /** Confirmed Folder or Document list declared by the AI through this call (#3977). */
  declared?: RunCallDeclaredScope;
  /** True when a multi-purpose Tool (`run_analysis`, `list_minds`) actually touched Documents (#3977). */
  touchedDocuments?: boolean;
  /** Proposal request id, counts, and touched Block ids of a `propose_changes` call, for Note cards and Open. */
  changeRequest?: string;
  heldRequests?: { request: string; count: number }[];
  changeCounts?: ChangeCounts;
  changeFilled?: true;
  blockIds?: string[];
  /** Published or updated Canvas id and version (`publish_canvas`, `update_canvas`). */
  canvasId?: string;
  canvasVersion?: number;
  /** Saved or handed agent file id and version (`save_as_word`, `hand_over_file`). */
  fileId?: string;
  fileVersion?: number;
  /** The bound its result is fitted to, when not the connection's own: a part's (#3970). */
  bound?: ResultBound;
  checkReport?: CheckReportUsage;
  usageMeta?: {
    mindId?: string | null;
    isContinuation?: boolean;
    askedCheckHolds?: boolean;
    fixAskMindId?: string | null;
  };
}

type ReachDeps = Pick<
  AgentAccessDeps,
  | "folders"
  | "wallOf"
  | "foldersInScope"
  | "foldersInside"
  | "mindBlocks"
  | "duplicatedFrom"
  | "exampleNotes"
  | "lent"
  | "handedPairing"
>;

/** The examples a connection reads because the User asked it in them (#3791). */
export interface Lent {
  mindIds: ReadonlySet<string>;
  documentIds: readonly string[];
}

const NOTHING_LENT: Lent = { mindIds: new Set(), documentIds: [] };

type LendDeps = Pick<
  AgentAccessDeps,
  "exampleNotes" | "exampleDocuments" | "requests" | "minds" | "folders" | "wallOf" | "documentsIn"
>;

/**
 * The examples the User lent a pairing by asking it in one (#3791), the one rule for what a lend
 * reaches: an example's Note and its own Documents, never a Transcript (`documentsForPairing`).
 * Lent are the Note a run was started from (its input, or a Check pressed in it) while that run
 * lasts, each Note a request the pairing keeps names, and `askedIn`, the Note the User is about to
 * ask it in. No share of Folders reaches an example in no Folder; asking in it is what shares it.
 * An example the User moved behind a work wall, or its Documents there, is never lent: a wall is
 * shared only on its own. A pairing given no Folders reads nothing, so it is lent nothing.
 */
export function lentExamples(
  deps: LendDeps,
  pairing: Pick<AdmittedPairing, "id" | "folderIds">,
  { grant, askedIn = null }: { grant?: RunGrant; askedIn?: string | null } = {},
): Lent {
  if (pairing.folderIds.length === 0) return NOTHING_LENT;
  const examples = deps.exampleNotes();
  if (examples.length === 0) return NOTHING_LENT;
  const front =
    grant?.kind === "conversation"
      ? grant.front.mindId
      : grant?.kind === "check"
        ? (grant.reply?.scopeMindId ?? grant.mindId)
        : null;
  const walled = (folderId: string | null) => folderId !== null && deps.wallOf(folderId) !== null;
  const folderOf = new Map(deps.minds().map((mind) => [mind.id, mind.folderId]));
  const asked = examples.filter(
    (mindId) =>
      !walled(folderOf.get(mindId) ?? null) &&
      (mindId === front ||
        mindId === askedIn ||
        deps.requests.forMind(mindId).some((request) => request.pairingId === pairing.id)),
  );
  if (asked.length === 0) return NOTHING_LENT;
  const walls = deps
    .folders()
    .filter((folder) => walled(folder.id))
    .map((folder) => folder.id);
  const behindWalls = new Set(walls.length === 0 ? [] : deps.documentsIn(walls));
  return {
    mindIds: new Set(asked),
    documentIds: asked
      .flatMap((mindId) => deps.exampleDocuments(mindId) ?? [])
      .filter((documentId) => !behindWalls.has(documentId)),
  };
}

/** The pairing was given all of the User's Documents and Notes, those added later too (#3544). */
export const sharesAll = (pairing: Pick<AdmittedPairing, "folderIds">): boolean =>
  pairing.folderIds.includes(ALL_SHARED_ID);

/**
 * Everything a pairing reaches, by Folder (#3394): each Folder it was granted, as walls allow, with
 * the Folders inside it up to the next wall, and `NOT_IN_A_FOLDER_ID` when it was granted that.
 * Given all, every Folder outside a wall now, and `NOT_IN_A_FOLDER_ID` (#3544). Its Documents and
 * its Notes are those in these Folders, and a meeting goes with its Note.
 */
export function reachedFolders(deps: ReachDeps, pairing: AdmittedPairing): Set<string> {
  if (sharesAll(pairing)) {
    return new Set([
      ...deps
        .folders()
        .filter((folder) => deps.wallOf(folder.id) === null)
        .map((folder) => folder.id),
      NOT_IN_A_FOLDER_ID,
    ]);
  }
  return new Set(
    deps
      .foldersInScope(pairing.folderIds)
      .flatMap((id) => (id === NOT_IN_A_FOLDER_ID ? [id] : deps.foldersInside(id))),
  );
}

/**
 * The Folders a pairing's reach is named by, as the User granted them: given all, those of the
 * Folders it reaches that are inside none of them, a Folder inside one being part of it.
 */
function grantedFolders(deps: ReachDeps, pairing: AdmittedPairing): string[] {
  if (!sharesAll(pairing)) return deps.foldersInScope(pairing.folderIds);
  const reached = reachedFolders(deps, pairing);
  return deps
    .folders()
    .filter(
      (folder) =>
        reached.has(folder.id) && (folder.parentId === null || !reached.has(folder.parentId)),
    )
    .map((folder) => folder.id);
}

/**
 * Whether the pairing wrote this Mind, as `create_mind` records it in the Mind. A copy carries
 * the record, so it holds only for the Mind it names; one that names none, kept before records
 * did, holds for a Mind that is no copy, as a duplicate is the one way a Mind's content is
 * copied into another (#3364).
 */
function pairingWrote(deps: ReachDeps, pairing: AdmittedPairing, mindId: string): boolean {
  const handed = deps.handedPairing?.(mindId);
  if (handed !== undefined && handed !== null) return handed === pairing.id;
  const writer = deps.mindBlocks(mindId, (blocks) =>
    blocks.doc ? noteWriterOf(blocks.doc) : null,
  );
  if (writer?.pairingId !== pairing.id) return false;
  return writer.mindId === undefined
    ? deps.duplicatedFrom(mindId) === null
    : writer.mindId === mindId;
}

/**
 * Whether `read_mind` reads this Mind for the pairing: an example the User lent it, in a Folder it
 * reaches, or in none when it wrote it there, or when it was given all and the Mind is no
 * example's. `reached`: the pairing's `reachedFolders`, when the caller has them.
 */
export const pairingReaches = (
  deps: ReachDeps,
  pairing: AdmittedPairing,
  mind: Mind,
  reached: ReadonlySet<string> = reachedFolders(deps, pairing),
): boolean =>
  filedReach(deps, pairing, mind, reached) || deps.lent?.(pairing).mindIds.has(mind.id) === true;

/** Whether the pairing reaches this Mind by where the User filed it and what they shared, lent or not. */
const filedReach = (
  deps: ReachDeps,
  pairing: AdmittedPairing,
  mind: Mind,
  reached: ReadonlySet<string>,
): boolean => {
  if (mind.folderId !== null) return reached.has(mind.folderId);
  if (!reached.has(NOT_IN_A_FOLDER_ID)) return false;
  return sharesAll(pairing)
    ? !deps.exampleNotes().includes(mind.id)
    : pairingWrote(deps, pairing, mind.id);
};

/**
 * The Documents filed in these Folders, of those the pairing reaches, a Transcript among them only
 * while the pairing reaches its Note: its words are its Note's (#3384, #3394). `reached`: the
 * pairing's `reachedFolders`, when the caller has them.
 */
export function documentsForPairing(
  deps: AgentAccessDeps,
  pairing: AdmittedPairing,
  folderIds: readonly string[],
  reached: ReadonlySet<string> = reachedFolders(deps, pairing),
): string[] {
  const documentIds = deps.documentsIn(folderIds);
  const held = deps.noteTranscripts();
  if (held.length === 0) return documentIds;
  const minds = new Map(deps.minds().map((mind) => [mind.id, mind]));
  const apart = new Set(
    held
      .filter(({ mindId }) => {
        const mind = minds.get(mindId);
        // No Note it wrote is older than the pairing, which spares reading the others' records. A
        // lend never reaches a Transcript: its words are the User's, never the example's (#3791).
        return (
          !mind ||
          (mind.folderId === null && !sharesAll(pairing) && mind.createdAt < pairing.createdAt) ||
          !filedReach(deps, pairing, mind, reached)
        );
      })
      .map(({ documentId }) => documentId),
  );
  return documentIds.filter((id) => !apart.has(id));
}

/** The Documents a pairing reads: those its Folders hold, and those lent to it (`lentExamples`). */
export const documentsReadBy = (
  deps: AgentAccessDeps,
  pairing: AdmittedPairing,
  reached: ReadonlySet<string> = reachedFolders(deps, pairing),
): Set<string> =>
  new Set([
    ...documentsForPairing(deps, pairing, [...reached], reached),
    ...(deps.lent?.(pairing).documentIds ?? []),
  ]);

/**
 * Resolves a deck (by `documentId` or a handed file's `fileId`) if the pairing reaches it:
 * - Ordinary source decks follow `documentsForPairing` (honoring Matter walls).
 * - Handed-over decks are reached ONLY by the pairing that handed them over AND only while
 *   the Document's current Folder placement stays inside the pairing's reached Folders (#149 S8).
 */
export function deckReachedByPairing(
  deps: AgentAccessDeps,
  pairing: AdmittedPairing,
  documentId: string,
  reached: ReadonlySet<string> = reachedFolders(deps, pairing),
): { id: string; name: string; kind: string; contentHash?: string } | null {
  const doc = deps.deckDocument?.(documentId) ?? null;
  if (!doc) return null;
  const info = {
    id: doc.id,
    name: doc.name,
    kind: doc.kind,
    ...(doc.contentHash !== undefined && { contentHash: doc.contentHash }),
  };
  if (doc.handed) {
    if (doc.handed.pairingId !== pairing.id) return null;
    const placementReached =
      doc.currentFolderIds.length > 0
        ? doc.currentFolderIds.every((folderId) => reached.has(folderId))
        : reached.has(NOT_IN_A_FOLDER_ID);
    return placementReached ? info : null;
  }
  if (
    deps.lent?.(pairing).documentIds.includes(doc.id) ||
    documentsForPairing(deps, pairing, [...reached], reached).includes(doc.id)
  ) {
    return info;
  }
  return null;
}

/**
 * Whether the User has a Folder, a Document or a Note the pairing doesn't reach (#3544): the one
 * thing an agent is told of what it wasn't given, never which, how many or of what kind. The
 * examples, Recently deleted and the files agents hand over count for nothing: no share reaches
 * them. A meeting's Transcript counts as its Note does.
 */
export function holdsMore(
  deps: AgentAccessDeps,
  pairing: AdmittedPairing,
  reached: ReadonlySet<string> = reachedFolders(deps, pairing),
): boolean {
  if (deps.folders().some((folder) => !reached.has(folder.id))) return true;
  if (!reached.has(NOT_IN_A_FOLDER_ID)) {
    const transcripts = new Set(deps.noteTranscripts().map((each) => each.documentId));
    if (deps.documentsIn([NOT_IN_A_FOLDER_ID]).some((id) => !transcripts.has(id))) return true;
  }
  const examples = new Set(deps.exampleNotes());
  return deps
    .minds()
    .some(
      (mind) =>
        mind.folderId === null &&
        isListedMind(mind) &&
        !examples.has(mind.id) &&
        !pairingReaches(deps, pairing, mind, reached),
    );
}

/**
 * Whether live, un-walled built-in example Documents exist in the Library while this pairing
 * reaches no Documents of its own (#3918): lets the AI explain why the sidebar counts examples
 * without changing what is lent or triggering `notShared` (which sends the User to Settings).
 */
function hasUnlentExamples(
  deps: AgentAccessDeps,
  pairing: AdmittedPairing,
  reached: ReadonlySet<string> = reachedFolders(deps, pairing),
): boolean {
  const examples = deps.exampleNotes();
  if (examples.length === 0) return false;
  if ((deps.lent?.(pairing).documentIds.length ?? 0) > 0) return false;
  if (documentsForPairing(deps, pairing, [...reached], reached).length > 0) return false;
  const walled = (folderId: string | null) => folderId !== null && deps.wallOf(folderId) !== null;
  const minds = new Map(deps.minds().map((mind) => [mind.id, mind]));
  const walls = deps
    .folders()
    .filter((folder) => walled(folder.id))
    .map((folder) => folder.id);
  const behindWalls = new Set(walls.length === 0 ? [] : deps.documentsIn(walls));
  for (const mindId of examples) {
    const mind = minds.get(mindId);
    if (!mind || walled(mind.folderId)) continue;
    const docs = (deps.exampleDocuments(mindId) ?? []).filter((id) => !behindWalls.has(id));
    if (docs.length > 0 && deps.documentsNamed(docs).length > 0) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// The implementation

/**
 * `read`, its answer kept until the work that asked for it next waits: within one stretch of
 * synchronous work nothing it reads can change. For a connection's own reads, one pairing each.
 */
function oncePerStretch<A extends unknown[], T>(read: (...args: A) => T): (...args: A) => T {
  let kept: { value: T } | null = null;
  return (...args) => {
    if (kept) return kept.value;
    const value = read(...args);
    kept = { value };
    queueMicrotask(() => {
      kept = null;
    });
    return value;
  };
}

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
  const bound = deps.resultBound?.(pairingId) ?? DEFAULT_RESULT_BOUND;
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
  const passageCites = deps.passageCites ?? createPassageCiteRegistry();
  const t: Say = (key, params) => deps.say(key, params);
  /**
   * The requests of this run whose changes the window that asked applies once the request ends
   * (ADR-0034): the Note reads with them in, so the agent never sees its change as not landed.
   */
  const ownPending = new Set<string>();
  /** A reply's tokens as last read in their Document, by the content they were read in (#3677). */
  const rechecked = new Map<string, { hash: string | null; now: CitationRecheck }>();
  /** This connection read a request the User made from IncarnaMind: what it makes then opens in front. */
  let askedFromIncarnaMind = false;
  /** Target subset of Documents from the latest organize request read on this connection (#2737). */
  let requestedSorting:
    | { kind: "selected"; ids: ReadonlySet<string> }
    | { kind: "folder"; folderIds: ReadonlySet<string> }
    | { kind: "loose" }
    | null = null;
  const opened = (item: AgentOpened["item"]) => deps.opened({ item, front: askedFromIncarnaMind });
  const pictureLimit = { max: NOTE_PICTURE_LIMITS.bytes / (1024 * 1024) };
  const reasonOf = (left: VisualRefused) =>
    left.kind === "picture"
      ? t(
          `agents.picture.refused.${left.why}`,
          left.why === "too-many" ? { max: NOTE_PICTURE_LIMITS.pictures } : pictureLimit,
        )
      : t(`agents.chart.refused.${left.why}`);
  /** The pictures `texts` name, read for this call, and how its Blocks put them and its charts in place (#3413). */
  const visualsFor = async (texts: readonly string[]): Promise<NoteVisuals> => ({
    pictures: await readPictures(
      texts.flatMap((each) => holdPictures(each).pictures),
      // A run IncarnaMind started reads no file by its path, a picture's included (ADR-0034).
      grant ? undefined : deps.readNamed,
      deps.pictures,
    ),
    language: deps.language(),
    notFound: t("agents.answer.notFound"),
    line: (left) =>
      left.kind === "chart"
        ? t("agents.chart.notDrawn", { reason: reasonOf(left) })
        : left.name === ""
          ? t("agents.picture.notAdded", { reason: reasonOf(left) })
          : t("agents.picture.notAddedNamed", { name: left.name, reason: reasonOf(left) }),
    newId: deps.newId,
  });
  const leftOut = (refused: readonly VisualRefused[]): VisualLeftOut[] =>
    refused.map((each) => ({ item: each.item, reason: reasonOf(each) }));
  /** Whatever of `citations` from `from` fits beside the rest of `build`'s result, then the line for the rest. */
  const listWhileFits = <R extends object>(
    citations: readonly AgentCheckedCitation[],
    from: number,
    leftLine: (count: number, next: number) => string,
    build: (listed: AgentCheckedCitation[], left: string | undefined) => R,
  ): R =>
    fitWhile(Math.max(0, citations.length - from), (count) => {
      const next = from + count;
      return build(
        citations.slice(from, next),
        next < citations.length ? leftLine(citations.length - next, next) : undefined,
      );
    }).result;
  type WrittenTarget =
    | { kind: "note"; id: string }
    | { kind: "canvas"; id: string }
    | { kind: "word"; mindId: string | null };
  const writtenLeft = (target: WrittenTarget) => (count: number, next: number) => {
    if (target.kind === "word" && target.mindId === null) {
      return t(count === 1 ? "agents.written.leftDraft.one" : "agents.written.leftDraft.other", {
        count,
      });
    }
    const id = target.kind === "word" ? (target.mindId ?? "") : target.id;
    return target.kind === "canvas"
      ? t(count === 1 ? "agents.written.leftCanvas.one" : "agents.written.leftCanvas.other", {
          count,
          written: id,
          from: next,
        })
      : t(count === 1 ? "agents.written.left.one" : "agents.written.left.other", {
          count,
          written: id,
          from: next,
        });
  };
  const refusedLeftLine = (target: WrittenTarget, omitted: number) => {
    if (omitted <= 0) return undefined;
    if (target.kind === "note") {
      return t(
        omitted === 1 ? "agents.write.refusedLeftNote.one" : "agents.write.refusedLeftNote.other",
        { count: omitted, mindId: target.id },
      );
    }
    if (target.kind === "canvas") {
      return t(
        omitted === 1
          ? "agents.write.refusedLeftCanvas.one"
          : "agents.write.refusedLeftCanvas.other",
        { count: omitted, canvasId: target.id },
      );
    }
    return target.mindId !== null
      ? t(
          omitted === 1 ? "agents.write.refusedLeftNote.one" : "agents.write.refusedLeftNote.other",
          { count: omitted, mindId: target.mindId },
        )
      : t(omitted === 1 ? "agents.write.refusedLeft.one" : "agents.write.refusedLeft.other", {
          count: omitted,
        });
  };
  const unattachedLeftLine = (target: WrittenTarget, count: number) => {
    if (count <= 0) return undefined;
    const mindId =
      target.kind === "note" ? target.id : target.kind === "word" ? target.mindId : null;
    return mindId !== null
      ? t(
          count === 1 ? "agents.written.unattachedNote.one" : "agents.written.unattachedNote.other",
          {
            count,
            mindId,
          },
        )
      : t(count === 1 ? "agents.written.leftDraft.one" : "agents.written.leftDraft.other", {
          count,
        });
  };
  /**
   * What a write says of its Citations: the found ones counted, and each that needs a look listed
   * in order, short, while the result fits; `target` names where to read any that didn't fit.
   * For Notes/Word files, only Citations stored in the Note point to `check_citations({ written })`;
   * unattached ones (stripped inline quotes or unknown tokens) point truthfully to `read_mind` / draft.
   */
  const tellCitations = <R extends object, Refused = VisualLeftOut>(
    target: WrittenTarget,
    citations: readonly AgentCheckedCitation[],
    refused: readonly Refused[],
    build: (told: AgentToldCitations, keptRefused: Refused[]) => R,
    extraLeft?: string,
  ): R => {
    const needing = citations.filter(needsLook).map(brief);
    const found = citations.length - needing.length;
    const allStored = target.kind === "canvas";
    const isStored = (each: AgentCheckedCitation) =>
      allStored || (each.check !== "unknown" && each.check !== "found" && each.text === undefined);
    const citeLeftFor = (listedCount: number): string | undefined => {
      if (listedCount >= needing.length) return undefined;
      const shownStored = allStored
        ? listedCount
        : needing.slice(0, listedCount).filter(isStored).length;
      const omitted = needing.slice(listedCount);
      const storedRemaining = allStored ? omitted.length : omitted.filter(isStored).length;
      const unattachedRemaining = omitted.length - storedRemaining;
      return joinLeft(
        storedRemaining > 0 ? writtenLeft(target)(storedRemaining, shownStored) : undefined,
        unattachedLeftLine(target, unattachedRemaining),
      );
    };
    const withAll = (listed: AgentCheckedCitation[], keptRefused: Refused[], citeLeft?: string) => {
      const left = joinLeft(
        extraLeft,
        citeLeft,
        refusedLeftLine(target, refused.length - keptRefused.length),
      );
      return build({ citations: listed, found, ...(left !== undefined && { left }) }, keptRefused);
    };
    const minCitations = Math.min(needing.length, 5);
    const keptRefusedCount = resultFits(withAll(needing.slice(0, minCitations), [...refused]))
      ? refused.length
      : fitWhile(refused.length, (r) =>
          withAll(needing.slice(0, minCitations), refused.slice(0, r), citeLeftFor(minCitations)),
        ).count;
    const keptRefused = refused.slice(0, keptRefusedCount);
    const { result: fittedResult } = fitWhile(needing.length, (n) =>
      withAll(needing.slice(0, n), keptRefused, citeLeftFor(n)),
    );
    let result = fittedResult;
    if (!resultFits(result)) {
      const citeLeft = citeLeftFor(0);
      result = fitWhile(keptRefused.length, (r) =>
        withAll([], keptRefused.slice(0, r), citeLeft),
      ).result;
    }
    return result;
  };
  /** A Canvas's Citations as a write tells them: one IncarnaMind never gave this agent is listed. */
  const tellCanvas = (published: AgentCanvasPublished): AgentCanvasTold =>
    tellCitations(
      { kind: "canvas", id: published.canvasId },
      published.citations.map(
        (each): AgentCheckedCitation => ({
          cite: each.cite,
          check: each.found ? "found" : "unknown",
          document: null,
          location: null,
          quote: null,
          changed: false,
        }),
      ),
      published.refused,
      ({ citations, ...told }, keptRefused) => ({
        ...published,
        citations: citations.map((each) => ({ cite: each.cite, found: false })),
        refused: keptRefused,
        ...told,
      }),
    );
  const label = (
    location: CitationLocation | null,
    pageFrom: number | null,
    pageTo: number | null,
    documentId?: string | null,
    quote?: string,
  ) => {
    const where = citedLocation(
      { location, pageFrom, pageTo, documentId, ...(quote && { quote }) },
      t,
      location?.kind === "time" && documentId ? deps.liveDocuments() : null,
    );
    // A heading is a Location's words, and one line with no breaks can be a whole Document (#3941).
    return where === null ? null : clip(where, LOCATION_CHARS);
  };

  function sortingScope(pairing: AdmittedPairing) {
    const reached = reachedFolders(deps, pairing);
    if (!reached.size) throw new AgentRefusedError("no-folders", t("agents.problem.no-folders"));
    let documents: string[];
    let targetKey: string;
    if (requestedSorting?.kind === "selected") {
      const allowed = new Set(documentsForPairing(deps, pairing, [...reached], reached));
      documents = [...requestedSorting.ids].filter((id) => allowed.has(id));
      targetKey = `selected:${[...requestedSorting.ids].sort().join(",")}`;
    } else if (requestedSorting?.kind === "folder") {
      const folders = [...requestedSorting.folderIds].filter((id) => reached.has(id));
      documents = folders.length > 0 ? documentsForPairing(deps, pairing, folders, reached) : [];
      targetKey = `folder:${[...requestedSorting.folderIds].sort().join(",")}`;
    } else if (requestedSorting?.kind === "loose") {
      documents = reached.has(NOT_IN_A_FOLDER_ID)
        ? documentsForPairing(deps, pairing, [NOT_IN_A_FOLDER_ID], reached)
        : [];
      targetKey = "loose";
    } else {
      documents = documentsForPairing(deps, pairing, [...reached], reached);
      targetKey = "all";
    }
    return {
      pairingId: pairing.id,
      targetKey,
      documents,
      shareTagNames: pairing.shareTagNames === true,
      folders: deps
        .folders()
        .filter((f) => reached.has(f.id))
        .map(({ id, name, parentId }) => ({ id, name, parentId })),
    };
  }

  /** Runs a call: admits the pairing, then records what came of it. */
  const MAX_SHOWN_NAME = 200;
  const clipLabel = (value: string, max = MAX_SHOWN_NAME): string =>
    value.length <= max ? value : `${safeSlice(value, max)}…`;
  const describeCut = (fields: readonly string[], target: Record<string, unknown>): string => {
    const whereKey =
      "mindId" in target || "folders" in target
        ? "agents.result.whereNote"
        : "documentId" in target ||
            "passageId" in target ||
            "passages" in target ||
            "slides" in target
          ? "agents.result.whereDocument"
          : "canvasId" in target
            ? "agents.result.whereCanvas"
            : "agents.result.whereApp";
    return t("agents.result.shortened", {
      fields: fields.join(", "),
      where: t(whereKey),
    });
  };
  const fitResult = <R extends object>(result: R, largest: ResultBound = bound): R =>
    ensureResultFits(result, largest, describeCut);

  const unreadNoteWarning = (
    hears: { coverageStatus?(): { read: number; total: number } | null } | null,
  ): string | undefined => {
    if (!hears?.coverageStatus) return undefined;
    try {
      const coverage = hears.coverageStatus();
      return coverage && coverage.read < coverage.total
        ? t("agents.write.unreadDocuments", { read: coverage.read, total: coverage.total })
        : undefined;
    } catch (error) {
      deps.reportError(error);
      return undefined;
    }
  };

  /**
   * Reconciles `done.reads` against `bounded` when `fitResult` cut `done.result` before delivery
   * (#3977): Documents dropped completely are omitted and clipped Documents are marked incomplete.
   */
  const clippedRead = (read: RunCallRead): RunCallRead => {
    const { whole: _whole, parts: _parts, codeSheets, ...rest } = read;
    return {
      ...rest,
      ...(codeSheets && { codeSheets: { ...codeSheets, wholeSheet: false } }),
    };
  };

  const deliveredReads = (
    reads: readonly RunCallRead[] | undefined,
    original: unknown,
    bounded: unknown,
  ): readonly RunCallRead[] | undefined => {
    if (!reads || reads.length === 0 || bounded === original) return reads;
    const origRec = isRecord(original) ? original : {};
    const boundRec = isRecord(bounded) ? bounded : {};
    if (Array.isArray(origRec.documents)) {
      const boundDocs = Array.isArray(boundRec.documents) ? boundRec.documents : [];
      const origById = new Map<string, unknown>();
      for (const doc of origRec.documents) {
        if (isRecord(doc) && typeof doc.documentId === "string") origById.set(doc.documentId, doc);
      }
      const boundById = new Map<string, Record<string, unknown>>();
      for (const doc of boundDocs) {
        if (isRecord(doc) && typeof doc.documentId === "string") boundById.set(doc.documentId, doc);
      }
      return reads.flatMap((read) => {
        const kept = boundById.get(read.documentId);
        if (!kept) return [];
        const hasText = typeof kept.text === "string" && kept.text.length > 0;
        const hasPassages = Array.isArray(kept.passages) && kept.passages.length > 0;
        if (!hasText && !hasPassages) return [];
        const orig = origById.get(read.documentId);
        if (orig !== undefined && JSON.stringify(kept) === JSON.stringify(orig)) return [read];
        return [clippedRead(read)];
      });
    }
    if (Array.isArray(origRec.passages)) {
      if (!Array.isArray(boundRec.passages) || boundRec.passages.length === 0) return [];
      return reads.map(clippedRead);
    }
    if (Array.isArray(origRec.slides)) {
      if (!Array.isArray(boundRec.slides) || boundRec.slides.length === 0) return [];
      return reads.map(clippedRead);
    }
    return reads.map(clippedRead);
  };
  // These three return full raw citations from their helper and apply `tellCitations` + `fitResult` outside `call`.
  const RAW_BEFORE_TELL: ReadonlySet<AgentToolName> = new Set([
    "save_as_word",
    "publish_canvas",
    "update_canvas",
  ]);
  // Exact session read tracking exists only where IncarnaMind started the session (#4050): a
  // check run starts empty and known, a Note's conversation tracks per conversation session, and
  // any standing connection opened by the User's own AI app is always unknown.
  let sessionReadsKnown = grant?.kind === "check";
  const sessionReadIds = new Set<string>();
  const noteSessionRead = (ids: readonly string[]) => {
    const nonLib = ids.filter((id) => id !== "" && !isLibraryDocumentId(id));
    if (nonLib.length === 0) return;
    if (grant?.kind === "check") {
      for (const id of nonLib) sessionReadIds.add(id);
    } else if (grant?.kind === "conversation") {
      grant.noteDocumentsRead?.(nonLib);
    }
  };
  const markSessionUnknown = () => {
    sessionReadsKnown = false;
    if (grant?.kind === "conversation") grant.markReadsUnknown?.();
  };
  /** By Note, the rules this connection was last given in its check. */
  const rulesGiven = new Map<string, JudgingRules>();
  /** Notes whose last check result to this connection was their rules alone (#3948). */
  const rulesAlone = new Set<string>();
  /**
   * What a page of a check of `mindId` says of the rules (#3948): the rules, as `sent`, but on the
   * page just after they came alone, which says only `RULES_GIVEN` when they cover it. A model
   * whose app dropped earlier results unseen still has them in front of it; a page in a report's
   * result says the rules this connection was given are the same.
   */
  const howFor = (
    mindId: string,
    need: JudgingRules,
    way: RulesWay,
  ): { how: string; sent?: JudgingRules } => {
    const last = rulesGiven.get(mindId);
    const same = last?.given === need.given && last.folderId === need.folderId;
    const covers =
      same &&
      (!need.framed || last.framed) &&
      (!need.sheets || last.sheets) &&
      (!need.notRead || last.notRead) &&
      (!need.rows || last.rows);
    if (covers && way === "afterAlone") return { how: RULES_GIVEN };
    const sent =
      same && last
        ? {
            ...need,
            framed: need.framed || last.framed,
            sheets: need.sheets || last.sheets,
            notRead: need.notRead || last.notRead,
            rows: need.rows || last.rows,
          }
        : need;
    const how = rulesText(sent);
    return {
      how: covers && way === "handed" ? `${t("agents.check.rulesRepeated")}\n${how}` : how,
      sent,
    };
  };

  /**
   * What a call of a stopped run tells the AI: that the User stopped it, what it lost, or that its
   * check reached its time limit.
   */
  const stoppedCall = (hears: CallHears | null = null) => {
    const checkStoppedFor = grant?.kind === "check" ? grant.stoppedFor?.() : null;
    return new StoppedCall(
      t(
        hears?.unshared?.()
          ? "agents.problem.noLongerShared"
          : checkStoppedFor === "unshared"
            ? "agents.problem.checkUnshared"
            : checkStoppedFor === "time-limit"
              ? "agents.problem.checkTimedOut"
              : "agents.problem.stopped",
      ),
    );
  };

  async function call<T>(
    tool: AgentToolName,
    summary: string,
    effects: Effect[],
    run: (pairing: AdmittedPairing, hears: CallHears | null) => Promise<Done<T>> | Done<T>,
    failureSummary?: () => string,
    starting?: (pairing: AdmittedPairing) => CallStarting,
  ): Promise<T> {
    const started = deps.clock();
    // A conversation's run hears the rest of a call it started through what it gave as it started.
    let hears: CallHears | null = null;
    const record = (
      outcome: AgentActivity["outcome"],
      rest: Partial<AgentActivity>,
      requestId?: string,
      saved?: AgentSavedFile,
      checkReport?: CheckReportUsage,
      usageMeta?: Done<T>["usageMeta"],
      handed?: AgentHandedFileInfo,
      readBatch?: NoteReadBatch,
      nothingLeft?: true,
      reads?: readonly RunCallRead[],
      declared?: RunCallDeclaredScope,
      touchedDocuments?: boolean,
      changeRequest?: string,
      heldRequests?: { request: string; count: number }[],
      changeCounts?: ChangeCounts,
      changeFilled?: true,
      blockIds?: string[],
      readCursor?: { next?: string; restart?: string },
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
        ...(readBatch && { readBatch }),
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
      pairing = deps.admit(pairingId);
    } catch (error) {
      // A pairing that no longer exists has no activity list to keep this in.
      if (error instanceof AgentRefusedError && error.problem !== "unpaired") {
        record("refused", {
          problem: error.problem,
          ...(tool === "propose_changes" && { writeProblem: noteWriteProblem(error) }),
        });
      }
      throw error;
    }
    const initial =
      grant?.kind === "conversation" && grant.calling ? starting?.(pairing) : undefined;
    const startSummary = initial?.summary ?? summary;
    hears =
      (grant?.kind === "conversation" &&
        grant.calling?.(tool, {
          summary: startSummary,
          ...(initial?.readBatch && { readBatch: initial.readBatch }),
          ...(initial?.documentIds && { documentIds: initial.documentIds }),
        })) ||
      null;
    try {
      if (deps.beforeCall) await deps.beforeCall(tool, startSummary);
      const done = await run(pairing, hears);
      const bounded = RAW_BEFORE_TELL.has(tool)
        ? done.result
        : (fitResult(done.result as object, done.bound) as T);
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
      if (done.rules?.sent) rulesGiven.set(done.rules.mindId, done.rules.sent);
      if (done.rules?.alone) rulesAlone.add(done.rules.mindId);
      record(
        "done",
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
        done.readBatch,
        done.nothingLeft,
        deliveredReads(done.reads, done.result, bounded),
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
      return bounded;
    } catch (error) {
      if (error instanceof StoppedCall) throw error;
      const failedName = failureSummary?.() ?? "";
      const summaryField = failedName ? { summary: clip(failedName, SUMMARY_CHARS) } : {};
      if (error instanceof AgentRefusedError) {
        if (error.disclosedDocumentIds && error.disclosedDocumentIds.length > 0) {
          recordToolDisclosure(
            tool,
            { documentIds: [], disclosedDocumentIds: error.disclosedDocumentIds },
            { noteRead: noteSessionRead, markUnknown: markSessionUnknown },
          );
        }
        record(error.problem === "failed" ? "failed" : "refused", {
          problem: error.problem,
          ...(tool === "propose_changes" && { writeProblem: noteWriteProblem(error) }),
          ...summaryField,
        });
        throw error instanceof NotReachedError ? withNotShared(error) : error;
      }
      deps.reportError(error);
      record("failed", {
        problem: "failed",
        ...(tool === "propose_changes" && { writeProblem: "failed" }),
        ...summaryField,
      });
      throw new AgentRefusedError("failed", t("agents.problem.failed"));
    } finally {
      hears?.ended();
    }
  }

  /**
   * Refused once the run a call is part of was stopped while the call read what it needed: the
   * answer goes to the AI alone, and the User, who pressed Stop, sees no line for it (ADR-0034).
   * A run stopped because its Note, or a Document its check needs, is no longer shared, or because
   * its check reached its time limit, tells the AI that instead.
   */
  const notStopped = (hears: CallHears | null) => {
    if (hears?.stopped() || (grant?.kind === "check" && grant.stopped?.()))
      throw stoppedCall(hears);
  };

  /** The line that the User has more than the pairing reaches now, read after any wait; null if not. */
  const notShared = (): string | null => {
    try {
      return holdsMore(deps, deps.admit(pairingId)) ? t("agents.notShared") : null;
    } catch (error) {
      if (error instanceof AgentRefusedError) return null;
      throw error;
    }
  };

  /** A refusal that found nothing of what was named, with `notShared`'s line where it has one. */
  const withNotShared = (error: AgentRefusedError): AgentRefusedError => {
    const line = notShared();
    return line === null ? error : new AgentRefusedError(error.problem, `${error.message} ${line}`);
  };

  /**
   * The Documents a call may read: everything its pairing reaches, or only what the Folders it
   * names hold, the Folders inside them included; with no Folder named, or Not in a Folder among
   * them, the examples lent to it too.
   */
  const scopeOf = (pairing: AdmittedPairing, folderIds: unknown): string[] => {
    if (pairing.folderIds.length === 0) {
      throw new AgentRefusedError("no-folders", t("agents.problem.no-folders"));
    }
    const reached = reachedFolders(deps, pairing);
    const lent = deps.lent?.(pairing).documentIds ?? [];
    const holding = (folders: Iterable<string>, withLent = false) => [
      ...new Set([
        ...documentsForPairing(deps, pairing, [...folders], reached),
        ...(withLent ? lent : []),
      ]),
    ];
    if (folderIds === undefined) return holding(reached, true);
    if (!Array.isArray(folderIds) || !folderIds.every((id) => typeof id === "string")) {
      throw new AgentRefusedError("invalid", "folderIds must be a list of Folder ids.");
    }
    if (folderIds.length === 0) return holding(reached, true);
    if (!folderIds.every((id) => reached.has(id))) {
      throw new AgentRefusedError("outside-scope", t("agents.problem.outside-scope"));
    }
    return holding(
      new Set(
        folderIds.flatMap((id) =>
          id === NOT_IN_A_FOLDER_ID
            ? [id]
            : deps.foldersInside(id).filter((each) => reached.has(each)),
        ),
      ),
      folderIds.includes(NOT_IN_A_FOLDER_ID),
    );
  };

  /**
   * The pairing as it is admitted now, once a call has waited: what the User grants may have
   * changed meanwhile (#3458). Refused unless it still reaches every Document in `told`, so nothing
   * read under the earlier grant goes out under one that leaves it out.
   */
  const stillReaching = (told: Iterable<string>): AdmittedPairing => {
    const granted = deps.admit(pairingId);
    const reach = new Set(scopeOf(granted, undefined));
    for (const documentId of told) {
      if (!reach.has(documentId)) {
        throw new AgentRefusedError("outside-scope", t("agents.problem.reachChanged"));
      }
    }
    return granted;
  };

  /** A live Passage of these Documents, or null when it doesn't exist or isn't in scope. */
  const findPassageInScope = (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    id: string,
  ): WindowedPassage | null => {
    // A Citation's token stands for its Passage too: agents give one where a passageId goes (#3465).
    const token = [...id.matchAll(CITATION_TOKEN)][0]?.[1] ?? id;
    const passage =
      deps.passage(id) ?? deps.passage(deps.citations.find(pairing.id, token)?.passageId ?? "");
    return passage && inScope.has(passage.documentId) ? passage : null;
  };

  /** A live Passage of these Documents, or a refusal that tells nothing of the others. */
  const passageInScope = (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    passageId: unknown,
    notFound = (_id: string) => t("agents.problem.not-found"),
  ): WindowedPassage => {
    const id = text(passageId, "passageId", 200);
    const passage = findPassageInScope(pairing, inScope, id);
    if (!passage) throw new NotReachedError(notFound(id));
    return passage;
  };

  // What the text before each Passage of the Transcript versions counted last comes to (#3970).
  const counted = new Map<string, readonly string[]>();
  /**
   * What a Transcript version's text before each of its Passages comes to, by position; null when
   * the version stored now is another.
   */
  const textBefore = (documentId: string, contentHash: string): readonly string[] | null => {
    const key = `${documentId} ${contentHash}`;
    const known = counted.get(key);
    if (known) return known;
    const passages = deps.passagesBetween(documentId, 0, Number.MAX_SAFE_INTEGER);
    if (passages.some((each, at) => each.contentHash !== contentHash || each.position !== at)) {
      return null;
    }
    const before = [""];
    for (const passage of passages) {
      const last = before.at(-1) ?? "";
      before.push(createHash("sha256").update(`${last}\u0000${passage.text}`).digest("hex"));
    }
    counted.set(key, before);
    for (const oldest of counted.keys()) {
      if (counted.size <= MAX_COUNTED_VERSIONS) break;
      counted.delete(oldest);
    }
    return before;
  };
  /** Where a Passage is in its Document, which its handles keep (#3970). */
  const placeOf = (passage: WindowedPassage): PassagePlace => {
    const before =
      passage.documentKind === "transcript"
        ? textBefore(passage.documentId, passage.contentHash)?.[passage.position]
        : undefined;
    return {
      documentId: passage.documentId,
      position: passage.position,
      ...(before !== undefined && { before }),
    };
  };

  const passageReading = (
    passage: WindowedPassage,
    window = { start: 0, end: passage.text.length },
  ) => {
    if (passage.documentKind !== "transcript")
      return {
        location: label(
          deps.citing.locate(passage),
          passage.pageFrom,
          passage.pageTo,
          passage.documentId,
        ),
      };
    if (passage.pageFrom === null || passage.pageTo === null) return { location: null };
    const units = deps.pageTexts(
      passage.documentId,
      passage.contentHash,
      passage.pageFrom,
      passage.pageTo,
    );
    const span = saidBetween(passage.text, units);
    const speakers = liveDocumentOf(
      { documentId: passage.documentId },
      deps.liveDocuments(),
    )?.speakers;
    const marked = withCueMarks(passage.text, units, speakers, window, (who, ms, label) =>
      shownSpeaker(who, ms, label, t),
    );
    return {
      location: span ? label({ kind: "time", ...span }, null, null, passage.documentId) : null,
      ...(marked !== passage.text.slice(window.start, window.end) && {
        timedText: `${window.start ? "…" : ""}${marked}${window.end < passage.text.length ? "…" : ""}`,
      }),
    };
  };

  const partialFor = (
    documentIds: readonly string[],
  ): { id: string; name: string; notRead: string }[] =>
    deps.unreadPartial
      ? deps.unreadPartial(documentIds).map(({ id, name, notRead }) => ({ id, name, notRead }))
      : deps
          .documentsNamed(documentIds)
          .flatMap((doc) =>
            doc.notRead ? [{ id: doc.id, name: doc.name, notRead: doc.notRead }] : [],
          );

  /**
   * The Documents among these with no Passages to read, and why in a word: a Document still being
   * read, one that failed and one with no text are never read as one that lacks what is asked
   * (#3970).
   */
  const unreadOf = (documentIds: readonly string[]): Unread[] =>
    (deps.withoutPassages?.(documentIds) ?? []).map((each) => ({
      id: each.id,
      name: each.name,
      why: BEING_READ.has(each.status) ? "reading" : each.status === "failed" ? "failed" : "noText",
    }));

  /** One line: how many of `total` Documents were read, and those not, by why; null when all were. */
  const unreadLine = (unread: readonly Unread[], total: number): string | null => {
    if (unread.length === 0) return null;
    const language = deps.language();
    let named = 0;
    const groups = UNREAD_WHY.flatMap((why) => {
      const names = unread
        .filter((each) => each.why === why)
        .slice(0, Math.max(0, MAX_UNREAD_NAMED - named))
        .map((each) => `“${clipLabel(each.name, MAX_UNREAD_NAME)}”`);
      named += names.length;
      return names.length === 0
        ? []
        : [
            t("agents.unread.group", {
              names: unitsOf(names, language),
              why: t(`agents.unread.why.${why}`),
            }),
          ];
    });
    const more = unread.length - named;
    return t("agents.unread.line", {
      read: total - unread.length,
      total,
      names: [...groups, ...(more > 0 ? [t("agents.unread.more", { count: more })] : [])].join(
        language === "zh-CN" ? "；" : "; ",
      ),
    });
  };

  /** Two sentences said one after the other. */
  /**
   * The Documents read after a part's plan was counted, so not in it (#3970): by name with their ids
   * to read them by, or, past what one answer lists, how to count every part anew; null when none.
   */
  const sinceOf = (
    readSince: readonly string[],
    listed: boolean,
  ): { since: string; sinceIds?: string[] } | null => {
    if (readSince.length === 0) return null;
    if (readSince.length > MAX_SINCE_IDS) {
      return {
        since: t("agents.read.since.many", {
          count: readSince.length,
          restart: t(listed ? "agents.read.since.relist" : "agents.read.since.again"),
        }),
      };
    }
    const language = deps.language();
    const names = deps
      .documentsNamed(readSince.slice(0, MAX_UNREAD_NAMED))
      .map((each) => `“${clipLabel(each.name, MAX_UNREAD_NAME)}”`);
    const more = readSince.length - names.length;
    return {
      since: t("agents.read.since.line", {
        names: [...names, ...(more > 0 ? [t("agents.unread.more", { count: more })] : [])].join(
          language === "zh-CN" ? "、" : ", ",
        ),
      }),
      sinceIds: [...readSince],
    };
  };

  const joinSaid = (first: string, second: string) =>
    `${first}${gap(deps.language(), first, second)}${second}`;

  /** A Passage as a read gives it: `window` of its text, with handles when `cited`. */
  const readEntry = (
    pairing: AdmittedPairing,
    passage: WindowedPassage,
    window: { start: number; end: number },
    cited: boolean,
    measuringStandIn?: number,
  ): AgentReadResult["passages"][number] => {
    const reading = passageReading(passage, window);
    let textShown = passage.text.slice(window.start, window.end);
    let timedShown = reading.timedText;
    if (cited && !deps.notCited(passage.passageId)) {
      // Measured with a handle as long as a real one, so a Passage the result leaves out takes none.
      const indexed =
        measuringStandIn !== undefined
          ? (() => {
              const spans = citeSpansOf(passage.text);
              return {
                handle: HANDLE_STAND_IN,
                number: spans.length <= MAX_SHORT_HANDLE_SENTENCES ? measuringStandIn : null,
                spans,
                checkOf: () => SHORT_CHECK_STAND_IN,
              };
            })()
          : passageCites.indexPassage(
              pairing.id,
              passage.passageId,
              passage.contentHash,
              passage.text,
              placeOf(passage),
            );
      textShown = formatCitedWindow(passage.text, window.start, window.end, indexed);
      if (timedShown !== undefined) {
        timedShown = formatCitedTimedText(timedShown, indexed);
      }
    }
    return {
      passageId: passage.passageId,
      location: reading.location,
      ...(timedShown !== undefined && { timedText: timedShown }),
      text: textShown,
    };
  };

  /** A Passage's words as a part with handles gives them in its Document's one text (#3970). */
  const wordsOfEntry = (entry: AgentReadResult["passages"][number]) =>
    entry.timedText ?? entry.text;

  /**
   * How many Passages `documentId` holds from position `from` on, found a Passage at a time by
   * halving, so a Document grown by thousands is counted without reading them (#3970).
   */
  const passagesFrom = (documentId: string, from: number): number => {
    const holds = (position: number) =>
      deps.passagesBetween(documentId, position, position).length > 0;
    if (!holds(from)) return 0;
    let low = from;
    let high = from + 1;
    while (holds(high)) {
      low = high;
      high = from + (high - from) * 2;
    }
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      if (holds(middle)) low = middle;
      else high = middle;
    }
    return low - from + 1;
  };

  const servedSizes = new Map<string, JsonSize>();
  const repeatedLengths = new Map<string, number>();

  /**
   * What a Passage repeats of the one before, kept by their ids: each listing weighs every
   * Passage again, and the Passage builder's pieces are slow to find it with (#3970).
   */
  const repeatedOf = (previous: WindowedPassage | undefined, passage: WindowedPassage) => {
    if (!previous || previous.documentId !== passage.documentId) return 0;
    const key = `${previous.passageId}${PIECE}${passage.passageId}`;
    const kept = repeatedLengths.get(key);
    if (kept !== undefined) return kept;
    const length = repeatedLength(previous, passage);
    if (repeatedLengths.size >= MAX_SERVED_SIZES) repeatedLengths.clear();
    repeatedLengths.set(key, length);
    return length;
  };

  /**
   * A Passage's size in a part, `cited` as its plan serves it (#3970): its entry as `readEntry`
   * writes it, or with `cited` its words in its Document's one text, the line break before them
   * in place of the quotes around them.
   */
  const servedSize = (
    pairing: AdmittedPairing,
    passage: WindowedPassage,
    window: { start: number; end: number },
    cited: boolean,
    standIn: number,
  ): JsonSize => {
    // A Passage's words never change under its id, so each listing weighs only what is new.
    const key = `${passage.passageId}${PIECE}${window.start}${PIECE}${window.end}${PIECE}${cited}${PIECE}${standIn}${PIECE}${deps.notCited(passage.passageId)}`;
    const kept = servedSizes.get(key);
    if (kept) return kept;
    const entry = readEntry(pairing, passage, window, cited, standIn);
    const size = jsonSize(cited ? [wordsOfEntry(entry)] : entry);
    if (servedSizes.size >= MAX_SERVED_SIZES) servedSizes.clear();
    servedSizes.set(key, size);
    return size;
  };

  const partsSaid = ({ from, to }: PartRange) =>
    from === to ? t("agents.read.parts.one", { from }) : t("agents.read.parts.other", { from, to });

  /** What a read says of a Document: all of it, its end, or where the rest is (#3970). */
  const stateSaid = (state: DocumentState): string => {
    switch (state.kind) {
      case "whole":
        return t("agents.read.state.whole");
      case "end":
        return t("agents.read.state.end");
      case "endAfter":
        return t("agents.read.state.endAfter", { parts: partsSaid(state.parts) });
      case "later":
        return t(
          state.parts.beyondOneRead ? "agents.read.state.laterBeyond" : "agents.read.state.later",
          { parts: partsSaid(state.parts), plan: state.parts.plan },
        );
      case "nextLater":
        return t(
          state.parts.beyondOneRead
            ? "agents.read.state.nextLaterBeyond"
            : "agents.read.state.nextLater",
          { count: state.count, parts: partsSaid(state.parts), plan: state.parts.plan },
        );
      case "next":
        return t(state.count === 1 ? "agents.read.left.one" : "agents.read.left.other", {
          count: state.count,
          total: state.total,
        });
    }
  };

  /**
   * A line no shorter than any of `states` says with any numbers, to weigh one before it is
   * known: the longest in every measure, else all of them; one Passage left as well as many, as a
   * language may say one at more length.
   */
  const widestSaid = (...states: DocumentState[]): string => {
    const range = { from: WIDEST, to: WIDEST + 1 };
    const later = (parts: LaterParts) => ({
      ...range,
      plan: SOME_PLAN,
      beyondOneRead: parts.beyondOneRead,
    });
    const said = states.flatMap((state) => {
      switch (state.kind) {
        case "endAfter":
          return [stateSaid({ kind: state.kind, parts: range })];
        case "later":
          return [stateSaid({ kind: state.kind, parts: later(state.parts) })];
        case "nextLater":
          return [stateSaid({ kind: state.kind, count: WIDEST, parts: later(state.parts) })];
        case "next":
          return [
            stateSaid({ kind: "next", count: 1, total: WIDEST }),
            stateSaid({ kind: "next", count: WIDEST, total: WIDEST }),
          ];
        default:
          return [stateSaid(state)];
      }
    });
    const sizes = said.map((each) => jsonSize({ each }));
    const most = sizes.reduce(larger);
    const longest = said.find((_, at) => {
      const size = sizes[at];
      return (
        size?.wide === most.wide &&
        size.other === most.other &&
        size.ascii === most.ascii &&
        size.bytes === most.bytes
      );
    });
    return longest ?? said.join(" ");
  };

  /**
   * The most a part's line on its partly read Documents adds to it, any of `partial` named in it:
   * each measure the most of the longest it names, as a name's bytes and tokens can differ.
   */
  const notReadRoom = (partial: readonly { name: string; notRead: string }[]): JsonSize => {
    if (partial.length === 0) return { wide: 0, other: 0, ascii: 0, bytes: 0 };
    const sizes = partial.map((each) => jsonSize({ notRead: notReadSummary([each]) ?? "" }));
    const most = (measure: (size: JsonSize) => number) =>
      sizes
        .map(measure)
        .sort((a, b) => b - a)
        .slice(0, MAX_NAMED_PARTIAL)
        .reduce((sum, each) => sum + each, 0);
    const more = jsonSize({ more: `; and ${partial.length} more` });
    return {
      wide: most((size) => size.wide) + more.wide,
      other: most((size) => size.other) + more.other,
      ascii: most((size) => size.ascii) + more.ascii,
      bytes: most((size) => size.bytes) + more.bytes,
    };
  };

  /** The most any of `states` adds to a result, weighed at its widest. */
  const stateRoom = (states: readonly DocumentState[]): JsonSize =>
    jsonSize({ state: widestSaid(...states) });

  /**
   * Where a follow from a part's planned segment reads on, by its `next`: the Document, the place
   * and its words, so a follow reads on in a version of it that only grew since (#3970).
   */
  const segmentPlaces = new Map<
    string,
    { documentId: string; position: number; words: string; until: string | null }
  >();

  /**
   * The `next` of a planned segment that isn't its Document's last, at character `at` of
   * `passage`: a follow from it reads to the segment's last Passage, `until`, and no further, as
   * the later `parts` give the rest, which it names (#3970). Kept, unless only measured, to read
   * on from.
   */
  const segmentNext = (
    passage: WindowedPassage,
    at: number,
    until: number,
    parts: LaterParts | undefined,
    measuring: boolean,
  ): string => {
    const later = parts ? `${PIECE}${parts.from}${PIECE}${parts.to}${PIECE}${parts.plan}` : "";
    const next = `${passage.passageId}${PIECE}${at}${PIECE}${until}${later}`;
    if (measuring) return next;
    segmentPlaces.delete(next);
    const last = deps.passagesBetween(passage.documentId, until, until)[0];
    segmentPlaces.set(next, {
      documentId: passage.documentId,
      position: passage.position,
      words: wordsPrint(passage.text),
      until: last ? wordsPrint(last.text) : null,
    });
    for (const old of segmentPlaces.keys()) {
      if (segmentPlaces.size <= MAX_SEGMENT_PLACES) break;
      segmentPlaces.delete(old);
    }
    return next;
  };

  /**
   * A part of a Document, from the Passage at `position` on (from its character `from` when a part
   * before ended inside it): its Passages in reading order, each without what it repeats of the one
   * before (Passages overlap), as many as fit in the bound as the result is sent, and always some;
   * up to the Passage at `until` when given, a planned segment's last, whose later `parts` give
   * the rest. A Passage longer than a part, as in a Document with no paragraph breaks, is read a
   * piece at a time (#3941).
   */
  const partOf = (
    pairing: AdmittedPairing,
    documentId: string,
    position: number,
    cited: boolean,
    from = 0,
    until?: number,
    parts?: LaterParts,
    limit: ResultBound = bound,
  ): { result: AgentReadResult; read: RunCallRead } => {
    const passages: AgentReadResult["passages"] = [];
    const readParts: RunCallReadPart[] = [];
    let contentHash: string | null = null;
    let lastPosition = -1;
    let behind = position > 0 ? deps.passagesBetween(documentId, position - 1, position - 1) : [];
    const previous = behind[0]?.passageId ?? null;
    let document: string | null = null;
    let next: string | null = null;
    let nextAt = 0;
    let size = { tokens: 0, bytes: 0 };
    const onward = (passage: WindowedPassage, at: number, measuring = false) =>
      until !== undefined
        ? segmentNext(passage, at, until, parts, measuring)
        : at > 0
          ? `${passage.passageId}${PIECE}${at}`
          : passage.passageId;
    const widest = widestSaid(...ANY_STATE);
    const room = jsonSize({ state: widest });
    const entryOf = (passage: WindowedPassage, window: { start: number; end: number }) =>
      readEntry(pairing, passage, window, cited);
    const fits = (cost: { tokens: number; bytes: number }) =>
      size.tokens + cost.tokens <= limit.tokens && size.bytes + cost.bytes <= limit.bytes;
    const notRead = partialFor([documentId])[0]?.notRead ?? null;
    for (let at = position; next === null && at <= (until ?? at); at += PART_BATCH) {
      const batch = deps.passagesBetween(
        documentId,
        at,
        Math.min(at + PART_BATCH - 1, until ?? Number.MAX_SAFE_INTEGER),
      );
      const first = batch[0];
      if (!first) break;
      if (document === null) {
        document = first.documentName;
        const opening = resultSize(
          {
            documentId,
            document,
            passages,
            previous,
            next: onward(first, first.text.length, true),
            ...(notRead !== null && { notRead }),
          },
          limit,
        );
        size = {
          tokens: opening.tokens + joinedTokens([room], limit),
          bytes: opening.bytes + room.bytes,
        };
      }
      const shown = new Map(
        withoutOverlap([...behind, ...batch], repeatedOf).map((each) => [
          each.passageId,
          each.text,
        ]),
      );
      for (const passage of batch) {
        const rawText = shown.get(passage.passageId);
        if (rawText === undefined) continue;
        const requiredStart = passage.text.length - rawText.length;
        const window = {
          start: Math.max(requiredStart, passage.position === position ? from : 0),
          end: passage.text.length,
        };
        const entry = entryOf(passage, window);
        const cost = resultSize(entry, limit);
        if (fits(cost)) {
          passages.push(entry);
          readParts.push({
            position: passage.position,
            start: window.start,
            end: window.end,
            requiredStart,
            requiredEnd: passage.text.length,
          });
          if (contentHash === null) contentHash = passage.contentHash;
          lastPosition = passage.position;
          size = { tokens: size.tokens + cost.tokens + 1, bytes: size.bytes + cost.bytes + 1 };
          continue;
        }
        next = onward(passage, 0);
        nextAt = passage.position;
        if (passages.length === 0) {
          const span = window.end - window.start;
          const endFor = (chars: number) => {
            const raw = Math.min(window.end, window.start + Math.max(1, chars));
            if (raw >= window.end) return window.end;
            const snapped = pieceEnd(passage.text, raw);
            const bounded = snapped > window.start ? snapped : raw;
            const code = passage.text.charCodeAt(bounded - 1);
            return bounded > window.start + 1 && code >= 0xd800 && code <= 0xdbff
              ? bounded - 1
              : bounded;
          };
          const piece = fitWhileBound(
            span,
            (chars) => {
              const end = endFor(chars);
              return {
                documentId,
                document,
                passages: [entryOf(passage, { start: window.start, end })],
                previous,
                next: onward(passage, end, true),
                state: widest,
                ...(notRead !== null && { notRead }),
              };
            },
            limit,
          );
          const end = endFor(piece.count);
          passages.push(entryOf(passage, { start: window.start, end }));
          readParts.push({
            position: passage.position,
            start: window.start,
            end,
            requiredStart,
            requiredEnd: passage.text.length,
          });
          if (contentHash === null) contentHash = passage.contentHash;
          lastPosition = passage.position;
          if (end < window.end) {
            next = onward(passage, end);
          } else {
            next = null;
            continue;
          }
        }
        break;
      }
      behind = batch.slice(-1);
    }
    if (document === null) throw new NotReachedError(t("agents.problem.not-found"));
    // An agent that writes from a part it skimmed or stopped at is told, as it reads, what it hasn't.
    const later =
      until !== undefined &&
      parts !== undefined &&
      deps.passagesBetween(documentId, until + 1, until + 1).length > 0
        ? parts
        : undefined;
    let state: DocumentState;
    let totalParts: number;
    if (next === null) {
      state = later
        ? { kind: "later", parts: later }
        : position === 0 && from === 0
          ? { kind: "whole" }
          : { kind: "end" };
      totalParts = later
        ? Math.max(lastPosition + 2, (until ?? lastPosition) + 2)
        : lastPosition >= 0
          ? lastPosition + 1
          : 0;
    } else if (until !== undefined && later) {
      state = { kind: "nextLater", count: until - nextAt + 1, parts: later };
      totalParts = Math.max(lastPosition + 2, until + 2);
    } else {
      const rest = passagesFrom(documentId, nextAt);
      state = { kind: "next", count: rest, total: nextAt + rest };
      totalParts = nextAt + rest;
    }
    return {
      result: {
        documentId,
        document,
        passages,
        previous,
        next,
        state: stateSaid(state),
        ...(notRead !== null && { notRead }),
      },
      read: {
        documentId,
        contentHash: contentHash ?? "",
        totalParts,
        parts: readParts,
        ...(notRead !== null && { incomplete: true }),
      },
    };
  };

  const DOCUMENT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const MAX_NAME_CANDIDATES = 20;

  type NamedReadable = { id: string; name: string; fileName?: string };

  /** Validates a Document id or exact name without trimming surrounding spaces (#4043). */
  const rawDocumentRef = (value: unknown, what: string): string => {
    if (typeof value !== "string" || value.trim() === "") {
      throw new AgentRefusedError("invalid", `${what} must be text.`);
    }
    if (value.length > MAX_DOCUMENT_NAME_LENGTH) {
      throw new AgentRefusedError(
        "invalid",
        `${what} is longer than ${MAX_DOCUMENT_NAME_LENGTH} characters.`,
      );
    }
    return value;
  };

  const formatNameCandidates = (docs: readonly NamedReadable[]): string => {
    const shown = docs
      .slice(0, MAX_NAME_CANDIDATES)
      .map((doc) => `“${clipLabel(doc.name)}” (${doc.id})`);
    const joined = shown.join(", ");
    const extra = docs.length - shown.length;
    if (extra <= 0) return joined;
    return t(extra === 1 ? "agents.read.moreCandidates.one" : "agents.read.moreCandidates.other", {
      candidates: joined,
      count: extra,
    });
  };

  /**
   * Resolves a `read_passages` Document reference (#4043): UUIDs are strictly ids (never matched
   * as names), existing non-UUID ids in `reach` keep working, and any other string is looked up by
   * exact stored name (case and surrounding spaces preserved) among readable Documents in `reach`.
   */
  const resolveDocumentRef = (
    raw: string,
    reach: ReadonlySet<string>,
    cache?: { docs?: NamedReadable[] },
  ): string => {
    if (DOCUMENT_UUID.test(raw)) {
      if (reach.has(raw)) return raw;
      throw new NotReachedError(t("agents.problem.not-found"));
    }
    if (reach.has(raw)) return raw;
    let readable = cache?.docs;
    if (!readable) {
      const ids = [...reach];
      const files = deps.documentFileNames?.(ids);
      readable = deps
        .documentsNamed(ids)
        .map((doc) => ({ id: doc.id, name: doc.name, fileName: files?.get(doc.id) }))
        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
      if (cache) cache.docs = readable;
    }
    const matches = readable.filter((doc) => doc.name === raw || doc.fileName === raw);
    if (matches.length === 1 && matches[0]) return matches[0].id;
    if (matches.length > 1) {
      throw new AgentRefusedError(
        "invalid",
        t("agents.read.ambiguousName", {
          count: matches.length,
          candidates: formatNameCandidates(matches),
        }),
        matches.slice(0, MAX_NAME_CANDIDATES).map((doc) => doc.id),
      );
    }
    if (readable.length === 0) throw new NotReachedError(t("agents.problem.not-found"));
    throw new NotReachedError(
      t("agents.read.unknownName", { candidates: formatNameCandidates(readable) }),
      readable.slice(0, MAX_NAME_CANDIDATES).map((doc) => doc.id),
    );
  };

  /** The first part of a Document the pairing reaches. */
  const readStart = async (
    pairing: AdmittedPairing,
    reach: ReadonlySet<string>,
    given: unknown,
    cited: boolean,
    limit: ResultBound = bound,
  ): Promise<{ result: AgentReadResult; read: RunCallRead }> => {
    const documentId = resolveDocumentRef(rawDocumentRef(given, "passageId or documentId"), reach);
    const refresh = deps.refreshLiveTranscripts([documentId]);
    if (refresh) {
      await refresh;
      stillReaching([documentId]);
    }
    const [unread] = unreadOf([documentId]);
    if (unread) {
      throw new AgentRefusedError(
        "not-read",
        t("agents.read.unread", {
          document: clipLabel(unread.name),
          why: t(`agents.unread.why.${unread.why}`),
        }),
        [documentId],
      );
    }
    return partOf(pairing, documentId, 0, cited, 0, undefined, undefined, limit);
  };

  const START_FROM_ALIASES = /^(?:0|start|beginning|first|top)$/i;

  /**
   * The part of a Document from `from`, a part's `next`, on. A Document changed since that part
   * has new Passages, so the one named is no longer live: that is said, to read it again from its
   * start, rather than read on in another version of it.
   */
  const readOn = (
    pairing: AdmittedPairing,
    reach: ReadonlySet<string>,
    given: unknown,
    cited: boolean,
    inDocument?: string,
    limit: ResultBound = bound,
  ): { result: AgentReadResult; read: RunCallRead } => {
    const raw = typeof given === "number" ? String(given) : given;
    const next = typeof raw === "string" ? raw.trim() : text(raw, "from", 200);
    if (next.length > 200) {
      throw new AgentRefusedError("invalid", t("agents.read.fromTooLong", { max: 200 }));
    }
    const looksLikeTextStart =
      next === "" || /^\d+$/.test(next) || START_FROM_ALIASES.test(next) || /\s/.test(next);
    const [from = "", piece, end, first, last, plan] = next.split(PIECE);
    const at = piece === undefined ? 0 : Number.parseInt(piece, 10);
    const numberIn = (said: string | undefined) => {
      const value = said === undefined ? Number.NaN : Number.parseInt(said, 10);
      return Number.isSafeInteger(value) ? value : undefined;
    };
    const segmentEnd = numberIn(end);
    const laterFrom = numberIn(first);
    const laterTo = numberIn(last);
    const later =
      laterFrom !== undefined && laterTo !== undefined && plan !== undefined
        ? {
            from: laterFrom,
            to: laterTo,
            plan,
            beyondOneRead: (planNamed(plan)?.tokens ?? 0) >= ONE_READ_TOKENS,
          }
        : undefined;
    const live =
      next === "" ? null : (deps.passage(from) ?? findPassageInScope(pairing, reach, from));
    // Every version stores each Passage again under a new id: a planned segment's follow reads on
    // in a version that only grew, where the words at its place and at its segment's end still
    // stand, so a Passage added or taken out between them can't shift what it gives (#3970).
    const kept = live || segmentEnd === undefined ? undefined : segmentPlaces.get(next);
    const wordsAt = (position: number) => {
      const found = kept && deps.passagesBetween(kept.documentId, position, position)[0];
      return found ? { found, words: wordsPrint(found.text) } : null;
    };
    const start = kept && wordsAt(kept.position);
    const stands =
      start?.words === kept?.words &&
      (segmentEnd === undefined || (wordsAt(segmentEnd)?.words ?? null) === kept?.until);
    const passage = live ?? (start && stands ? start.found : null);
    if (passage && reach.has(passage.documentId))
      return partOf(
        pairing,
        passage.documentId,
        passage.position,
        cited,
        Number.isFinite(at) && at > 0 && at < passage.text.length ? at : 0,
        segmentEnd,
        later,
        limit,
      );
    const earlier = live || next === "" ? null : deps.citationSource(from);
    if (earlier && !earlier.documentDeleted && reach.has(earlier.documentId)) {
      throw new AgentRefusedError(
        "changed",
        t("agents.problem.documentChanged", { document: earlier.documentName }),
        [earlier.documentId],
      );
    }
    if (looksLikeTextStart || (inDocument !== undefined && reach.has(inDocument))) {
      throw new AgentRefusedError(
        "invalid",
        t("agents.read.fromInvalid", { from: clip(next, 60) }),
      );
    }
    throw new NotReachedError(t("agents.problem.not-found"));
  };

  /**
   * The Documents each phrase search has told and scanned, by cursor, to resume across pages and
   * across MAX_PARTED_CHARS scan waves without re-reading earlier Documents (#3970, #3989).
   */
  interface ScannedPhraseDoc {
    held: readonly number[];
    version?: string;
  }
  interface CachedPhraseHit {
    hits: DocumentHits<PhraseSentence>;
    version?: string;
  }
  interface PhraseScanCheckpoint {
    told: readonly string[];
    scanned: ReadonlyMap<string, ScannedPhraseDoc>;
  }
  interface PhrasePageEntry {
    told: string[];
    checkpoints: Map<number, PhraseScanCheckpoint>;
    cachedHits: Map<string, CachedPhraseHit>;
    pagedScan: boolean;
  }
  const phrasePages = new Map<string, PhrasePageEntry>();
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
  /** Keeps a plan counted for a request the app hands over, for the run's connection to read with. */
  const handOver = (plan: PartPlan) => {
    if (!deps.handedPlans) return;
    const handed = deps.handedPlans.get(pairingId) ?? new Map<string, PartPlan>();
    handed.delete(plan.handle);
    handed.set(plan.handle, plan);
    for (const old of handed.keys()) {
      if (handed.size <= MAX_PART_PLANS) break;
      handed.delete(old);
    }
    deps.handedPlans.set(pairingId, handed);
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
  const askedKey = (asked: PartsAsked) =>
    "folderId" in asked ? `folder:${asked.folderId}` : asked.documentIds.join(",");

  /** Each Passage in reading order with the window of its text without what the one before said. */
  const windowsOf = (passages: readonly WindowedPassage[]): PartEntry[] => {
    const shown = new Map(
      withoutOverlap(passages, repeatedOf).map((each) => [each.passageId, each.text]),
    );
    return passages.flatMap((passage) => {
      const kept = shown.get(passage.passageId);
      if (kept === undefined) return [];
      return [
        { passage, window: { start: passage.text.length - kept.length, end: passage.text.length } },
      ];
    });
  };

  /**
   * The parts `documentIds` are read in, in this order, and the Passage text weighed; no plan past
   * `room` or `MAX_PARTED_CHARS` of it, or past `MAX_PARTED_PASSAGES`. Every Passage is weighed as
   * a part writes it, `cited` or not as the plan serves it, beside the lines every part of the
   * plan carries, `unread` among them, so a part holds what was counted for it while the
   * Documents stay as they were (#3970). `tokens`: the token estimate of what the planned parts
   * serve, each Document weighed with the state the plan gives it and without room kept for growth
   * or wider frames.
   */
  const partsOf = (
    pairing: AdmittedPairing,
    documentIds: readonly string[],
    unread: string | null,
    made: Pick<PartPlan, "asked" | "cited" | "listed">,
    room = MAX_PARTED_CHARS,
    limit: ResultBound = currentPartBound(),
  ):
    | { plan: PartPlan; chars: number; tokens: number }
    | { plan: null; chars: number; reason: "tooMuch" | "room" } => {
    const settled = stateRoom([
      { kind: "whole" },
      { kind: "endAfter", parts: { from: 1, to: 2 } },
      { kind: "later", parts: { from: 1, to: 2, plan: SOME_PLAN, beyondOneRead: false } },
      { kind: "later", parts: { from: 1, to: 2, plan: SOME_PLAN, beyondOneRead: true } },
    ]);
    // Grown since the count, a Document's end says so, with a next to read on from.
    const grown = stateRoom([{ kind: "next", count: 0, total: 0 }]);
    const more = {
      wide: Math.max(0, grown.wide - settled.wide),
      other: Math.max(0, grown.other - settled.other),
      ascii: Math.max(0, grown.ascii - settled.ascii),
      bytes: Math.max(0, grown.bytes - settled.bytes),
    };
    const standIn = made.cited ? passageCites.standInNumber(pairing.id, MAX_PARTED_PASSAGES) : 0;
    const weighed: PartDocument[] = [];
    const names = new Map<string, string>();
    const counted = new Map<string, CountedDocument>();
    const ends = new Map<string, { position: number; chars: number }>();
    let chars = 0;
    let count = 0;
    for (const documentId of documentIds) {
      const passages = deps.passagesBetween(documentId, 0, Number.MAX_SAFE_INTEGER);
      const first = passages[0];
      if (!first) continue;
      for (const passage of passages) chars += passage.text.length;
      count += passages.length;
      counted.set(documentId, {
        version: first.contentHash,
        passages: passages.map(({ position, text }) => ({ position, words: wordsPrint(text) })),
      });
      const last = passages.at(-1) ?? first;
      ends.set(documentId, { position: last.position, chars: last.text.length });
      names.set(documentId, first.documentName);
      if (chars > MAX_PARTED_CHARS || count > MAX_PARTED_PASSAGES) {
        return { plan: null, chars, reason: "tooMuch" };
      }
      if (chars > room) {
        return {
          plan: null,
          chars,
          reason: room >= MAX_LISTED_PART_CHARS ? "tooMuch" : "room",
        };
      }
      const opening = jsonSize({
        documentId,
        document: first.documentName,
        ...(made.cited ? { text: "" } : { passages: [] }),
      });
      const longest = (measure: (passage: WindowedPassage) => number) =>
        Math.max(...passages.map(measure));
      const next = `${"0".repeat(longest((each) => each.passageId.length))}${PIECE}${longest((each) => each.text.length)}`;
      weighed.push({
        documentId,
        size: sizesAdded([opening, settled]),
        ending: sizesAdded([more, jsonSize({ next })]),
        passages: windowsOf(passages).map(({ passage, window }) => ({
          passageId: passage.passageId,
          position: passage.position,
          size: servedSize(pairing, passage, window, made.cited, standIn),
        })),
      });
    }
    const frame = jsonSize({
      part: WIDEST,
      parts: WIDEST,
      plan: SOME_PLAN,
      documents: [],
      handles: handlesSaid(made.cited),
      ...(unread !== null && { unread }),
    });
    const framed = sizesAdded([frame, notReadRoom(partialFor(documentIds))]);
    const plan = planParts(weighed, framed, limit);
    const spans = new Map<string, PartRange>();
    plan.forEach((inPart, at) => {
      for (const { documentId } of inPart) {
        spans.set(documentId, { from: spans.get(documentId)?.from ?? at + 1, to: at + 1 });
      }
    });
    const weighedById = new Map(weighed.map((each) => [each.documentId, each]));
    const parts = plan.length;
    const tokensOfPlan = (beyondOneRead: boolean) =>
      plan.reduce((sum, inPart, at) => {
        const part = at + 1;
        const notRead = notReadSummary(partialFor(inPart.map((each) => each.documentId)));
        const sizes: JsonSize[] = [
          jsonSize({
            part,
            parts,
            plan: SOME_PLAN,
            documents: [],
            ...(notRead !== null && { notRead }),
            ...(unread !== null && { unread }),
          }),
        ];
        for (const segment of inPart) {
          const span = spans.get(segment.documentId) ?? { from: part, to: part };
          const state: DocumentState =
            part < span.to
              ? {
                  kind: "later",
                  parts: { from: part + 1, to: span.to, plan: SOME_PLAN, beyondOneRead },
                }
              : span.from < part
                ? { kind: "endAfter", parts: { from: span.from, to: part - 1 } }
                : { kind: "whole" };
          sizes.push(
            jsonSize({
              documentId: segment.documentId,
              document: names.get(segment.documentId) ?? "",
              ...(made.cited ? { text: "" } : { passages: [] }),
              state: stateSaid(state),
            }),
          );
          const doc = weighedById.get(segment.documentId);
          if (doc) {
            for (const passage of doc.passages) {
              if (passage.position >= segment.from && passage.position <= segment.to) {
                sizes.push(passage.size);
              }
            }
          }
        }
        return sum + joinedTokens(sizes);
      }, 0);
    const firstTokens = tokensOfPlan(false);
    const tokens = firstTokens >= ONE_READ_TOKENS ? tokensOfPlan(true) : firstTokens;
    const segments = new Map<string, number>();
    for (const segment of plan.flat()) {
      segments.set(segment.documentId, (segments.get(segment.documentId) ?? 0) + 1);
    }
    const split = new Map(
      [...counted].filter(([documentId]) => (segments.get(documentId) ?? 0) > 1),
    );
    return {
      plan: {
        ...made,
        handle: planHandle(),
        ids: documentIds,
        names,
        plan,
        split,
        ends,
        reread: new Set(),
        tokens,
      },
      chars,
      tokens,
    };
  };

  /** The Document ids a read by parts names, each once, in the order given. */
  const idsAsked = (given: unknown): string[] => {
    if (
      !Array.isArray(given) ||
      given.length === 0 ||
      !given.every((each): each is string => typeof each === "string")
    ) {
      throw new AgentRefusedError("invalid", "documentIds must list Document ids.");
    }
    return [...new Set(given)];
  };

  /** The Documents filed in a Folder, as `list_minds` lists them: those the pairing reaches, by name. */
  const filedIn = (folderId: string, reach: ReadonlySet<string>): string[] => {
    const held = new Set(deps.noteTranscripts().map((each) => each.documentId));
    return deps
      .documentsNamed(deps.documentsIn([folderId]).filter((id) => reach.has(id) && !held.has(id)))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
      .map((each) => each.id);
  };

  /**
   * The Passages a Document holds past `last` now, read in batches while what they show, without
   * what each repeats of the one before, could still fit one part, and while what they hold could
   * fit a few, as Passages that repeat each other show nothing; and the first Passage past those
   * read, if the Document holds more, so the part always says where to read on (#3970).
   */
  const tailOf = (
    documentId: string,
    last: WindowedPassage | undefined,
    after: number,
    limit: ResultBound,
  ): { tail: WindowedPassage[]; beyond?: WindowedPassage } => {
    const tail: WindowedPassage[] = [];
    let previous = last;
    let shown = 0;
    let held = 0;
    let from = after + 1;
    const room = () => shown <= limit.bytes && held <= MAX_TAIL_PARTS * limit.bytes;
    while (room()) {
      const batch = deps.passagesBetween(documentId, from, from + TAIL_BATCH - 1);
      if (batch.length === 0) return { tail };
      const trimmed = withoutOverlap(previous ? [previous, ...batch] : batch, repeatedOf);
      const lengths = new Map(trimmed.map((each) => [each.passageId, each.text.length]));
      for (const passage of batch) {
        if (!room()) break;
        tail.push(passage);
        shown += lengths.get(passage.passageId) ?? 0;
        held += passage.text.length;
      }
      previous = tail.at(-1);
      from = (previous?.position ?? from) + 1;
    }
    const beyond = deps.passagesBetween(documentId, from, from + TAIL_BATCH - 1)[0];
    return { tail, ...(beyond && { beyond }) };
  };

  /**
   * Whether a later part of a Document split over parts finds the words before it other than those
   * counted, as when it was edited near its start, not yet named in this plan. Words, not Passage
   * ids: each version stores every Passage again under a new id, so an end added since, as a
   * Meeting being recorded adds, leaves the words before as they were (#3970).
   */
  const changedBefore = (served: PartPlan, segment: PartSegment, version: string | undefined) => {
    const counted = served.split.get(segment.documentId);
    if (!counted || counted.version === version || served.reread.has(segment.documentId)) {
      return false;
    }
    const before = counted.passages.filter((each) => each.position < segment.from);
    if (before.length === 0) return false;
    const now = deps.passagesBetween(segment.documentId, 0, segment.from - 1);
    return (
      now.length !== before.length ||
      now.some(
        (each, at) =>
          each.position !== before[at]?.position || wordsPrint(each.text) !== before[at]?.words,
      )
    );
  };

  /** Documents' names as a line says them: each quoted, joined in the User's language. */
  const namesSaid = (names: readonly string[]) =>
    unitsOf(
      names.map((each) => `“${clipLabel(each, MAX_UNREAD_NAME)}”`),
      deps.language(),
    );

  /**
   * What a report is told of the sentences it left unmarked for their Citations, by their numbers
   * on the page it holds (#4040): a Passage that changed since it was read, by its Documents' names,
   * and handles that aren't known.
   */
  const citeLines = (
    changed: readonly { n: number; documents: readonly string[] }[],
    unknown: readonly number[],
  ): string[] => {
    const docs = [...new Set(changed.flatMap((each) => each.documents))];
    return [
      ...(changed.length > 0
        ? [
            t(
              changed.length === 1 ? "agents.check.changedCites.one" : "agents.check.changedCites",
              {
                sentences: unitsOf(
                  changed.map((each) => String(each.n)),
                  deps.language(),
                ),
                documents:
                  docs.length > 0
                    ? namesSaid(docs)
                    : t("agents.check.changedCites.fallbackDocument"),
              },
            ),
          ]
        : []),
      ...(unknown.length > 0
        ? [
            t(
              unknown.length === 1 ? "agents.check.unknownCites.one" : "agents.check.unknownCites",
              {
                sentences: unitsOf(unknown.map(String), deps.language()),
              },
            ),
          ]
        : []),
    ];
  };

  /** What a part of a plan says to a call whose `cited` is not the plan's (#3970). */
  const handlesSaid = (cited: boolean) =>
    t(cited ? "agents.read.handles.with" : "agents.read.handles.without");

  /** The split Documents named as changed before this part, to read again; none when empty. */
  const rereadOf = (documentIds: readonly string[]) => {
    if (documentIds.length === 0) return {};
    return {
      reread: t("agents.read.reread", {
        names: namesSaid(deps.documentsNamed(documentIds).map((each) => each.name)),
      }),
      rereadIds: [...documentIds],
    };
  };

  const planHolds = (plan: PartPlan, documentId: string) =>
    plan.plan.some((inPart) => inPart.some((segment) => segment.documentId === documentId));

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
        (kept.parentAsked === undefined || askedKey(given) !== askedKey(kept.parentAsked)))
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
    } else {
      documentIds = asked.documentIds;
      const gone = documentIds.filter((id) => !reach.has(id));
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
              ? { kind: "endAfter", parts: each.earlier }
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
        const given = entries.map(({ passage, window }) =>
          readEntry(pairing, passage, window, cited, measuring ? standIn : undefined),
        );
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
          { kind: "endAfter", parts: { from: WIDEST, to: WIDEST } },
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
        parentAsked: using.parentAsked ?? using.asked,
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
    };
  };

  /**
   * The phrases a search takes (#3970): each taken apart at its sentence ends, none twice. Given
   * more than one call takes, the first ones, and a line naming the rest by place (#4033).
   */
  const phrasesOf = (given: unknown): { phrases: Phrase[]; unsearched: string | undefined } => {
    if (!Array.isArray(given) || given.length === 0) {
      throw new AgentRefusedError("invalid", "phrases must list the words a sentence uses.");
    }
    const taken = phrasesFrom(given, (each) => text(each, "Each phrase", MAX_PHRASE_CHARS));
    if (taken.phrases.length === 0) {
      throw new AgentRefusedError("invalid", "phrases must list the words a sentence uses.");
    }
    const first = taken.whole + (taken.inPart ? 2 : 1);
    const limits = { phrases: MAX_PHRASES, sentences: MAX_PHRASE_PARTS };
    const unsearched = joinLeft(
      taken.inPart
        ? t("agents.search.phraseInPart", { phrase: taken.whole + 1, ...limits })
        : undefined,
      first > given.length
        ? undefined
        : t(
            first === given.length
              ? "agents.search.phrasesUnsearched.one"
              : "agents.search.phrasesUnsearched.other",
            { first, last: given.length, given: given.length, ...limits },
          ),
    );
    return { phrases: taken.phrases, unsearched };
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
    let toldBefore: readonly string[];
    let checkpointScanned: ReadonlyMap<string, ScannedPhraseDoc> | undefined;
    let scannedBefore: Map<string, ScannedPhraseDoc>;
    let cachedHitsBefore: Map<string, CachedPhraseHit>;
    let wasPagedScan = false;
    if (from === 0) {
      toldBefore = [];
      scannedBefore = new Map();
      cachedHitsBefore = new Map();
    } else {
      const checkpoint = existing?.checkpoints.get(from);
      if (checkpoint) {
        toldBefore = checkpoint.told;
        checkpointScanned = checkpoint.scanned;
        scannedBefore = new Map(checkpoint.scanned);
        cachedHitsBefore = new Map(existing?.cachedHits);
        wasPagedScan = existing?.pagedScan ?? false;
      } else if (existing && !existing.pagedScan && existing.told.length >= from) {
        toldBefore = existing.told.slice(0, from);
        scannedBefore = new Map();
        cachedHitsBefore = new Map();
      } else {
        throw new AgentRefusedError("invalid", t("agents.search.phrasesForgotten"));
      }
    }
    let activePairing = pairing;
    let reachAtStart = deps.reachVersion?.();
    let documentIds = scopeOf(activePairing, input.folderIds);
    let scannedDirty = false;
    const refresh = deps.refreshLiveTranscripts(documentIds);
    if (refresh) {
      const refreshedChanged = await refresh;
      activePairing = deps.admit(pairingId);
      reachAtStart = deps.reachVersion?.();
      const current = new Set(scopeOf(activePairing, input.folderIds));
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
    const characters = phrases.map(rawCharactersOf);
    const pureHan = phrases.map(isPureHanPhrase);
    const told = new Set(toldBefore);
    const scannedNow = new Map<string, ScannedPhraseDoc>(scannedBefore);
    if (could !== null) {
      for (const [id, prior] of scannedNow) {
        if (!could.has(id) && prior.held.length > 0) {
          scannedNow.set(id, { held: [] });
          cachedHitsBefore.delete(id);
          scannedDirty = true;
        }
      }
    }
    const hitsById = new Map<
      string,
      { document: (typeof ordered)[number]; hits: DocumentHits<PhraseSentence> }
    >();
    const retryScan: (typeof ordered)[number][] = [];
    const freshScan: (typeof ordered)[number][] = [];
    for (const document of ordered) {
      const prior = scannedNow.get(document.id);
      const versionChanged =
        prior !== undefined &&
        document.contentHash !== undefined &&
        prior.version !== undefined &&
        prior.version !== document.contentHash;
      if (versionChanged) {
        scannedNow.delete(document.id);
        cachedHitsBefore.delete(document.id);
        scannedDirty = true;
        retryScan.push(document);
        continue;
      }
      if (prior !== undefined) {
        if (told.has(document.id) || prior.held.length === 0) continue;
        const cached = cachedHitsBefore.get(document.id);
        const cachedValid =
          cached !== undefined &&
          (document.contentHash === undefined ||
            cached.version === undefined ||
            cached.version === document.contentHash);
        if (cachedValid) {
          hitsById.set(document.id, { document, hits: cached.hits });
          continue;
        }
        retryScan.push(document);
        continue;
      }
      freshScan.push(document);
    }
    // In a paged large-Library scan, drain already-scanned matching Documents before reading the
    // next MAX_PARTED_CHARS wave so intermediate pages return at once.
    const toScan = wasPagedScan && hitsById.size > 0 ? retryScan : [...retryScan, ...freshScan];
    // The text read for a phrase stays bounded: when many Documents pass MAX_PARTED_CHARS, stop
    // before the overflowing Document and continue from it on the next call (#3989).
    let chars = 0;
    let ranUntil = Date.now() + PHRASE_SCAN_SLICE_MS;
    let scannedInCall = 0;
    let stoppedAtBudget = false;
    for (const document of toScan) {
      const sentences: PhraseSentence[] = [];
      let previous: WindowedPassage | undefined;
      let order = 0;
      let docBudgetExceeded = false;
      for (let at = 0; ; ) {
        // Let a Stop through on a long scan: the matching itself never waits (#3970).
        if (Date.now() > ranUntil) {
          await new Promise((resolve) => setTimeout(resolve, 0));
          ranUntil = Date.now() + PHRASE_SCAN_SLICE_MS;
        }
        stopped();
        const batch = deps.passagesBetween(document.id, at, at + PART_BATCH - 1);
        const first = batch[0];
        if (!first || first.position < at) break;
        for (const passage of batch) {
          const before = previous;
          previous = passage;
          const index = order;
          order += 1;
          chars += passage.text.length;
          if (chars > MAX_PARTED_CHARS) {
            docBudgetExceeded = true;
            break;
          }
          let mayMatch = false;
          let needsWordSet = false;
          for (let p = 0; p < phrases.length; p += 1) {
            const raw = characters[p];
            if (!raw || !mayHoldRaw(passage.text, raw)) continue;
            if (pureHan[p]) {
              mayMatch = true;
              break;
            }
            needsWordSet = true;
          }
          if (!mayMatch) {
            if (!needsWordSet) continue;
            const words = wordSet(passage.text);
            if (!phrases.some((phrase) => mayHold(words, phrase))) continue;
          }
          // A sentence too long for a handle still holds its phrase: it is counted, never shown.
          const handled = new Map(citeSpansOf(passage.text).map((span) => [span.start, span]));
          // Each sentence by its place: what a Passage repeats of the one before is read once (#3970).
          const repeats = repeatedOf(before, passage);
          const end = passage.text.trimEnd().length;
          for (const each of sentenceSpansOf(passage.text, { requireWord: true })) {
            sentences.push({
              text: each.text,
              overlap: each.end <= repeats ? "repeated" : each.start < repeats ? "runsOn" : "new",
              passage: index,
              endsPassage: each.end >= end,
              quotable: handled.has(each.start),
              from: passage,
              span: handled.get(each.start) ?? null,
            });
          }
        }
        if (docBudgetExceeded) break;
        const last = batch.at(-1);
        if (!last || last.position < at) break;
        at = last.position + 1;
      }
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
    const reachNow = new Set(reachUnchanged ? documentIds : scopeOf(granted, input.folderIds));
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
        : citeSpansOf(passage.text).length <= MAX_SHORT_HANDLE_SENTENCES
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
    const entry: PhrasePageEntry =
      from === 0 || !existing
        ? { told: nextTold, checkpoints: new Map(), cachedHits: new Map(), pagedScan }
        : {
            told: nextTold,
            checkpoints: existing.checkpoints,
            cachedHits: existing.cachedHits,
            pagedScan,
          };
    if (pagedScan) {
      for (const doc of result.documents) entry.cachedHits.delete(doc.documentId);
      const nextToldSet = new Set(nextTold);
      for (const [id, each] of hitsById) {
        if (nextToldSet.has(id)) continue;
        if (!entry.cachedHits.has(id) && entry.cachedHits.size >= MAX_PHRASE_PAGE_DOCUMENTS) {
          continue;
        }
        entry.cachedHits.set(id, {
          hits: each.hits,
          ...(each.document.contentHash !== undefined && { version: each.document.contentHash }),
        });
      }
    }
    if (result.nextFrom !== undefined) {
      const savedScanned =
        checkpointScanned !== undefined && !scannedDirty && scannedInCall === 0
          ? checkpointScanned
          : new Map(scannedNow);
      entry.checkpoints.delete(result.nextFrom);
      entry.checkpoints.set(result.nextFrom, {
        told: nextTold,
        scanned: savedScanned,
      });
      // Keep at most the current cursor (for an immediate retry) and nextFrom so multi-page walks stay O(1) in copies.
      for (const oldCursor of entry.checkpoints.keys()) {
        if (entry.checkpoints.size <= 2) break;
        if (oldCursor === from || oldCursor === result.nextFrom) continue;
        entry.checkpoints.delete(oldCursor);
      }
    }
    phrasePages.delete(pageKey);
    phrasePages.set(pageKey, entry);
    for (const old of phrasePages.keys()) {
      if (phrasePages.size <= MAX_PART_PLANS) break;
      phrasePages.delete(old);
    }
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

  /** Mints the token of a Citation the check found. */
  const mint = (pairing: AdmittedPairing, citation: Citation): AgentCitation =>
    deps.citations.mint(pairing.id, citation);

  /**
   * Whether a Citation the pairing was given may be used: of a Document it reaches, or of a file it
   * cited by its path (#3509), whose tokens only it was given; a check run, which cites no path,
   * rests on its Folders alone.
   */
  const usable = (inScope: ReadonlySet<string>, documentId: string) =>
    inScope.has(documentId) || (!grant && deps.citedOutside(documentId));

  /**
   * The Documents a check's results may rest on for the pairing: those it reaches, and files cited
   * by path (#3509), which hold no more than the quotes cited from them and are no source.
   */
  const checkReach = (pairing: AdmittedPairing): Set<string> =>
    new Set([...scopeOf(pairing, undefined), ...deps.citedFiles()]);

  /**
   * What an agent's write leaves unchecked: with checking as it lands on, to check now; else that
   * it waits for the User's Check or their asking (#3576). A new Note says why it is to be checked:
   * nothing else tells the agent to check what it just wrote.
   */
  const leftToCheck = (unchecked: number, made: boolean): string | null => {
    if (unchecked === 0) return null;
    const [one, more] = !deps.checksWritten()
      ? (["agents.write.waits.one", "agents.write.waits"] as const)
      : made
        ? (["agents.write.checkNow.one", "agents.write.checkNow"] as const)
        : (["agents.propose.unchecked.one", "agents.propose.unchecked"] as const);
    return t(unchecked === 1 ? one : more, { count: unchecked });
  };

  /**
   * A Passage as a search result: its text around `quote` when given and found there, else around
   * the sentence that best matches the search, and that sentence's Location when the check finds it
   * there. No Citation: `cite` makes each one.
   */
  const asResult = (
    pairing: AdmittedPairing,
    passage: WindowedPassage,
    terms: readonly string[],
    cited: boolean,
    quote?: string,
    ownStart = 0,
  ): AgentPassage => {
    const citeIn = (sentence: string | null) =>
      sentence && !deps.notCited(passage.passageId)
        ? deps.citing.citeQuote(passage.passageId, sentence)
        : null;
    const trimmed = ownStart > 0 && ownStart < passage.text.length;
    const own = trimmed ? passage.text.slice(ownStart) : passage.text;
    const quoted = quote === undefined ? null : citeIn(quote);
    const ownSentence = quoted?.check === "found" ? null : bestSentence(own, terms);
    const ownMatch = ownSentence !== null && matchingTerms(terms, ownSentence).length > 0;
    const citation =
      quoted?.check === "found"
        ? quoted
        : citeIn(ownMatch ? ownSentence : bestSentence(passage.text, terms));
    const found = citation?.check === "found" ? citation : null;
    const useOwn = trimmed && quoted?.check !== "found" && ownMatch;
    const subWindow = excerptWindow(useOwn ? own : passage.text, found?.quote ?? null);
    const window = useOwn
      ? { start: ownStart + subWindow.start, end: ownStart + subWindow.end }
      : subWindow;
    const reading = passageReading(passage, window);
    let textShown = excerpt(useOwn ? own : passage.text, found?.quote ?? null);
    let timedShown = reading.timedText;
    if (cited && !deps.notCited(passage.passageId)) {
      const indexed = passageCites.indexPassage(
        pairing.id,
        passage.passageId,
        passage.contentHash,
        passage.text,
        placeOf(passage),
      );
      textShown = formatCitedWindow(passage.text, window.start, window.end, indexed, true);
      if (timedShown !== undefined) {
        timedShown = formatCitedTimedText(timedShown, indexed);
      }
    }
    return {
      passageId: passage.passageId,
      documentId: passage.documentId,
      document: passage.documentName,
      ...(timedShown !== undefined && { timedText: timedShown }),
      location: found
        ? label(found.location, found.pageFrom, found.pageTo, passage.documentId, found.quote)
        : reading.location,
      text: textShown,
    };
  };

  /**
   * A drawn task's sentences with the Passages a check reads first (#3946): those their Citations
   * quote and the best a search of the Note's Documents finds for their words, and the [cite:…]
   * of each quote it cites, with the Passage that shows it. Refused when the agent no longer
   * reaches the Note once the searches end.
   */
  const withPassages = async (
    mindId: string,
    task: CheckTask,
  ): Promise<
    {
      sentence: AgentCheckSentence;
      passages: AgentPassage[];
      cites: { token: string; passage: AgentPassage }[];
    }[]
  > => {
    const scope = task.drawn?.documentIds ?? [];
    const frameById = new Map((task.frames ?? []).map((each) => [each.id, each]));
    const searchLead = (above: string | undefined) =>
      above ? (above.length > 200 ? above.slice(-200) : above) : undefined;
    const searchTextOf = (sentence: AgentCheckSentence) => {
      const frame = sentence.frame !== undefined ? frameById.get(sentence.frame) : undefined;
      return [
        frame?.heading,
        searchLead(frame?.above),
        frame?.table,
        sentence.row,
        sentence.column,
        sentence.text,
      ]
        .filter(Boolean)
        .join(" ");
    };
    const found = await Promise.all(
      task.sentences.map((sentence) =>
        scope.length === 0
          ? []
          : deps.search(searchTextOf(sentence), scope, {
              maxPassages: SEARCHED_PASSAGES,
              maxDocuments: SEARCHED_PASSAGES,
              candidates: 30,
            }),
      ),
    );
    // What the agent reaches may have changed during the search: only what it reaches now is sent.
    const pairing = deps.admit(pairingId);
    noteToCheck(pairing, mindId);
    const reach = checkReach(pairing);
    const inScope = new Set(scope.filter((id) => reach.has(id)));
    const ofCitations = task.sentences.map((_, at) => {
      const quotes = (task.drawn?.cited[at] ?? []).flatMap((quote) => {
        const passage = quote.passageId
          ? findPassageInScope(pairing, inScope, quote.passageId)
          : null;
        return passage ? [{ quote, passage }] : [];
      });
      // Its words alone find a like sentence first in a Passage that repeats itself (#3946).
      const cited = quotes.map(({ quote, passage }) =>
        asResult(pairing, passage, keywordTerms(quote.quote), true, quote.quote),
      );
      // Copied from a Passage's text, a sentence's [cite:…] is sometimes the next one's (#3946).
      const cites = quotes.flatMap(({ quote, passage }, index) => {
        const shown = cited[index];
        if (!shown || deps.notCited(passage.passageId)) return [];
        const citation = deps.citing.citeQuote(passage.passageId, quote.quote);
        return citation?.check === "found"
          ? [{ token: citeTag(mint(pairing, citation).token), passage: shown }]
          : [];
      });
      return { cited, cites };
    });
    return task.sentences.map((sentence, at) => {
      const terms = keywordTerms(searchTextOf(sentence));
      const searched = (found[at] ?? [])
        .filter((passage) => inScope.has(passage.documentId))
        .sort((a, b) => (a.rank ?? Number.POSITIVE_INFINITY) - (b.rank ?? Number.POSITIVE_INFINITY))
        .slice(0, SEARCHED_PASSAGES)
        .map((passage) => asResult(pairing, passage, terms, true));
      const { cited, cites } = ofCitations[at] ?? { cited: [], cites: [] };
      const { id: _id, ...publicSentence } = sentence;
      return {
        sentence: publicSentence,
        passages: [...cited, ...searched],
        cites,
      };
    });
  };

  /**
   * Names each part of a Passage shown once, as many whole sentences as fit the bound (#3941): a
   * Passage shown around another sentence's words is another part, as it may not hold this one's.
   * A sentence that doesn't fit `alone`, on a page of its own with no Passages and no rules, is
   * never cut: its number is returned in `tooLong` to be marked Not checked, the same in every
   * draw (#3948). `fits` is narrower than the bound when part of it is kept for a workbook's
   * sheets (#3974).
   */
  const fitted = (
    found: Awaited<ReturnType<typeof withPassages>>,
    build: (
      sentences: AgentCheckSentence[],
      passages: AgentCheckPassage[],
      frames: AgentCheckFrame[],
    ) => object,
    frameById: ReadonlyMap<number, AgentCheckFrame>,
    alone: (sentence: AgentCheckSentence, frames: AgentCheckFrame[]) => boolean,
    fits: (value: object) => boolean = resultFits,
  ) => {
    const shown = (passage: AgentPassage) => `${passage.passageId}\u0000${passage.text}`;
    const refs = new Map<string, string>();
    const passages: AgentCheckPassage[] = [];
    const sentences: AgentCheckSentence[] = [];
    const frames: AgentCheckFrame[] = [];
    const sentFrames = new Set<number>();
    const tooLong: number[] = [];
    let consumed = 0;
    for (const { sentence, passages: read, cites } of found) {
      const added: AgentCheckPassage[] = [];
      const named: string[] = [];
      const refOf = new Map<AgentPassage, string>();
      for (const passage of read) {
        const known =
          refs.get(shown(passage)) ?? added.find((each) => shown(each) === shown(passage))?.ref;
        const ref = known ?? `P${refs.size + added.length + 1}`;
        if (!known) added.push({ ref, ...passage });
        if (!named.includes(ref)) named.push(ref);
        refOf.set(passage, ref);
      }
      // Each [cite:…] goes with the Passage showing its quote, none with one not sent (#3946).
      const givenOf = (): AgentCheckSentence => {
        const cited = [
          ...new Set(
            cites
              .filter(({ passage }) => named.includes(refOf.get(passage) ?? ""))
              .map(({ token }) => token),
          ),
        ];
        return { ...sentence, passages: named, ...(cited.length > 0 && { cited }) };
      };
      const nextFrame =
        sentence.frame !== undefined && !sentFrames.has(sentence.frame)
          ? frameById.get(sentence.frame)
          : undefined;
      const withFrame = nextFrame ? [...frames, nextFrame] : frames;
      let given = givenOf();
      if (
        sentences.length > 0 &&
        !fits(build([...sentences, given], [...passages, ...added], withFrame))
      ) {
        break;
      }
      if (sentences.length === 0) {
        if (!alone({ ...sentence, passages: [] }, nextFrame ? [nextFrame] : [])) {
          tooLong.push(sentence.n);
          consumed += 1;
          continue;
        }
        // A sentence too long alone with its Passages is shown fewer, for its run to read (#3946).
        while (added.length > 0 && !fits(build([given], added, withFrame))) {
          const dropped = added.pop();
          if (dropped) named.splice(named.indexOf(dropped.ref), 1);
          given = givenOf();
        }
        if (!fits(build([given], added, withFrame))) break;
      }
      sentences.push(given);
      consumed += 1;
      if (nextFrame) {
        sentFrames.add(nextFrame.id);
        frames.push(nextFrame);
      }
      for (const each of added) {
        refs.set(shown(each), each.ref);
        passages.push(each);
      }
    }
    return { sentences, passages, tooLong, consumed, ...(frames.length > 0 && { frames }) };
  };

  /**
   * The task this connection was last given per Note in a shared check: asking again for sentences
   * gives back those of it that have no result yet, so none is left unjudged.
   */
  const heldTasks = new Map<string, string>();
  const shareOf = (
    hears: CallHears | null,
    mindId: string,
    create: boolean,
  ): CheckShare | undefined =>
    grant?.kind === "check"
      ? grant.share
      : grant?.kind === "conversation"
        ? hears?.checkShare?.(mindId, create)
        : undefined;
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
  /** Framing entry keys already delivered to this connection under `lastSheetsKey` (#3974). */
  let deliveredEntryKeys = new Set<string>();
  const prioritySheetsFor = (items: readonly { cell?: string }[]): string[] => {
    const names: string[] = [];
    for (const item of items) {
      const name = sheetNameOfCellRef(item.cell);
      if (name && !names.includes(name)) names.push(name);
    }
    return names;
  };
  /**
   * A line for each sheet whose rows past the cap are left to read with `sheetsFrom`, within a
   * quarter of the bound: past that, one line names how many more and where they start (#3974).
   */
  const omittedSheetLines = (plan: SheetFramingPlan | undefined): string[] => {
    const omitted = plan?.omittedCrossSheet ?? [];
    const lines = omitted.map((item) =>
      t("agents.check.sheetsOmitted", { sheet: item.sheet, rows: item.rows, from: item.from }),
    );
    const linesOf = (count: number) => {
      const rest = omitted.length - count;
      const first = omitted[count];
      return rest > 0 && first
        ? [
            ...lines.slice(0, count),
            t(
              rest === 1
                ? "agents.check.sheetsOmittedMore.one"
                : "agents.check.sheetsOmittedMore.other",
              { count: rest, from: first.from },
            ),
          ]
        : lines;
    };
    return fitWhileBound(lines.length, linesOf, {
      tokens: Math.floor(bound.tokens / 4),
      bytes: Math.floor(bound.bytes / 4),
    }).result;
  };
  /** `how` with what is left of a workbook's sheets to read before judging, first (#3974). */
  const withSheetNotes = (
    how: string,
    sheetsNext: number | undefined,
    notes: readonly string[] = [],
  ): string => {
    const prefixes = [
      ...(sheetsNext !== undefined ? [t("agents.check.sheetsMore", { from: sheetsNext })] : []),
      ...notes,
    ];
    return prefixes.length > 0 ? `${prefixes.join("\n")}\n\n${how}` : how;
  };
  /** What a check of `mind` tells of its Folder's Documents read only in part (#3962). */
  const notReadOfCheck = (
    pairing: AdmittedPairing,
    mind: Mind,
  ): { text: string | null; ids: string[] } => {
    const scopedIds =
      mind.folderId !== null ? scopeOf(pairing, [mind.folderId]) : scopeOf(pairing, undefined);
    const partials = partialFor(scopedIds.length > 0 ? scopedIds : scopeOf(pairing, undefined));
    return {
      text: notReadSummary(partials),
      ids: partials.map((each) => each.id),
    };
  };
  /** A draw of a check IncarnaMind started, as `check_mind_yourself` gives it (#3946). */
  const drawnTask = (mind: Mind, part: DrawnPart, notRead: string | null): AgentCheckTask => ({
    mindId: mind.id,
    title: mindName(mind),
    task: part.task,
    ...(part.frames && part.frames.length > 0 && { frames: part.frames }),
    sentences: part.sentences,
    ...(part.passages !== undefined && { passages: part.passages }),
    left: part.left,
    how: withSheetNotes(part.how ?? RULES_GIVEN, part.sheetsNext, part.sheetNotes),
    ...(part.sheets && part.sheets.length > 0 && { sheets: part.sheets }),
    ...(part.sheetsNext !== undefined && { sheetsNext: part.sheetsNext }),
    ...(notRead !== null && { notRead }),
  });
  const planOfDelivery = (delivery: SheetDeliveryRecord): SheetFramingPlan | undefined =>
    delivery.plan as SheetFramingPlan | undefined;
  const recordDeliveredEntries = (
    sheetsKey: string,
    entries: readonly SheetLineEntry[],
    start: number,
    end: number,
  ) => {
    if (sheetsKey === "") return;
    if (sheetsKey !== lastSheetsKey) {
      lastSheetsKey = sheetsKey;
      deliveredEntryKeys = new Set();
    }
    const keys = sheetEntryKeys(entries);
    for (let i = Math.max(0, start); i < Math.min(end, keys.length); i++) {
      const key = keys[i];
      if (key !== undefined) deliveredEntryKeys.add(key);
    }
  };
  const recordSheetDelivery = (
    mindId: string,
    task: string,
    pairingId: string,
    framingSheets: readonly string[],
    plan: SheetFramingPlan | undefined,
    totalEntries: number,
    deliveredEnd: number,
    usedFraming: boolean,
    sheetsKey = "",
  ) => {
    const requiredEnd = plan ? plan.autoEnd : totalEntries;
    const covered: [number, number][] = deliveredEnd > 0 ? [[0, deliveredEnd]] : [];
    const entries = plan ? plan.entries : flattenFramingSheets(framingSheets);
    if (sheetsKey !== "") {
      recordDeliveredEntries(sheetsKey, entries, 0, usedFraming ? deliveredEnd : entries.length);
    }
    sheetDelivery.record({
      mindId,
      task,
      connection,
      pairingId,
      framingSheets,
      plan,
      sheetsKey,
      requiredEnd,
      totalEntries,
      covered,
      stale: false,
    });
  };
  /**
   * The bound a result's sentences are fitted to beside a workbook's sheets (#3974): sheets taking
   * at most half of what `fixed` leaves go whole beside them; larger ones leave the sentences half
   * of it, and are given in parts in the rest.
   */
  const sentencesBesideSheets = (
    fixed: object,
    sheets: readonly string[],
  ): { whole: boolean; within: ResultBound } => {
    const used = resultSize(fixed);
    const room = {
      tokens: Math.max(0, bound.tokens - used.tokens),
      bytes: Math.max(0, bound.bytes - used.bytes),
    };
    const size = resultSize(sheets);
    if (size.tokens <= room.tokens / 2 && size.bytes <= room.bytes / 2) {
      return { whole: true, within: bound };
    }
    return {
      whole: false,
      within: {
        tokens: bound.tokens - Math.ceil(room.tokens / 2),
        bytes: bound.bytes - Math.ceil(room.bytes / 2),
      },
    };
  };
  /** Every task this connection was given in a check IncarnaMind started, in the order given. */
  const tasksGiven: string[] = [];
  /** How many draws this connection made: each run's first is small, so its first marks come soon. */
  let draws = 0;
  /**
   * This AI's check of a Note asked for in chat, on whichever of its connections it began; with
   * `start`, a new one. Sentences judged in an `again: true` pass are tracked by `lineId` (blockId
   * + occurrence + text) so identical sentences on one page stay distinct, deletions above never
   * skip a shifted sentence, and copies inserted above are still pending (#3941).
   */
  const directKey = (pairingId: string, mindId: string) => `${pairingId}\u0000${mindId}`;
  const nextInOrder = () => {
    deps.checkRuns.order.last += 1;
    return deps.checkRuns.order.last;
  };
  const directCheck = (pairingId: string, mindId: string, start = false): DirectCheck => {
    const { direct } = deps.checkRuns;
    const key = directKey(pairingId, mindId);
    const going = direct.get(key);
    if (going && !start) return going;
    const check: DirectCheck = {
      tasks: new Map(),
      landed: new Map(),
      ended: false,
      began: nextInOrder(),
      givenAt: new Map(),
      before: going ? [going, ...going.before].slice(0, DIRECT_CHECKS_BEFORE) : [],
    };
    if (going) going.before = [];
    direct.delete(key);
    direct.set(key, check);
    for (const oldest of direct.keys()) {
      if (direct.size <= DIRECT_CHECKS_KEPT) break;
      direct.delete(oldest);
    }
    return check;
  };
  /** Carries `check` on as the AI's check of the Note again, in place of the one it was over. */
  const resumeCheck = (pairingId: string, mindId: string, check: DirectCheck) => {
    const key = directKey(pairingId, mindId);
    const going = deps.checkRuns.direct.get(key);
    if (going && going !== check) {
      check.before = [going, ...going.before.filter((each) => each !== check)].slice(
        0,
        DIRECT_CHECKS_BEFORE,
      );
      going.before = [];
    }
    deps.checkRuns.direct.delete(key);
    deps.checkRuns.direct.set(key, check);
  };
  /**
   * What a plain check going on gave out and holds results for, told to a call that begins a check
   * of every sentence again over it (#3948); `stands` says which landed results still stand. Null
   * when none stands.
   */
  const overLine = (check: DirectCheck, stands: (id: string) => boolean): string | null => {
    const count = [...check.landed.keys()].filter(stands).length;
    const withSentences = [...check.tasks].filter(([, numbers]) => numbers.size > 0);
    const task = withSentences.at(-1)?.[0];
    if (count === 0 || task === undefined) return null;
    const given = new Set(withSentences.flatMap(([, numbers]) => [...numbers.values()])).size;
    if (withSentences.length > 1) {
      return t("agents.check.againOverTasks", {
        count,
        given,
        tasks: withSentences.length,
        task,
      });
    }
    return t(given === 1 ? "agents.check.againOver.one" : "agents.check.againOver.other", {
      count,
      given,
      task,
    });
  };
  /** A Note's sentences as a check reads them now, drawing no task: all, or those still to judge. */
  const sentencesNow = (
    pairing: AdmittedPairing,
    mindId: string,
    all: boolean,
    scopeMindId: string,
    runKey: string,
  ) => {
    const sentences = deps.checkTask(
      mindId,
      checkReach(pairing),
      all,
      libraryVersionOf(pairing, scopeMindId),
      undefined,
      true,
      runKey,
    );
    return sentences.ok ? sentences.value : null;
  };
  /**
   * Whether a result a check `landed` stands as its own: its sentence is in the Note as it was
   * judged and holds that result still (`now`, the result each sentence holds by its id), and
   * isn't still to judge. An edit gives the sentence another id; a result the User took off, or
   * one whose Document changed, leaves it to judge; any later check's result has another id.
   */
  const standsAmong = (
    now: ReadonlyMap<string, string | null>,
    toJudge: readonly Parameters<typeof sentenceIdOf>[0][],
    landed: ReadonlyMap<string, string | null>,
  ): ((id: string) => boolean) => {
    const open = new Set(toJudge.map(sentenceIdOf));
    return (id) => {
      const result = landed.get(id);
      return result !== undefined && now.has(id) && !open.has(id) && now.get(id) === result;
    };
  };
  /** The result each sentence in the Note holds now, by its id: none for one no check judges. */
  const resultsNow = ({ sentences, skippedIds = [] }: CheckTask) =>
    new Map<string, string | null>([
      ...skippedIds.map((id) => [id, null] as const),
      ...sentences.map((each) => [sentenceIdOf(each), each.result ?? null] as const),
    ]);
  /** "1–34, 40": each run of following numbers as its first and last. */
  const numberRuns = (numbers: readonly number[]): string => {
    const sorted = [...new Set(numbers)].sort((a, b) => a - b);
    const runs: string[] = [];
    let first: number | undefined;
    let last: number | undefined;
    for (const n of [...sorted, Number.NaN]) {
      if (last !== undefined && n === last + 1) {
        last = n;
        continue;
      }
      if (first !== undefined && last !== undefined) {
        runs.push(first === last ? String(first) : `${first}–${last}`);
      }
      first = n;
      last = n;
    }
    return unitsOf(runs, deps.language());
  };
  /**
   * The facts a page of a check leads with once the check has given out sentences before (#3948):
   * the results it holds that stand, by the task that gave them; that IncarnaMind gave those
   * sentences in full, though the AI's program may have cleared that result from view since; and
   * that the page's sentences are the next of the check's `total`, under their own task. A model
   * shown a cleared result, its own report of more sentences than the page holds and nothing after
   * it, told the User it had made up its earlier results (#3948).
   */
  const checkFacts = (
    held: readonly { task: string; numbers: readonly number[] }[],
    page: { task: string; numbers: readonly number[]; total: number; left?: number } | null,
  ): string | undefined => {
    const language = deps.language();
    const count = held.reduce((sum, each) => sum + each.numbers.length, 0);
    const separator = language === "zh-CN" ? "；" : "; ";
    const holds = (): string => {
      const sentences = held
        .map(({ task, numbers }) =>
          t("agents.check.holdsOfTask", { numbers: numberRuns(numbers), task }),
        )
        .join(separator);
      if (sentences.length <= HELD_CHARS) {
        return t(count === 1 ? "agents.check.holds.one" : "agents.check.holds.other", {
          count,
          sentences,
        });
      }
      const counted = held
        .map(({ task, numbers }) =>
          t(
            numbers.length === 1
              ? "agents.check.holdsCountOfTask.one"
              : "agents.check.holdsCountOfTask.other",
            { count: numbers.length, task },
          ),
        )
        .join(separator);
      return counted.length <= HELD_CHARS
        ? t("agents.check.holdsCounted", { count, sentences: counted })
        : t("agents.check.holdsOfTasks", { count, tasks: held.length });
    };
    const nextKey = (numbers: readonly number[], left: number | undefined): MessageKey => {
      const one = numbers.length === 1;
      if (left === undefined) {
        return one ? "agents.check.nextOfCheck.one" : "agents.check.nextOfCheck.other";
      }
      if (left === 0) {
        return one ? "agents.check.nextOfCheck.last.one" : "agents.check.nextOfCheck.last.other";
      }
      return one ? "agents.check.nextOfCheck.more.one" : "agents.check.nextOfCheck.more.other";
    };
    const lines = [
      ...(count > 0
        ? [
            holds(),
            t(count === 1 ? "agents.check.holdsGiven.one" : "agents.check.holdsGiven.other"),
          ]
        : []),
      ...(page && page.numbers.length > 0
        ? [
            t(nextKey(page.numbers, page.left), {
              count: page.numbers.length,
              total: page.total,
              numbers: numberRuns(page.numbers),
              task: page.task,
              ...(page.left !== undefined && page.left > 0 && { left: page.left }),
            }),
          ]
        : []),
    ];
    return lines.length > 0
      ? lines.reduce((text, line) => `${text}${gap(language, text, line)}${line}`)
      : undefined;
  };
  /**
   * The `landed` results that stand, by the task that gave each sentence last, in the order the
   * `tasks` (each number's sentence, by its id) were given.
   */
  const heldIn = (
    tasks: ReadonlyMap<string, ReadonlyMap<number, string>>,
    landed: Iterable<string>,
    stands: (id: string) => boolean = () => true,
  ) => {
    const taskOf = new Map<string, { task: string; n: number }>();
    for (const [task, numbers] of tasks) {
      for (const [n, id] of numbers) taskOf.set(id, { task, n });
    }
    const byTask = new Map<string, number[]>();
    for (const id of landed) {
      const at = taskOf.get(id);
      if (!at || !stands(id)) continue;
      const numbers = byTask.get(at.task);
      if (numbers) numbers.push(at.n);
      else byTask.set(at.task, [at.n]);
    }
    return [...tasks.keys()].flatMap((task) => {
      const numbers = byTask.get(task);
      return numbers ? [{ task, numbers }] : [];
    });
  };
  /**
   * The facts a part of a shared check this run draws leads with, of the tasks this run drew: on a
   * part a report hands on always, on one a call draws once this run holds a result.
   */
  const sharedFacts = (share: CheckShare, part: DrawnPart, handed: boolean): string | undefined => {
    const drawn = new Map<string, Map<number, string>>();
    for (const task of tasksGiven) {
      const entry = share.tasks.get(task);
      if (!entry) continue;
      const numbers = new Map<number, string>();
      entry.numbers.forEach((n, at) => {
        const line = entry.lines[at];
        if (line !== undefined) numbers.set(n, line);
      });
      drawn.delete(task);
      drawn.set(task, numbers);
    }
    const held = heldIn(drawn, share.landed);
    if (!handed && held.length === 0) return undefined;
    return checkFacts(held, {
      task: part.task,
      numbers: part.sentences.map((each) => each.n),
      total: share.all.size,
    });
  };
  /**
   * The standing results and live sentence total for a conversation check's share, read from the
   * Note once per drawn page (#4057), matching `directPage`'s live `standsAmong` check (#3948).
   */
  const standingShareState = (
    pairing: AdmittedPairing,
    mindId: string,
    scopeMindId: string,
    runKey: string,
    share: CheckShare,
    pending: readonly Parameters<typeof sentenceIdOf>[0][],
  ) => {
    const drawn = new Map<string, Map<number, string>>();
    for (const [task, entry] of share.tasks) {
      if (entry.numbers.length === 0) continue;
      const numbers = new Map<number, string>();
      entry.numbers.forEach((n, at) => {
        const line = entry.lines[at];
        if (line !== undefined) numbers.set(n, line);
      });
      if (numbers.size > 0) drawn.set(task, numbers);
    }
    const inNote = sentencesNow(pairing, mindId, true, scopeMindId, runKey);
    const now = inNote ? resultsNow(inNote) : null;
    const toJudge = now
      ? (sentencesNow(pairing, mindId, false, scopeMindId, runKey)?.sentences ?? null)
      : null;
    const stands = now && toJudge ? standsAmong(now, toJudge, share.landedResults) : () => true;
    const held = heldIn(drawn, share.landedResults.keys(), stands);
    const skippedNow = new Set(inNote?.skippedIds ?? []);
    const total = new Set([
      ...[...share.all].filter(
        (id) =>
          now === null ||
          (now.has(id) && (!skippedNow.has(id) || share.landedResults.get(id) === null)),
      ),
      ...pending.map(sentenceIdOf),
    ]).size;
    return { held, total };
  };
  /** Lines naming sentences to report again first, by their numbers on this page (#3948). */
  const redoLeadOf = (
    redo: Redo | undefined,
    entries: readonly { n: number; id: string }[],
  ): string | undefined => {
    if (!redo) return undefined;
    const line = (why: "unreported" | "unconfirmed", keys: readonly [MessageKey, MessageKey]) => {
      const ns = entries.flatMap((each) => (redo.why.get(each.id) === why ? [each.n] : []));
      return ns.length === 0
        ? []
        : [
            t(ns.length === 1 ? keys[0] : keys[1], {
              sentences: unitsOf(ns.map(String), deps.language()),
            }),
          ];
    };
    const lines = [
      ...line("unreported", [
        "agents.check.redoUnreported.one",
        "agents.check.redoUnreported.other",
      ]),
      ...line("unconfirmed", [
        "agents.check.redoUnconfirmed.one",
        "agents.check.redoUnconfirmed.other",
      ]),
      ...citeLines(
        entries.flatMap((each) => {
          const documents = redo.changedCites.get(each.id);
          return documents ? [{ n: each.n, documents }] : [];
        }),
        entries.flatMap((each) => (redo.unknownCites.has(each.id) ? [each.n] : [])),
      ),
      ...entries.flatMap((each) =>
        (redo.problems.get(each.id) ?? []).map((problem) => `${each.n}: ${problem}`),
      ),
    ];
    return lines.length > 0 ? lines.join("\n") : undefined;
  };
  /** A report's sentences to report again, by the ids its task gave them (`byNumber`). */
  const redoOf = (
    byNumber: ReadonlyMap<number, string> | undefined,
    unreported: readonly number[],
    unconfirmed: readonly number[],
    workings: readonly { n: number; problem: string }[],
    cites: {
      changed: readonly { n: number; documents: readonly string[] }[];
      unknown: readonly number[];
    },
  ): Redo => {
    const why = new Map<string, "unreported" | "unconfirmed">();
    for (const n of unreported) {
      const id = byNumber?.get(n);
      if (id !== undefined) why.set(id, "unreported");
    }
    // A result left unmarked for its cites was given, not left out: IncarnaMind couldn't take it.
    for (const n of [...unconfirmed, ...cites.changed.map((each) => each.n), ...cites.unknown]) {
      const id = byNumber?.get(n);
      if (id !== undefined) why.set(id, "unconfirmed");
    }
    const changedCites = new Map<string, readonly string[]>();
    for (const { n, documents } of cites.changed) {
      const id = byNumber?.get(n);
      if (id !== undefined) changedCites.set(id, documents);
    }
    const unknownCites = new Set(
      cites.unknown.flatMap((n) => {
        const id = byNumber?.get(n);
        return id === undefined ? [] : [id];
      }),
    );
    const problems = new Map<string, string[]>();
    for (const { n, problem } of workings) {
      const id = byNumber?.get(n);
      if (id !== undefined && why.has(id)) problems.set(id, [...(problems.get(id) ?? []), problem]);
    }
    return { why, problems, changedCites, unknownCites };
  };
  const sentenceIdOf = (each: {
    n: number;
    text: string;
    id?: string;
    cell?: string;
    row?: string;
    column?: string;
  }) =>
    each.id ??
    `${each.cell ?? ""}\u0000${each.row ?? ""}\u0000${each.column ?? ""}\u0000${each.n}\u0000${each.text}`;
  /** The workbook `sheets` text this connection last received, so unchanged sheets aren't resent. */
  let lastSheetsKey: string | null = null;

  const rowsAsked = (
    sheets: readonly string[] | undefined,
    sheetFraming: readonly SheetFramingInput[] | undefined,
  ): boolean => (sheets?.length ?? 0) > 0 && rowsWithoutFiguresOf(sheetFraming).listed.length > 0;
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
    howOf: (holds: { framed: boolean; sheets: boolean; rows: boolean }) => string,
    includeUnchangedSheets = false,
    onTask?: (task: string) => void,
    conversation?: {
      scopeMindId: string;
      runKey: string;
      handed: boolean;
      afterAlone: boolean;
      redo?: Redo;
      numbering?: CheckNumbering;
    },
  ): Promise<Judged<DrawnTask>> => {
    const buildRequiredForOf = (
      sheets: readonly string[] | undefined,
      framingSheets: readonly string[] | undefined,
      sheetFraming: readonly SheetFramingInput[] | undefined,
    ) => {
      const buildRequiredFor = (sentencesToCheck: readonly { cell?: string }[]) => {
        if (!sheets || sheets.length === 0) return null;
        const priorities = prioritySheetsFor(sentencesToCheck);
        const orderedFraming = orderFramingSheets(framingSheets ?? sheets, priorities);
        if (sheetFraming && sheetFraming.length > 0) {
          const plan = buildSheetFramingPlan(sheetFraming, priorities);
          return {
            framingSheets: orderedFraming,
            plan,
            required: plan.entries.slice(0, plan.autoEnd),
            requiredEnd: plan.autoEnd,
            totalEntries: plan.entries.length,
          };
        }
        const entries = flattenFramingSheets(orderedFraming);
        return {
          framingSheets: orderedFraming,
          plan: undefined,
          required: entries,
          requiredEnd: entries.length,
          totalEntries: entries.length,
        };
      };
      const sheetsKey = sheets && sheets.length > 0 ? JSON.stringify(sheets) : null;
      const isCoveredUnderLastKey = (sentencesToCheck: readonly { cell?: string }[]): boolean => {
        if (sheetsKey === null || sheetsKey !== lastSheetsKey) return false;
        const req = buildRequiredFor(sentencesToCheck);
        if (!req || req.required.length === 0) return true;
        return sheetEntryKeys(req.required).every((key) => deliveredEntryKeys.has(key));
      };
      return { sheetsKey, buildRequiredFor, isCoveredUnderLastKey };
    };

    const party =
      grant?.kind === "check"
        ? (grant.runPrefix ?? "check")
        : grant?.kind === "conversation"
          ? (grant.checkRunPrefix ?? "conversation")
          : undefined;

    if (conversation) {
      const { scopeMindId, runKey, handed, afterAlone, redo, numbering } = conversation;
      const prioritize = redo && redo.why.size > 0 ? new Set(redo.why.keys()) : undefined;
      let tooLongTotal = 0;
      const tooLongVerdicts: CheckVerdictEntry[] = [];
      for (;;) {
        const peeked = deps.checkTask(
          mindId,
          checkReach(pairing),
          every,
          libraryVersionOf(pairing, scopeMindId),
          {
            share,
            most: Number.MAX_SAFE_INTEGER,
            ...(prioritize && { prioritize }),
            ...(party !== undefined && { party }),
            ...(numbering && { numbering }),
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
        const allPending = peeked.value.sentences;
        const pageCap = Math.min(allPending.length, CONVERSATION_CHECK_PAGE_SENTENCES);
        const { sheets, framingSheets, sheetFraming, frames } = peeked.value;
        const frameById = new Map((frames ?? []).map((each) => [each.id, each]));
        const { sheetsKey, buildRequiredFor, isCoveredUnderLastKey } = buildRequiredForOf(
          sheets,
          framingSheets,
          sheetFraming,
        );
        const sentSheets =
          sheets &&
          sheets.length > 0 &&
          (includeUnchangedSheets || !isCoveredUnderLastKey(allPending))
            ? sheets
            : undefined;
        const sentFramingSheets = sentSheets ? (framingSheets ?? sentSheets) : undefined;
        const sentSheetFraming = sentSheets ? sheetFraming : undefined;
        const how = howOf({
          framed: peeked.value.framed === true,
          sheets: sheets !== undefined && sheets.length > 0,
          rows: rowsAsked(sentSheets, sentSheetFraming),
        });
        const suffixDigits = String(share.tasks.size + 2).length;
        const provisionalTask = `${peeked.value.task.split(".")[0]}.${"9".repeat(suffixDigits)}`;
        const framesOf = (list: readonly AgentCheckSentence[]) => {
          const seen = new Set<number>();
          const kept: AgentCheckFrame[] = [];
          for (const each of list) {
            if (each.frame === undefined || seen.has(each.frame)) continue;
            seen.add(each.frame);
            const found = frameById.get(each.frame);
            if (found) kept.push(found);
          }
          return kept;
        };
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
        const tooLongIds: string[] = [];
        for (const candidate of allPending.slice(0, pageCap)) {
          const { id: _id, ...own } = candidate;
          const ownFrames = framesOf([own]);
          const ok = resultFits(
            page({
              task: provisionalTask,
              ...(ownFrames.length > 0 && { frames: ownFrames }),
              sentences: [own],
              left: Number.MAX_SAFE_INTEGER,
              how: RULES_GIVEN,
              ...pagedSheets,
            }),
          );
          if (!ok) tooLongIds.push(sentenceIdOf(candidate));
        }
        if (tooLongIds.length > 0) {
          const longIds = new Set(tooLongIds);
          const claimedLong = deps.checkTask(
            mindId,
            checkReach(pairing),
            every,
            libraryVersionOf(pairing, scopeMindId),
            {
              share,
              most: longIds.size,
              onlyIds: longIds,
              ...(party !== undefined && { party }),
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
          const sentFrames = framesOf(sentences);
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
            ...(sentFrames.length > 0 && { frames: sentFrames }),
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
            ? fitWhile(pageCap, (count) => pageOf(count, { sheets: sentSheets, sheetNotes })).count
            : fitWhileBound(pageCap, (count) => pageOf(count, pagedSheets), beside.within).count;
          // A sentence too long for its share beside the sheets still goes, its sheets all in parts.
          if (shownCount === 0) {
            shownCount = fitWhile(pageCap, (count) => pageOf(count, pagedSheets)).count;
          }
        } else {
          shownCount = fitWhile(pageCap, (count) => pageOf(count, {})).count;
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
        const claimed = deps.checkTask(
          mindId,
          checkReach(pairing),
          every,
          libraryVersionOf(pairing, scopeMindId),
          {
            share,
            most: keptIds.length,
            ...(prioritize && { prioritize }),
            onlyIds: keptSet,
            ...(party !== undefined && { party }),
            ...(numbering && { numbering }),
          },
        );
        if (!claimed.ok) return claimed;
        if (claimed.value.sentences.length === 0) continue;
        const claimedTask = claimed.value.task;
        if (!sheets || sheets.length === 0) {
          fallbackNonWorkbookTasks.add(claimedTask);
        }
        const finalSentences: AgentCheckSentence[] = claimed.value.sentences.map((each) => {
          const { id: _id, ...pub } = each;
          return pub;
        });
        const finalIds = claimed.value.sentences.map(sentenceIdOf);
        const finalFrames = claimed.value.frames;
        heldTasks.set(mindId, claimedTask);
        tasksGiven.push(claimedTask);
        onTask?.(claimedTask);
        const finalFacts = factsFor(
          claimedTask,
          finalSentences.map((each) => each.n),
          share.left,
        );
        const finalRedoLead = redoLeadOf(
          redo,
          finalSentences.map((each, index) => ({ n: each.n, id: finalIds[index] ?? "" })),
        );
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
        return {
          ok: true,
          value: {
            task: claimedTask,
            ...(finalFrames && finalFrames.length > 0 && { frames: finalFrames }),
            sentences: finalSentences,
            how,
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

    const take = (count: number) =>
      deps.checkTask(mindId, checkReach(pairing), every, libraryVersionOf(pairing, mindId), {
        share,
        most: count,
        ...(party !== undefined && { party }),
      });
    const buttonTooLongVerdicts: CheckVerdictEntry[] = [];
    for (;;) {
      const drawn = take(draws === 0 ? FIRST_DRAW : NEXT_DRAW);
      if (!drawn.ok || drawn.value.sentences.length === 0) {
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
      draws += 1;
      const { task, sheets, framingSheets, sheetFraming, frames } = drawn.value;
      const frameById = new Map((frames ?? []).map((each) => [each.id, each]));
      if (!sheets || sheets.length === 0) {
        fallbackNonWorkbookTasks.add(task);
      }
      const { sheetsKey, buildRequiredFor, isCoveredUnderLastKey } = buildRequiredForOf(
        sheets,
        framingSheets,
        sheetFraming,
      );
      const sentSheets =
        sheets &&
        sheets.length > 0 &&
        (includeUnchangedSheets || !isCoveredUnderLastKey(drawn.value.sentences))
          ? sheets
          : undefined;
      const sentFramingSheets = sentSheets ? (framingSheets ?? sentSheets) : undefined;
      const sentSheetFraming = sentSheets ? sheetFraming : undefined;
      const how = howOf({
        framed: drawn.value.framed === true,
        sheets: sheets !== undefined && sheets.length > 0,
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
        deps.giveBack(task, share);
        if (heldTasks.get(mindId) === task) heldTasks.delete(mindId);
        throw error;
      }
      const fitWith = (
        sheetsPart: Pick<DrawnPart, "sheets" | "sheetsNext" | "sheetNotes">,
        within: ResultBound,
        alonePart: Pick<DrawnPart, "sheets" | "sheetsNext" | "sheetNotes">,
      ) =>
        fitted(
          read,
          (sentences, passages, sentFrames) =>
            build({
              task,
              ...(sentFrames.length > 0 && { frames: sentFrames }),
              sentences,
              passages,
              left: share.left + (drawn.value.sentences.length - sentences.length),
              how,
              ...sheetsPart,
            }),
          frameById,
          // The longest count left, so a sentence's own page is the same size in every draw.
          (sentence, ownFrames) =>
            resultFits(
              page({
                task,
                ...(ownFrames.length > 0 && { frames: ownFrames }),
                sentences: [sentence],
                passages: [],
                left: Number.MAX_SAFE_INTEGER,
                how: RULES_GIVEN,
                ...alonePart,
              }),
            ),
          (value) => resultFitsBound(value, within),
        );
      let fit: ReturnType<typeof fitted>;
      if (sentSheets) {
        const sheetNotes = omittedSheetLines(
          sentSheetFraming && sentSheetFraming.length > 0
            ? buildSheetFramingPlan(sentSheetFraming, prioritySheetsFor(drawn.value.sentences))
            : undefined,
        );
        const paged = { sheets: [], sheetsNext: Number.MAX_SAFE_INTEGER, sheetNotes };
        const beside = sentencesBesideSheets(
          build({ task, sentences: [], passages: [], left: share.left, how, ...paged }),
          sentSheets,
        );
        fit = beside.whole
          ? fitWith({ sheets: sentSheets, sheetNotes }, bound, paged)
          : fitWith(paged, beside.within, paged);
        // A sentence too long for its share beside the sheets still goes, its sheets all in parts.
        if (fit.sentences.length === 0) fit = fitWith(paged, bound, paged);
      } else {
        fit = fitWith({}, bound, {});
      }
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
        );
        if (!markedLong.ok) {
          deps.giveBack(task, share);
          if (heldTasks.get(mindId) === task) heldTasks.delete(mindId);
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
            ...(fit.frames && { frames: fit.frames }),
            sentences: fit.sentences,
            passages: fit.passages,
            how,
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
        deps.giveBack(task, share);
        if (heldTasks.get(mindId) === task) heldTasks.delete(mindId);
        // A draw that gave none isn't counted, so a run's first draw stays small.
        draws -= 1;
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
    notRead: string | null,
    runKey: string,
    way: RulesWay,
    lead: DirectCheck | null,
    around: (page: AgentCheckTask, facts?: string) => R,
    redo?: Redo,
  ): DirectPage<R> => {
    const found = deps.checkTask(
      mind.id,
      checkReach(pairing),
      every,
      libraryVersionOf(pairing, scopeMindId),
      undefined,
      false,
      runKey,
      deps.checkRuns.direct.get(directKey(pairing.id, mind.id))?.again?.apart,
    );
    if (!found.ok) throw notJudged(found.reason, mind);
    workOut.checks(pairing.id, mind.id);
    const {
      task,
      frames,
      sentences: allSentences,
      sheets,
      framingSheets,
      sheetFraming,
      framed,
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
    const held = checkStands ? heldIn(check.tasks, check.landed.keys(), checkStands) : [];
    const skippedNow = new Set(inNote?.skippedIds ?? []);
    // A sentence left with nothing to check by another's result is neither given again nor held.
    const total = new Set([
      ...[...check.tasks.values()]
        .flatMap((numbers) => [...numbers.values()])
        .filter(
          (id) =>
            now === null || (now.has(id) && (!skippedNow.has(id) || check.landed.get(id) === null)),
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
    /**
     * A direct task's result with its workbook's sheets in what is left of the bound, the rest
     * in parts read with `sheetsFrom`; with `track`, what was handed out is recorded for the
     * task's report (#3974).
     */
    const packDirectSheets = <P extends object>(
      listed: readonly { cell?: string }[],
      build: SheetsBuild<P>,
      track = true,
    ): P => {
      if (!sheets || sheets.length === 0) {
        if (track) fallbackNonWorkbookTasks.add(task);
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
      if (track) {
        recordSheetDelivery(
          mind.id,
          task,
          pairing.id,
          orderedFraming,
          plan,
          packed.totalEntries,
          packed.deliveredEnd,
          packed.usedFraming,
          JSON.stringify(sheets),
        );
      }
      return build(packed.sheets, packed.sheetsNext, sheetNotes);
    };
    let tooLongNotice: string | undefined;
    if (pendingSentences.length > 0) {
      const pointer = rulesGivenLine(every);
      const howTo = howFor(
        mind.id,
        {
          given: false,
          folderId: mind.folderId,
          framed: framed === true,
          sheets: sheets !== undefined && sheets.length > 0,
          notRead: notRead !== null,
          rows: rowsAsked(sheets, sheetFraming),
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
      const tooLongText = (count: number) =>
        count > 0
          ? t(
              count === 1
                ? "agents.check.sentenceTooLong.one"
                : "agents.check.sentenceTooLong.other",
              { count },
            )
          : undefined;
      // Every sentence is sized alone in a task of its own, all saying the same counts.
      const moreTexts = new Map<string, string | undefined>();
      const shown = ({ id: _id, ...sentence }: (typeof pendingSentences)[number]) => sentence;
      const buildTask = (
        list: typeof pendingSentences,
        rest: number,
        totalCount: number,
        useSheets: string[] | undefined,
        sheetsNext: number | undefined,
        sheetNotes: readonly string[],
        longCount: number,
        how: string,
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
        const listFrames = (frames ?? []).filter((each) => used.has(each.id));
        return {
          mindId: mind.id,
          title,
          task,
          how: withSheetNotes(how, sheetsNext, sheetNotes),
          ...(listFrames.length > 0 && { frames: listFrames }),
          sentences: list.map(shown),
          ...(useSheets && useSheets.length > 0 && { sheets: useSheets }),
          ...(sheetsNext !== undefined && { sheetsNext }),
          ...(notRead !== null && { notRead }),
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
        if (!markedLong.ok) throw notJudged(markedLong.reason, mind);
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
      const tooLongItems: typeof pendingSentences = [];
      let eligible: typeof pendingSentences = [];
      // A sentence's task alone is written out as its frame's task with no sentence, the
      // sentence's JSON between the brackets: each part is sized once, and the sizes add
      // up (#3948).
      const envelopes = new Map<number | undefined, Map<number, JsonSize>>();
      const envelopeOf = (sentence: (typeof pendingSentences)[number], longCount: number) => {
        const byCount = envelopes.get(sentence.frame) ?? new Map<number, JsonSize>();
        envelopes.set(sentence.frame, byCount);
        let size = byCount.get(longCount);
        if (size === undefined) {
          size = jsonSize({
            ...buildTask(
              [sentence],
              pendingSentences.length - 1,
              pendingSentences.length,
              undefined,
              undefined,
              [],
              longCount,
              rulesGivenLine(true),
            ),
            sentences: [],
          });
          byCount.set(longCount, size);
        }
        return size;
      };
      for (const sentence of pendingSentences) {
        const alone = [envelopeOf(sentence, tooLongItems.length + 1), jsonSize(shown(sentence))];
        if (joinedFits(alone, bound)) eligible.push(sentence);
        else tooLongItems.push(sentence);
      }
      if (tooLongItems.length > 0) {
        markTooLongBatch(tooLongItems);
        tooLongNotice = tooLongText(tooLongItems.length);
      }
      // Match the per-sentence size test against the exact final page envelope so a boundary
      // sentence never yields an empty `sentences: []` part first (#3941).
      while (eligible.length > 0) {
        const pageOf = (
          count: number,
          useSheets: string[] | undefined,
          sheetsNext: number | undefined,
          sheetNotes: readonly string[],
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
            tooLongItems.length,
            how === pointer ? said : leadOf(said, list),
          );
        };
        const fitting = (how: string, wrap: (page: AgentCheckTask) => object): number => {
          if (!sheets || sheets.length === 0) {
            return fitWhile(eligible.length, (count) =>
              wrap(pageOf(count, undefined, undefined, [], how)),
            ).count;
          }
          const sheetNotes = omittedSheetLines(
            sheetFraming && sheetFraming.length > 0
              ? buildSheetFramingPlan(sheetFraming, prioritySheetsFor(eligible))
              : undefined,
          );
          const paged = (count: number) =>
            wrap(pageOf(count, [], Number.MAX_SAFE_INTEGER, sheetNotes, how));
          const beside = sentencesBesideSheets(paged(0), sheets);
          const count = beside.whole
            ? fitWhile(eligible.length, (each) =>
                wrap(pageOf(each, sheets, undefined, sheetNotes, how)),
              ).count
            : fitWhileBound(eligible.length, paged, beside.within).count;
          // A sentence too long for its share beside the sheets still goes, its sheets all in parts.
          return count > 0 ? count : fitWhile(eligible.length, paged).count;
        };
        const shownCount = fitting(rules.how, handedOn);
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
            return {
              kind: "alone",
              result: around({
                mindId: mind.id,
                title,
                task,
                how: leadOf(rules.how, []),
                sentences: [],
                ...(notRead !== null && { notRead }),
                more:
                  joinLeft(tooLongNotice, t("agents.check.rulesAlone", { call: callFor(every) })) ??
                  t("agents.check.rulesAlone", { call: callFor(every) }),
              }),
              sent: rules.sent,
            };
          }
          const [firstTooLong, ...restEligible] = eligible;
          if (firstTooLong) {
            tooLongItems.push(firstTooLong);
            markTooLongBatch([firstTooLong]);
            tooLongNotice = tooLongText(tooLongItems.length);
          }
          eligible = restEligible;
          continue;
        }
        const shown = eligible.slice(0, shownCount);
        deps.keepTaskOnly(
          mind.id,
          task,
          shown.map((each) => each.n),
        );
        recordAgainTask(shown);
        const named = check.tasks.get(task) ?? new Map<number, string>();
        for (const each of shown) named.set(each.n, sentenceIdOf(each));
        check.tasks.delete(task);
        check.tasks.set(task, named);
        check.givenAt.set(task, nextInOrder());
        check.ended = false;
        lastDirectTaskByMind.set(mind.id, task);
        return {
          kind: "page",
          result: packDirectSheets(shown, (useSheets, sheetsNext, sheetNotes) =>
            handedOn(pageOf(shownCount, useSheets, sheetsNext, sheetNotes)),
          ),
          count: shownCount,
          ...(rules.sent && { sent: rules.sent }),
        };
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
      ...(sheets && { sheets }),
      ...(sheetFraming && { sheetFraming }),
      packSheets: packDirectSheets,
    };
  };

  /**
   * A draw's result with its workbook's sheets in what is left of the bound, the rest in parts read
   * with `sheetsFrom`, and what was handed out recorded for the task's report (#3974).
   */
  const packDrawn = <R extends object>(
    mindId: string,
    pairingId: string,
    drawn: DrawnTask,
    left: number,
    build: (part: DrawnPart) => R,
  ): R => {
    const { sentences, passages, sheets, framingSheets, sheetFraming, inheritedSheets } = drawn;
    const { task, frames, how, facts, redoLead } = drawn;
    const head = {
      task,
      ...(frames && frames.length > 0 && { frames }),
      ...(how !== undefined && { how }),
      ...(facts !== undefined && { facts }),
      ...(redoLead !== undefined && { redoLead }),
    };
    if (sheets && sheets.length > 0) {
      const priorities = prioritySheetsFor(sentences);
      const plan =
        sheetFraming && sheetFraming.length > 0
          ? buildSheetFramingPlan(sheetFraming, priorities)
          : undefined;
      const sheetNotes = omittedSheetLines(plan);
      const orderedFraming = orderFramingSheets(framingSheets ?? sheets, priorities);
      const packed = packWorkbookSheets({
        sheets,
        framingSheets: orderedFraming,
        plan,
        withoutFigures: rowsWithoutFiguresOf(sheetFraming),
        from: undefined,
        buildResult: (partSheets, sheetsNext) =>
          build({
            ...head,
            sentences,
            ...(passages !== undefined && { passages }),
            left,
            sheets: partSheets,
            sheetsNext,
            sheetNotes,
          }),
        maxTokens: bound.tokens,
        maxBytes: bound.bytes,
      });
      recordSheetDelivery(
        mindId,
        task,
        pairingId,
        orderedFraming,
        plan,
        packed.totalEntries,
        packed.deliveredEnd,
        packed.usedFraming,
        JSON.stringify(sheets),
      );
      return build({
        ...head,
        sentences,
        ...(passages !== undefined && { passages }),
        left,
        sheets: packed.sheets,
        sheetsNext: packed.sheetsNext,
        sheetNotes,
      });
    }
    if (inheritedSheets) {
      sheetDelivery.record({
        mindId,
        task,
        connection,
        pairingId,
        framingSheets: inheritedSheets.framingSheets,
        plan: inheritedSheets.plan,
        sheetsKey: inheritedSheets.sheetsKey,
        requiredEnd: inheritedSheets.requiredEnd,
        totalEntries: inheritedSheets.totalEntries,
        covered: inheritedSheets.requiredEnd > 0 ? [[0, inheritedSheets.requiredEnd]] : [],
        stale: false,
      });
    }
    return build({ ...head, sentences, ...(passages !== undefined && { passages }), left });
  };

  /**
   * Refuses, whole, a report in a check IncarnaMind started that names a task this connection
   * wasn't given, or a sentence its task doesn't hold: across parties sharing a `CheckShare`, a
   * task and a sentence number together name one sentence, each party sees only its own numbers,
   * and a result meant for another lands on none (#3946, #4057).
   */
  const inItsTask = (share: CheckShare, task: string, numbers: readonly number[]) => {
    const holds = (each: string) => share.tasks.get(each);
    const mine = tasksGiven.filter((each) => holds(each)?.givenBack === false);
    const words = () =>
      mine
        .map((each) => {
          const held = holds(each)?.numbers ?? [];
          return t(held.length === 1 ? "agents.check.taskHolds.one" : "agents.check.taskHolds", {
            task: each,
            sentences: numberRuns(held),
          });
        })
        .join(deps.language() === "zh-CN" ? "；" : "; ");
    const entry = holds(task);
    if (!tasksGiven.includes(task) || !entry) {
      throw mine.length === 0
        ? new AgentRefusedError("changed", t("agents.check.taskChanged"))
        : new AgentRefusedError("invalid", t("agents.check.notYourTask", { task, tasks: words() }));
    }
    if (entry.givenBack) throw new AgentRefusedError("changed", t("agents.check.taskChanged"));
    const foreign = [...new Set(numbers.filter((n) => !entry.numbers.includes(n)))];
    if (foreign.length > 0) {
      throw new AgentRefusedError(
        "invalid",
        t("agents.check.notInTask", {
          sentences: unitsOf(foreign.map(String), deps.language()),
          task,
          tasks: words(),
        }),
      );
    }
  };

  const recheckKept = (kept: AgentCitation) =>
    deps.recheck({
      documentId: kept.documentId,
      quote: kept.quote,
      pageFrom: kept.pageFrom,
      pageTo: kept.pageTo,
      location: kept.location,
    });

  /** A minted Citation as its Document holds it now; null unless its quote is found there. */
  const foundNow = (kept: AgentCitation, now: CitationRecheck): Citation | null =>
    now.check === "found" && now.contentHash !== null
      ? {
          passageId: now.passageId ?? kept.passageId,
          documentId: kept.documentId,
          documentName: kept.documentName,
          contentHash: now.contentHash,
          pageFrom: now.pageFrom,
          pageTo: now.pageTo,
          location: now.location ?? kept.location,
          quote: kept.quote,
          check: "found",
          checkReason: null,
        }
      : null;

  /**
   * Finds a unique live, in-scope, citable Citation of this pairing at edit distance 1 from
   * `rawInner` (#4033, #4065). Short handles carry a leading `:` so they match only `[:P.Sxx]`
   * handles and never collide with legacy 8-char tokens. Returns null whenever 0 or >= 2
   * candidates match, and never crosses pairings or reveals walled/unshared/cited-outside Documents.
   */
  const uniqueNearCitation = (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    live: readonly LiveDocument[],
    rawInner: string,
    recheck: (kept: AgentCitation) => CitationRecheck = recheckKept,
    exactHandle?: { handle: string; index: number; inspected: PassageHandleInfo },
  ): (NearCitationCandidate & { documentId: string }) | null => {
    const byCite = new Map<string, NearCitationCandidate & { documentId: string }>();
    const addSentenceCandidate = (ref: SentenceRef, cite: string): boolean => {
      if (byCite.has(cite)) return true;
      const resolved = resolveLiveSentenceHandle(pairing, inScope, ref, false);
      if (resolved.status !== "found" || !resolved.citation || !resolved.passage) return true;
      byCite.set(cite, {
        cite,
        quote: resolved.citation.quote,
        document: resolved.citation.documentName,
        documentId: resolved.passage.documentId,
        location: label(
          resolved.citation.location,
          resolved.citation.pageFrom,
          resolved.citation.pageTo,
          resolved.passage.documentId,
          resolved.citation.quote,
        ),
      });
      return byCite.size <= 1;
    };
    if (rawInner.startsWith(":")) {
      for (const ref of passageCites.nearShortSentenceRefs(pairing.id, rawInner.slice(1))) {
        const cite = shortSentenceTag(ref.passageNumber, ref.index, ref.check);
        if (
          !addSentenceCandidate(
            { handle: "", index: ref.index, passageNumber: ref.passageNumber, check: ref.check },
            cite,
          )
        ) {
          return null;
        }
      }
      if (byCite.size !== 1) return null;
      return byCite.values().next().value ?? null;
    }
    for (const kept of deps.citations.near(pairing.id, rawInner)) {
      if (!inScope.has(kept.documentId) || deps.notCited(kept.passageId)) continue;
      const now = recheck(kept);
      if (now.check !== "found") continue;
      const cite = citeTag(kept.token);
      if (byCite.has(cite)) continue;
      byCite.set(cite, {
        cite,
        quote: kept.quote,
        document: withShownName(kept, live).documentName,
        documentId: kept.documentId,
        location: label(
          now.location ?? kept.location,
          now.pageFrom,
          now.pageTo,
          kept.documentId,
          kept.quote,
        ),
      });
      if (byCite.size > 1) return null;
    }
    for (const ref of passageCites.nearSentenceRefs(pairing.id, rawInner)) {
      if (
        !addSentenceCandidate(
          { handle: ref.handle, index: ref.index },
          sentenceTag(ref.handle, ref.index),
        )
      ) {
        return null;
      }
    }
    if (exactHandle && !deps.notCited(exactHandle.inspected.passageId)) {
      const askedIndex = String(exactHandle.index);
      for (let k = 1; k <= exactHandle.inspected.sentenceCount; k += 1) {
        if (k === exactHandle.index || !isEditDistanceOne(String(k), askedIndex)) continue;
        if (
          !addSentenceCandidate(
            { handle: exactHandle.handle, index: k },
            sentenceTag(exactHandle.handle, k),
          )
        ) {
          return null;
        }
      }
    }
    if (byCite.size !== 1) return null;
    return byCite.values().next().value ?? null;
  };

  type CitationAdvice = { text: string; documentId?: string };

  const unknownTokenAdvice = (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    live: readonly LiveDocument[],
    token: string,
    recheck: (kept: AgentCitation) => CitationRecheck = recheckKept,
  ): CitationAdvice => {
    const near = uniqueNearCitation(pairing, inScope, live, token, recheck);
    return near
      ? { text: formatNearCitationAdvice(near, t), documentId: near.documentId }
      : { text: t("agents.propose.citationUnknownToken") };
  };

  const inspectedStandsAtPlace = (
    inspected: PassageHandleInfo | null,
    passage: WindowedPassage | null,
  ): boolean =>
    inspected !== null &&
    passage !== null &&
    (passage.contentHash === inspected.contentHash ||
      (inspected.place?.before !== undefined &&
        textBefore(passage.documentId, passage.contentHash)?.[passage.position] ===
          inspected.place.before));

  const unknownHandleAdvice = (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    live: readonly LiveDocument[],
    ref: SentenceRef,
    recheck: (kept: AgentCitation) => CitationRecheck = recheckKept,
  ): CitationAdvice => {
    if (ref.passageNumber !== undefined && ref.check !== undefined) {
      const inspected = passageCites.inspectNumber(pairing.id, ref.passageNumber, (id, place) =>
        passageSnapshot(pairing, inScope, id, place),
      );
      const passage = inspected ? findPassageInScope(pairing, inScope, inspected.passageId) : null;
      if (inspected && (!passage || deps.notCited(passage.passageId))) {
        return { text: t("agents.propose.citationUnknownHandle") };
      }
      const inScopeInspected =
        inspected &&
        passage &&
        inspected.sentenceCount > 0 &&
        inspectedStandsAtPlace(inspected, passage)
          ? inspected
          : null;
      // Suppress advice for exact handles of out-of-scope, revoked, not-cited, or changed Passages,
      // but never suppress out-of-range advice for an unissued sentence index on a live in-scope Passage.
      if (
        (!inScopeInspected || ref.index <= inScopeInspected.sentenceCount) &&
        passageCites.ownsExactShortHandle(pairing.id, ref.passageNumber, ref.index, ref.check)
      ) {
        return { text: t("agents.propose.citationUnknownHandle") };
      }
      const near = uniqueNearCitation(
        pairing,
        inScope,
        live,
        `:${ref.passageNumber}.${ref.index}${ref.check}`,
        recheck,
      );
      if (near) return { text: formatNearCitationAdvice(near, t), documentId: near.documentId };
      if (inScopeInspected && passage && ref.index > inScopeInspected.sentenceCount) {
        const where = passageReading(passage).location;
        return {
          text: formatOutOfRangeSentenceAdvice(
            ref.index,
            inScopeInspected.sentenceCount,
            passage.documentName,
            where,
            t,
          ),
          documentId: passage.documentId,
        };
      }
      return { text: t("agents.propose.citationUnknownHandle") };
    }
    const inspected = passageCites.inspectHandle(pairing.id, ref.handle, (id, place) =>
      passageSnapshot(pairing, inScope, id, place),
    );
    const passage = inspected ? findPassageInScope(pairing, inScope, inspected.passageId) : null;
    if (inspected && (!passage || deps.notCited(passage.passageId))) {
      return { text: t("agents.propose.citationUnknownHandle") };
    }
    const inScopeInspected =
      inspected &&
      passage &&
      inspected.sentenceCount > 0 &&
      inspectedStandsAtPlace(inspected, passage)
        ? inspected
        : null;
    const near = uniqueNearCitation(
      pairing,
      inScope,
      live,
      `${ref.handle}.${ref.index}`,
      recheck,
      inScopeInspected
        ? { handle: ref.handle, index: ref.index, inspected: inScopeInspected }
        : undefined,
    );
    if (near) return { text: formatNearCitationAdvice(near, t), documentId: near.documentId };
    if (inScopeInspected && passage && ref.index > inScopeInspected.sentenceCount) {
      const where = passageReading(passage).location;
      return {
        text: formatOutOfRangeSentenceAdvice(
          ref.index,
          inScopeInspected.sentenceCount,
          passage.documentName,
          where,
          t,
        ),
        documentId: passage.documentId,
      };
    }
    return { text: t("agents.propose.citationUnknownHandle") };
  };

  const malformedTagAdvice = (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    live: readonly LiveDocument[],
    raw: string,
    recheck: (kept: AgentCitation) => CitationRecheck = recheckKept,
  ): CitationAdvice => {
    const inner = extractNearMalformedInner(raw);
    if (inner !== null) {
      const near = uniqueNearCitation(pairing, inScope, live, inner, recheck);
      if (near) return { text: formatNearCitationAdvice(near, t), documentId: near.documentId };
    }
    return { text: t("agents.propose.citationMalformed") };
  };

  type PendingAdvice =
    | { kind: "token"; token: string; existed: boolean }
    | { kind: "handle"; ref: SentenceRef }
    | { kind: "malformed"; raw: string };

  /**
   * A token in proposed text, looked up for this pairing and checked again against its
   * Document as it is now: found, Needs re-check once the Document changed, or Quote not found.
   * One that isn't this agent's, or not of its Folders, cites nothing (`cited` null).
   */
  const checkToken = (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    live: readonly LiveDocument[],
    token: string,
    recheck: (kept: AgentCitation) => CitationRecheck = recheckKept,
    deferAdvice = false,
  ): {
    cited: CitedToken | null;
    report: AgentCheckedCitation;
    found: Citation | null;
    disclosedDocumentId?: string;
    pendingAdvice?: PendingAdvice;
  } => {
    const kept = deps.citations.find(pairing.id, token);
    if (!kept || !usable(inScope, kept.documentId)) {
      if (deferAdvice) {
        return {
          cited: null,
          found: null,
          pendingAdvice: { kind: "token", token, existed: kept !== null },
          report: {
            cite: citeTag(token),
            check: "unknown",
            document: null,
            location: null,
            quote: null,
            changed: false,
            text: t("agents.propose.citationUnknownToken"),
          },
        };
      }
      const advice = kept
        ? { text: t("agents.propose.citationUnknownToken") }
        : unknownTokenAdvice(pairing, inScope, live, token, recheck);
      return {
        cited: null,
        found: null,
        ...(advice.documentId !== undefined && { disclosedDocumentId: advice.documentId }),
        report: {
          cite: citeTag(token),
          check: "unknown",
          document: null,
          location: null,
          quote: null,
          changed: false,
          text: advice.text,
        },
      };
    }
    const now = recheck(kept);
    const check = now.check === "found" || now.check === "cant-check" ? now.check : "not-found";
    const changed = now.contentHash !== null && now.contentHash !== kept.contentHash;
    const asMinted = {
      passageId: kept.passageId,
      documentId: kept.documentId,
      documentName: kept.documentName,
      contentHash: kept.contentHash,
      pageFrom: kept.pageFrom,
      pageTo: kept.pageTo,
      location: kept.location,
      quote: kept.quote,
    };
    // Found in the Document now: cited as it is now. Not found after the Document changed: the
    // version it was found in, which the Note shows as needing a check again.
    const found = foundNow(kept, now);
    const attributes = found
      ? { ...found }
      : changed
        ? { ...asMinted, check: "found", checkReason: null }
        : { ...asMinted, check, checkReason: now.checkReason };
    return {
      cited: {
        minted: { documentId: kept.documentId, quote: kept.quote, pageFrom: kept.pageFrom },
        attributes,
        citable: !deps.notCited(kept.passageId),
      },
      found,
      report: {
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
      },
    };
  };

  /** Each token in `texts`, once, as `checkToken` checks it for the pairing now. */
  const tokensIn = (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    texts: readonly string[],
    deferAdvice = false,
  ) => {
    const live = deps.liveDocuments();
    const tokens = new Map<
      string,
      {
        cited: CitedToken | null;
        report: AgentCheckedCitation;
        disclosedDocumentId?: string;
        pendingAdvice?: PendingAdvice;
      }
    >();
    for (const each of texts) {
      for (const match of each.matchAll(CITATION_TOKEN)) {
        const token = match[1] ?? "";
        if (!tokens.has(token)) {
          tokens.set(token, checkToken(pairing, inScope, live, token, recheckKept, deferAdvice));
        }
      }
    }
    return tokens;
  };

  const inlineTagKey = (tag: ParsedInlineTag) => {
    if (tag.kind === "sentence") return sentenceRefKey(tag);
    if (tag.kind === "sentence-list" || tag.kind === "malformed") {
      return `${tag.kind}\u0000${tag.raw}`;
    }
    return `${tag.kind}\u0000${tag.ref}\u0000${tag.quote}`;
  };

  const isNotCitedPlace = (passageId: string, place?: PassagePlace): boolean => {
    if (deps.notCited(passageId)) return true;
    if (!place) return false;
    const atPlace =
      deps.passagesBetween(place.documentId, place.position, place.position)[0] ??
      deps.passagesBetween(place.documentId, 0, 0)[0];
    return atPlace !== undefined && deps.notCited(atPlace.passageId);
  };

  const resolvePassageCite = (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    ref: SentenceRef,
    touch = true,
  ) =>
    ref.passageNumber !== undefined && ref.check !== undefined
      ? passageCites.resolveShort(
          pairing.id,
          ref.passageNumber,
          ref.index,
          ref.check,
          (id, place) => passageSnapshot(pairing, inScope, id, place),
          { touch },
        )
      : passageCites.resolve(
          pairing.id,
          ref.handle,
          ref.index,
          (id, place) => passageSnapshot(pairing, inScope, id, place),
          { touch },
        );

  interface ResolvedInlineFiles {
    foundTags: ParsedInlineTag[];
    byKey: Map<string, string | null>;
    failedReports: AgentCheckedCitation[];
    mintedFiles: { key: string; token: string; raw: string; document: string; quote: string }[];
    read: string[];
  }

  /**
   * Resolves any async file-path inline citations (`[cite:path: exact quote]`) before the final
   * synchronous admission check, so nothing awaits between re-admission and writing the Note (#3753).
   */
  const resolveInlineFileCitations = async (
    texts: readonly string[],
  ): Promise<ResolvedInlineFiles> => {
    const foundTags = findInlineQuoteTags(texts);
    const byKey = new Map<string, string | null>();
    const failedReports: AgentCheckedCitation[] = [];
    const mintedFiles: ResolvedInlineFiles["mintedFiles"] = [];
    const read: string[] = [];
    if (!foundTags.some((each) => each.kind === "file")) {
      return { foundTags, byKey, failedReports, mintedFiles, read };
    }
    if (grant) {
      throw new AgentRefusedError(
        "invalid",
        t(grant.kind === "check" ? "agents.problem.checkRunPath" : "agents.problem.runNoPath"),
      );
    }
    const reachNow = () => new Set(scopeOf(deps.admit(pairingId), undefined));
    let fileChecked = 0;
    for (const tag of foundTags) {
      if (tag.kind !== "file") continue;
      const key = inlineTagKey(tag);
      if (byKey.has(key)) continue;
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
      if (fileChecked >= MAX_CITES) {
        byKey.set(key, null);
        failedReports.push({
          cite: clip(tag.raw, 120),
          check: "not-found",
          document: null,
          location: null,
          quote: tag.quote,
          changed: false,
          text: t("agents.propose.citationTooManyFiles", { max: MAX_CITES }),
        });
        continue;
      }
      fileChecked += 1;
      const before = deps.admit(pairingId);
      if (!before.propose) {
        throw new AgentRefusedError("read-only", t("agents.problem.read-only"));
      }
      const filed = await deps.citeFile(
        text(tag.ref, "path", MAX_PATH_CHARS),
        tag.quote,
        before.name,
        (documentId) => reachNow().has(documentId),
      );
      const after = deps.admit(pairingId);
      read.push(filed.documentId);
      const found = filed.citation;
      if (found && deps.notCited(found.passageId)) {
        throw new AgentRefusedError("invalid", WORKINGS_NOT_CITED);
      }
      if (found) {
        const minted = mint(after, found);
        byKey.set(key, citeTag(minted.token));
        mintedFiles.push({
          key,
          token: minted.token,
          raw: tag.raw,
          document: filed.name,
          quote: tag.quote,
        });
      } else {
        byKey.set(key, null);
        const reason = t("agents.propose.citationNotFoundFile");
        failedReports.push({
          cite: clip(tag.raw, 120),
          check: "not-found",
          document: filed.name,
          location: null,
          quote: tag.quote,
          changed: false,
          text: filed.notRead ? `${reason} ${filed.notRead}` : reason,
        });
      }
    }
    return { foundTags, byKey, failedReports, mintedFiles, read };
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
    const { foundTags, byKey, failedReports, mintedFiles, read } = files;
    const extraReportSources = new Map<
      AgentCheckedCitation,
      { documentId?: string; pendingAdvice?: PendingAdvice }
    >();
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
      failedReports.push({
        cite: clip(raw, 120),
        check: "unknown",
        document: null,
        location: null,
        quote: null,
        changed: false,
        text: t("agents.propose.citationUnknownHandle"),
      });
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
          const report: AgentCheckedCitation = {
            cite: clip(raw, 120),
            check: "unknown",
            document: null,
            location: null,
            quote: null,
            changed: false,
            text: t("agents.propose.citationUnknownHandle"),
          };
          extraReportSources.set(report, { pendingAdvice: { kind: "handle", ref } });
          failedReports.push(report);
          return null;
        }
        const advice = unknownHandleAdvice(pairing, inScope, liveDocs(), ref, recheckKept);
        const report: AgentCheckedCitation = {
          cite: clip(raw, 120),
          check: "unknown",
          document: null,
          location: null,
          quote: null,
          changed: false,
          text: advice.text,
        };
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
      const citation = deps.citing.citeQuote(passage.passageId, looked.quote);
      if (!citation) return unknownHandle(singleKey, raw);
      const replacement = recordPassageCitation(raw, passage, citation);
      byKey.set(singleKey, replacement);
      return replacement;
    };

    for (const tag of foundTags) {
      if (tag.kind === "file") continue;
      const key = inlineTagKey(tag);
      if (byKey.has(key)) continue;
      if (tag.kind === "malformed") {
        byKey.set(key, null);
        if (deferAdvice) {
          const report: AgentCheckedCitation = {
            cite: clip(tag.raw, 120),
            check: "unknown",
            document: null,
            location: null,
            quote: null,
            changed: false,
            text: t("agents.propose.citationMalformed"),
          };
          extraReportSources.set(report, { pendingAdvice: { kind: "malformed", raw: tag.raw } });
          failedReports.push(report);
          continue;
        }
        const advice = malformedTagAdvice(pairing, inScope, liveDocs(), tag.raw, recheckKept);
        const report: AgentCheckedCitation = {
          cite: clip(tag.raw, 120),
          check: "unknown",
          document: null,
          location: null,
          quote: null,
          changed: false,
          text: advice.text,
        };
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
      texts: rewriteInlineQuoteTags(texts, (tag) => byKey.get(inlineTagKey(tag)) ?? null),
      extraReports: failedReports,
      extraReportSources,
      read,
      disclosed,
    };
  };

  const passageSnapshot = (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    passageId: string,
    place?: PassagePlace,
  ) => {
    const byId = findPassageInScope(pairing, inScope, passageId);
    if (byId) return byId;
    if (!place || !inScope.has(place.documentId)) return null;
    return deps.passagesBetween(place.documentId, place.position, place.position)[0] ?? null;
  };

  /**
   * The Passage a handle's sentence is in now: its own; or, a Transcript stored again since, as one
   * being recorded is with each word said, the one at its place, while every word of the Transcript
   * up to that sentence still stands (#3970). Words alike are not enough: a short sentence such as
   * "Carried." repeats, and an edit above it moves another one into its place. "changed" when the
   * Document is reached and the sentence can't be found where it was.
   */
  const handledPassage = (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    looked: PassageCiteLookup,
  ): WindowedPassage | "changed" | null => {
    const own = findPassageInScope(pairing, inScope, looked.passageId);
    if (own) return own;
    const place = looked.place;
    if (!place || !inScope.has(place.documentId)) return null;
    const now = deps.passagesBetween(place.documentId, place.position, place.position)[0];
    if (!now || place.before === undefined) return "changed";
    const said = citeSpansOf(now.text);
    const stands =
      looked.leading.every((sentence, at) => said[at]?.text === sentence) &&
      textBefore(now.documentId, now.contentHash)?.[now.position] === place.before;
    return stands ? now : "changed";
  };

  /**
   * Resolves a pairing-scoped sentence handle (`handle.index`) against live reach and `citeQuote`,
   * shared by `propose_deck_changes`, `check_citations`, `show_citation`, `report_check`, and
   * conversation reply citations (#3753).
   */
  const resolveLiveSentenceHandle = (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    ref: SentenceRef,
    touch = true,
  ): {
    status: "found" | "cant-check" | "not-found" | "changed" | "unknown";
    passage: WindowedPassage | null;
    citation: Citation | null;
    changed: boolean;
    document: string | null;
    documentId: string | null;
  } => {
    const unknownResult = () => ({
      status: "unknown" as const,
      passage: null,
      citation: null,
      changed: false,
      document: null,
      documentId: null,
    });
    const looked = resolvePassageCite(pairing, inScope, ref, touch);
    if (looked.status === "unknown") return unknownResult();
    const changedResult = (passageId: string, place: PassagePlace | undefined) => {
      if (place && inScope.has(place.documentId) && !isNotCitedPlace(passageId, place)) {
        const document = deps.documentsNamed([place.documentId])[0]?.name ?? null;
        return {
          status: "changed" as const,
          passage: null,
          citation: null,
          changed: true,
          document,
          documentId: place.documentId,
        };
      }
      return unknownResult();
    };
    if (looked.status === "changed") return changedResult(looked.passageId, looked.place);
    const found = handledPassage(pairing, inScope, looked);
    if (found === "changed") return changedResult(looked.passageId, looked.place);
    if (!found || deps.notCited(found.passageId)) return unknownResult();
    const citation = deps.citing.citeQuote(found.passageId, looked.quote);
    if (!citation) return unknownResult();
    const status =
      citation.check === "found" || citation.check === "cant-check" ? citation.check : "not-found";
    return {
      status,
      passage: found,
      citation,
      changed: found.contentHash !== looked.contentHash,
      document: found.documentName,
      documentId: found.documentId,
    };
  };

  /** A new Note's name as `create_mind` takes it: text, short enough, none of the call's markup. */
  const draftTitle = (value: unknown): string => {
    const title = text(value, "title", MAX_TITLE_CHARS);
    refuseCallMarkup(title, "title", t);
    return title;
  };

  /** A draft as `create_mind` takes it: text, short enough, none of the call's markup. */
  const draftText = (value: unknown): string => {
    const draft = typeof value === "string" ? value : "";
    if (draft.length > MAX_DRAFT_CHARS + inlinePictureChars(draft)) {
      throw new AgentRefusedError("invalid", t("agents.create.tooLong", { max: MAX_DRAFT_CHARS }));
    }
    const written = text(value, "markdown", MAX_DRAFT_CHARS + inlinePictureChars(draft));
    refuseCallMarkup(written, "markdown", t);
    return written;
  };

  /** A draft's new Blocks: each token as `tokens` checked it, pictures and charts from `visuals`. */
  const draftBlocks = (
    written: string,
    tokens: ReturnType<typeof tokensIn>,
    visuals: NoteVisuals,
  ): ReturnType<typeof newBlocks> => {
    try {
      return newBlocks(written, t("agents.create.text"), {
        cited: (token) => tokens.get(token)?.cited ?? null,
        notFound: t("agents.answer.notFound"),
        visuals,
      });
    } catch (error) {
      if (!(error instanceof ChangeRefused)) throw error;
      throw new AgentRefusedError("invalid", t(error.key, { name: error.paragraph }));
    }
  };

  const wrote = (pairing: AdmittedPairing, mindId: string) => pairingWrote(deps, pairing, mindId);
  const reaches = (pairing: AdmittedPairing, mind: Mind, reached?: ReadonlySet<string>) =>
    pairingReaches(deps, pairing, mind, reached);

  /**
   * A Mind in the pairing's Folders, or in no Folder when the pairing wrote it and reads the
   * Documents there (#3364); otherwise a refusal that tells nothing of the others.
   */
  const mindInScope = (pairing: AdmittedPairing, mindId: string): Mind => {
    const mind = deps.minds().find((each) => each.id === mindId);
    if (!mind || !reaches(pairing, mind)) {
      throw new NotReachedError(t("agents.problem.not-found"));
    }
    return mind;
  };

  /**
   * The Check of a Note going now, started if none an agent started is: its sentences go to the
   * User's AI model, so a pairing starts `MAX_CHECKS_AN_HOUR` at most. Joining one is free, and so
   * is one that sent nothing: not allowed, held by the window's own Check, or with nothing new.
   */
  const checkOf = (pairing: AdmittedPairing, mindId: string): Promise<OutsideCheck> => {
    const { running, started } = deps.checkRuns;
    const going = running.get(mindId);
    if (going) return going;
    const now = deps.clock();
    const lately = (started.get(pairing.id) ?? []).filter((at) => at > now - HOUR_MS);
    if (lately.length >= MAX_CHECKS_AN_HOUR) {
      throw new AgentRefusedError(
        "too-many",
        t("agents.check.tooMany", { max: MAX_CHECKS_AN_HOUR }),
      );
    }
    started.set(pairing.id, [...lately, now]);
    const run = deps.checkNote(mindId, [...checkReach(pairing)], listsForCheck(pairing, mindId));
    run.then(
      (outcome) => {
        if (outcome.asked && outcome.usage && SENT.has(outcome.result.kind)) {
          deps.onOutsideMindCheck?.({
            pairingId: pairing.id,
            startedBy: grant?.kind === "conversation" ? "conversation" : "outside_agent",
            usage: outcome.usage,
          });
        }
        if (outcome.asked && SENT.has(outcome.result.kind)) return;
        const times = started.get(pairing.id) ?? [];
        const counted = times.indexOf(now);
        started.set(
          pairing.id,
          times.filter((_, index) => index !== counted),
        );
      },
      // A call that stopped waiting leaves it running: its failure is still said somewhere.
      (error: unknown) => {
        if (running.get(mindId) === run) running.delete(mindId);
        deps.reportError(error);
      },
    );
    running.set(mindId, run);
    return run;
  };

  /** Nothing to check a Note against: none in its Folder, or none at all for a Note in no Folder. */
  const noDocuments = (mind: Mind) =>
    new AgentRefusedError(
      "invalid",
      t(mind.folderId === null ? "agents.check.noDocuments.unfiled" : "agents.check.noDocuments"),
    );
  /** The Documents are there, only not read yet (#3906): the agent may try again in a while. */
  const stillReading = () => new AgentRefusedError("invalid", t("agents.check.reading"));

  /** Why a Check of `mind` sent nothing, in plain words. */
  const notAsked = (reason: NotAskedReason, mind: Mind): AgentRefusedError => {
    switch (reason) {
      case "local-mode":
        return new AgentRefusedError("local-mode", t("agents.problem.local-mode"));
      case "beyond-reach":
        return new AgentRefusedError("outside-scope", t("agents.check.beyondReach"));
      case "no-documents":
        return noDocuments(mind);
      case "consent-needed":
        return new AgentRefusedError("chat-not-ready", t("agents.check.consent"));
      case "not-ready":
        return new AgentRefusedError("chat-not-ready", t("agents.check.notReady"));
    }
  };

  /** A Note this agent wrote and may write to: the only kind it has checked. */
  const ownNote = (pairing: AdmittedPairing, mindId: unknown): Mind => {
    if (!pairing.propose) {
      throw new AgentRefusedError("read-only", t("agents.problem.read-only"));
    }
    const mind = checkTargetInScope(pairing, text(mindId, "mindId", 200));
    if (!wrote(pairing, mind.id)) {
      throw new AgentRefusedError("invalid", t("agents.check.notYours"));
    }
    return mind;
  };

  /**
   * The Note (or reply check target, #3889) a check by the agent's own model takes: one it wrote,
   * the Note its conversation is in (#3967), or one the User asked it to check.
   */
  const checkTargetInScope = (pairing: AdmittedPairing, mindId: string): Mind => {
    const file = deps.fileCheckTarget?.(mindId);
    if (!file) return mindInScope(pairing, mindId);
    if (!reaches(pairing, file)) throw new NotReachedError(t("agents.problem.not-found"));
    return file;
  };
  const noteToCheck = (pairing: AdmittedPairing, mindId: unknown): Mind => {
    if (grant?.kind === "check") {
      if (mindId !== grant.mindId) {
        throw new AgentRefusedError("invalid", t("agents.problem.checkRun"));
      }
      if (grant.reply) {
        const scopeMind = mindInScope(pairing, grant.reply.scopeMindId);
        return { ...scopeMind, id: grant.mindId };
      }
      return checkTargetInScope(pairing, grant.mindId);
    }
    if (grant?.kind === "conversation" && mindId === grant.front.mindId) {
      return mindInScope(pairing, grant.front.mindId);
    }
    return typeof mindId === "string" && deps.askedChecks.holds(pairing.id, mindId)
      ? checkTargetInScope(pairing, text(mindId, "mindId", 200))
      : ownNote(pairing, mindId);
  };

  const notJudged = (reason: NotJudgedReason, mind: Mind): AgentRefusedError => {
    switch (reason) {
      case "beyond-reach":
        return new AgentRefusedError("outside-scope", t("agents.check.beyondReach"));
      case "no-documents":
        return noDocuments(mind);
      case "reading":
        return stillReading();
      case "changed":
        return new AgentRefusedError("changed", t("agents.check.taskChanged"));
      case "unknown-task":
        return new AgentRefusedError("changed", t("agents.check.taskUnknown"));
    }
  };

  const checkRunIds = new Map<string, string>();
  const checkRunIdFor = (targetId: string): string => {
    const existing = checkRunIds.get(targetId);
    if (existing) return existing;
    const created = deps.newId();
    if (checkRunIds.size >= 200) {
      const oldest = checkRunIds.keys().next().value;
      if (oldest !== undefined) checkRunIds.delete(oldest);
    }
    checkRunIds.set(targetId, created);
    return created;
  };
  const rotateCheckRunId = (targetId: string): void => {
    checkRunIds.delete(targetId);
    checkRunIdFor(targetId);
  };
  const reportRunScopeFor = (pairingId: string, targetId: string): string => {
    const runId = checkRunIdFor(targetId);
    if (grant?.kind === "check") return `${grant.runPrefix ?? ""}${runId}`;
    if (grant?.kind === "conversation" && grant.checkRunPrefix) {
      return `${grant.checkRunPrefix}${runId}`;
    }
    return `${deps.askedChecks.runId?.(pairingId, targetId) ?? "own"}:${runId}`;
  };
  /**
   * By Note, this connection's check run that hasn't ended, by its scope, and whether its last
   * report left it going.
   */
  const checkRuns = new Map<string, { scope: string; going: boolean }>();
  /**
   * The run a `check_mind_yourself` call hands its part out in (#3961). A check the User asked for
   * is one run for as long as the ask holds; a check nobody asked for goes on in its run after a
   * report that didn't end it. Any other call begins a new run, in which refusals and kept-evidence
   * failures of an earlier one never count.
   */
  const checkRunOf = (pairingId: string, targetId: string): string => {
    const scope = reportRunScopeFor(pairingId, targetId);
    const run = checkRuns.get(targetId);
    if (run?.scope === scope && (run.going || deps.askedChecks.holds(pairingId, targetId))) {
      return scope;
    }
    for (const earlier of new Set([scope, ...(run ? [run.scope] : [])])) {
      deps.clearOutsideRun?.(earlier);
      deps.askedChecks.clearReportRefusals(pairingId, targetId, earlier);
    }
    rotateCheckRunId(targetId);
    const started = reportRunScopeFor(pairingId, targetId);
    checkRuns.set(targetId, { scope: started, going: false });
    return started;
  };

  /**
   * Stops a whole-call `report_check` loop once the same refusal repeats twice back-to-back within
   * one check run (#3961). "Still being read" never counts; a different reason, different sentences,
   * or success resets it.
   */
  const withReportRefusal =
    <T>(
      targetId: string,
      taskInput: unknown,
      resultsInput: unknown,
      run: (
        pairing: AdmittedPairing,
        hears: CallHears | null,
        runScope: string,
      ) => Promise<Done<T>> | Done<T>,
    ) =>
    async (pairing: AdmittedPairing, hears: CallHears | null): Promise<Done<T>> => {
      const runScope = reportRunScopeFor(pairing.id, targetId);
      try {
        return await run(pairing, hears, runScope);
      } catch (error) {
        if (error instanceof StoppedCall) throw error;
        const refused = error instanceof AgentRefusedError;
        if (!refused) deps.reportError(error);
        const problem = refused ? error.problem : "failed";
        // "Still being read" never counts toward a repeated refusal (#3961).
        if (refused && error.message === t("agents.check.reading")) throw error;
        const message = refused ? error.message : t("agents.problem.failed");
        const taskKey = typeof taskInput === "string" ? taskInput.trim() : "";
        const numericSentenceNumbers = Array.isArray(resultsInput)
          ? [
              ...new Set(
                resultsInput
                  .filter(
                    (each): each is { n: number } =>
                      isRecord(each) && typeof each.n === "number" && Number.isInteger(each.n),
                  )
                  .map((each) => each.n),
              ),
            ].sort((a, b) => a - b)
          : [];
        const sentenceNumbers = numericSentenceNumbers.join(",");
        const reasonKey =
          problem === "changed"
            ? `${problem}\0${taskKey}\0${sentenceNumbers}\0${message}`
            : `${problem}\0${sentenceNumbers}\0${message}`;
        if (targetId !== "") {
          const count = deps.askedChecks.recordReportRefusal(
            pairing.id,
            targetId,
            reasonKey,
            runScope,
          );
          if (count >= 2) {
            const cause: CheckRefusalCause =
              problem === "changed"
                ? "changed"
                : problem === "outside-scope"
                  ? "beyond-reach"
                  : "failed";
            const unkept = deps.finalizeUnkept?.(targetId, undefined, runScope) ?? 0;
            checkRuns.delete(targetId);
            deps.askedChecks.end(pairing.id, targetId, {
              reason: "refused",
              cause,
              ...(unkept > 0 && { unkept }),
            });
            if (grant?.kind === "check") {
              grant.onRepeated?.({
                cause,
                tasks: [...tasksGiven],
                numbers: numericSentenceNumbers,
              });
            } else if (grant?.kind === "conversation") {
              hears?.onCheckRepeated?.(targetId, {
                cause,
                tasks: taskKey !== "" && tasksGiven.includes(taskKey) ? [taskKey] : [...tasksGiven],
                numbers: numericSentenceNumbers,
              });
            }
            throw new AgentRefusedError("repeated", `${message} ${t("agents.problem.repeated")}`);
          }
        }
        if (refused) throw error;
        throw new AgentRefusedError("failed", message);
      }
    };

  /**
   * Where a new Note goes: the Folder named, of those the pairing reaches, the Folders inside its
   * own included (#3394), or the one it was granted; else no Folder, named or not, when the
   * pairing reads the Documents there (#3364).
   */
  const placeToWriteIn = (
    pairing: AdmittedPairing,
    folderId: unknown,
  ): { id: string | null; name: string } => {
    const granted = deps.foldersInScope(pairing.folderIds);
    const reached = reachedFolders(deps, pairing);
    const folders = deps.folders().filter((folder) => reached.has(folder.id));
    const unfiled = reached.has(NOT_IN_A_FOLDER_ID);
    const none = { id: null, name: "" };
    if (folders.length === 0 && !unfiled) {
      throw new AgentRefusedError("no-folders", t("agents.problem.no-folders"));
    }
    if (folderId === undefined) {
      // Given all, a Note goes where a Note the User makes goes, until the agent names a Folder.
      if (sharesAll(pairing)) return none;
      const [only, ...others] = folders.filter((folder) => granted.includes(folder.id));
      if (only && others.length === 0) return only;
      if (!only) return none;
      throw new AgentRefusedError("invalid", t("agents.create.folder"));
    }
    if (folderId === NOT_IN_A_FOLDER_ID && unfiled) return none;
    const folder = folders.find((each) => each.id === folderId);
    if (!folder) throw new AgentRefusedError("outside-scope", t("agents.problem.outside-scope"));
    return folder;
  };

  const PIPE_TABLE_SEP = /^\|(?:\s*:?-{3,}:?\s*\|)+\s*$/;
  // A table's own name, and its status, on the line before its rows (#3958).
  const TABLE_NAME_LINE = /^¶\d+[✓✗]?(?: .*)?$/;

  const pipeTableAt = (
    markdown: string,
    pos: number,
  ): { start: number; end: number; headerEnd: number; header: string; name: string } | null => {
    const prevGap = markdown.lastIndexOf("\n\n", Math.max(0, pos - 1));
    const start = prevGap === -1 ? 0 : prevGap + 2;
    const nextGap = markdown.indexOf("\n\n", start);
    const end = nextGap === -1 ? markdown.length : nextGap;
    if (pos < start || pos > end) return null;
    const nameEnd = markdown.indexOf("\n", start);
    const named =
      nameEnd !== -1 && nameEnd < end && TABLE_NAME_LINE.test(markdown.slice(start, nameEnd));
    const rowsStart = named ? nameEnd + 1 : start;
    const firstNl = markdown.indexOf("\n", rowsStart);
    if (firstNl === -1 || firstNl >= end) return null;
    const secondNl = markdown.indexOf("\n", firstNl + 1);
    const headerEnd = secondNl === -1 || secondNl > end ? end : secondNl;
    const firstLine = markdown.slice(rowsStart, firstNl);
    const secondLine = markdown.slice(firstNl + 1, headerEnd);
    if (!firstLine.startsWith("|") || !PIPE_TABLE_SEP.test(secondLine)) return null;
    return {
      start,
      end,
      headerEnd,
      header: markdown.slice(start, headerEnd),
      name: named ? markdown.slice(start, nameEnd) : "",
    };
  };

  /**
   * One page of a Mind's text from `offset`, ending at a paragraph or complete table row, never
   * splitting a `¶N` paragraph name, and repeating a pipe table's header on continuation pages (#3918).
   */
  const page = (
    mind: Mind,
    markdown: string,
    offset: number,
    pageChars = MIND_PAGE_CHARS,
    repeatHeader = true,
  ): AgentMindText => {
    const startTable = offset > 0 ? pipeTableAt(markdown, offset) : null;
    const inTable =
      startTable !== null && (markdown[offset] === "\n" ? offset + 1 : offset) < startTable.end;
    const continuesTable = inTable && offset > startTable.headerEnd;
    // A page that starts past a table's name, even inside a header too long to repeat, still
    // says which table its rows are (#3958).
    const pastName =
      inTable && startTable.name !== "" && offset >= startTable.start + startTable.name.length;
    const bodyStart =
      (continuesTable || pastName) && markdown[offset] === "\n" ? offset + 1 : offset;
    const repeated = !inTable
      ? ""
      : continuesTable && repeatHeader
        ? startTable.header
        : pastName
          ? startTable.name
          : "";
    const prefix = repeated ? `${repeated}\n` : "";
    const budget = Math.max(0, pageChars);
    let end = Math.min(markdown.length, bodyStart + budget);
    if (budget > 0 && end < markdown.length) {
      const contentStart = markdown.startsWith("\n\n", bodyStart) ? bodyStart + 2 : bodyStart;
      const endTable = pipeTableAt(markdown, end);
      if (endTable !== null && end > endTable.start && end < endTable.end) {
        const rowEnd = markdown.lastIndexOf("\n", end);
        if (rowEnd <= endTable.headerEnd) {
          const beforeTable =
            endTable.start >= 2 && markdown.slice(endTable.start - 2, endTable.start) === "\n\n"
              ? endTable.start - 2
              : endTable.start;
          if (beforeTable > contentStart) {
            end = beforeTable;
          } else {
            const firstRowEnd = markdown.indexOf("\n", endTable.headerEnd + 1);
            const candidate = firstRowEnd === -1 ? markdown.length : firstRowEnd;
            if (candidate - bodyStart <= budget) end = candidate;
          }
        } else if (rowEnd > contentStart) {
          end = rowEnd;
        } else {
          const nextRowEnd = markdown.indexOf("\n", bodyStart);
          const candidate = nextRowEnd === -1 ? markdown.length : nextRowEnd;
          if (candidate - bodyStart <= budget) end = candidate;
        }
      } else {
        const paragraph = markdown.lastIndexOf("\n\n", end);
        if (paragraph > contentStart) {
          end = paragraph;
        } else {
          const lineEnd = markdown.lastIndexOf("\n", end);
          if (lineEnd > contentStart) {
            end = lineEnd;
          } else {
            end = safeInlineBreak(markdown, contentStart, end);
          }
        }
      }
      if (end < markdown.length && end > bodyStart) {
        end = safeInlineBreak(markdown, bodyStart, end, false);
      }
    }
    const folder = deps.folders().find((each) => each.id === mind.folderId);
    return {
      mindId: mind.id,
      title: clipLabel(mind.title || mind.autoTitle || t("mind.untitled")),
      folder: clipLabel(folder?.name ?? ""),
      markdown: `${prefix}${markdown.slice(bodyStart, end)}`,
      offset,
      nextOffset: end < markdown.length ? end : null,
      ...(end < markdown.length && {
        left: t("agents.mind.left", {
          count: markdown.length - end,
          total: markdown.length,
          offset: end,
        }),
      }),
    };
  };

  /**
   * The longest page of a Note from `offset` whose result, as `wrap` makes it, fits the bound:
   * a Chinese page holds fewer characters than an English one (#3941).
   */
  const fittedPage = <R extends object>(
    mind: Mind,
    markdown: string,
    offset: number,
    wrap: (part: AgentMindText) => R,
  ): R => {
    const withHeader = fitWhile(MIND_PAGE_CHARS, (chars) =>
      wrap(page(mind, markdown, offset, chars, true)),
    );
    if (withHeader.count > 0 && resultFits(withHeader.result)) return withHeader.result;
    // Omit an oversized repeated pipe-table header when it leaves no room for body text so
    // `nextOffset` never advances past Note text the agent didn't receive (#3941).
    const plain = fitWhile(MIND_PAGE_CHARS, (chars) =>
      wrap(page(mind, markdown, offset, chars, false)),
    );
    return plain.result;
  };

  const namedPagingHost = {
    pageChars: MIND_PAGE_CHARS,
    pipeTableAt,
    fitWhile,
    resultFits,
    t,
  };

  /**
   * How a Note is named for an agent: its title as ¶0, and in a Note the agent wrote, what the
   * User wrote there marked as theirs (#3371).
   */
  const namingOf = (own: boolean): NamedOptions => ({
    title: true,
    ownPending,
    ...(own && {
      users: { wrote: t("agents.mind.usersWrote"), changed: t("agents.mind.usersChanged") },
    }),
  });

  const versionKey = (pairing: AdmittedPairing, mindId: string) => `${pairing.id}\u0000${mindId}`;

  const reportHookError = (
    hook: string,
    mindId: string,
    pairing: AdmittedPairing,
    error: unknown,
  ) => {
    deps.reportError(
      new Error(`Post-commit hook ${hook} failed for Mind ${mindId} (pairing ${pairing.id})`, {
        cause: error,
      }),
    );
  };

  /** Keeps the version a pairing is told of a Note, the Blocks it names and its settled version. */
  const told = (
    key: string,
    note: NamedNote,
    settled: Settled,
    update:
      | { act: "read"; readNumbers: readonly number[] | null }
      | {
          act: "applied";
          endedAt: string | null;
          known: ReadonlySet<number>;
          movedFrom: number | null;
          rawVersion: string;
          neutralSettled: string;
        }
      | {
          act: "waiting";
          waitingRequest: string;
          waitingEnd: ChangeEnd | null;
          known: ReadonlySet<number>;
          movedFrom: number | null;
          rawVersion: string;
          neutralSettled: string;
        },
  ) => {
    const live = new Set(deps.minds().map((mind) => mind.id));
    forgetTold(deps.versions, (_, mindId) => !live.has(mindId));
    const kept = deps.versions.get(key);
    const blocks = new Map(
      note.paragraphs.map((paragraph) => [Number(paragraph.name.slice(1)), paragraph.blockId]),
    );
    const knownInfo =
      update.act === "read"
        ? mergeReadKnown({
            existing: kept,
            version: note.version,
            settled: settled.version,
            blocks,
            readNumbers: update.readNumbers,
          })
        : { known: update.known, movedFrom: update.movedFrom };
    deps.versions.set(key, {
      wrote: update.act === "read" ? (kept?.wrote ?? null) : settled.version,
      wroteRaw: update.act === "read" ? (kept?.wroteRaw ?? null) : update.rawVersion,
      wroteNeutral: update.act === "read" ? (kept?.wroteNeutral ?? null) : update.neutralSettled,
      wroteSeq: update.act === "read" ? (kept?.wroteSeq ?? 0) : nextWriteSeq(deps.versions, key),
      told: [
        ...(kept?.told ?? []).filter((each) => each.version !== note.version),
        {
          version: note.version,
          settled: settled.version,
          kept: settled.kept,
          blocks,
          act: update.act,
          ...(update.act === "applied" && update.endedAt !== null && { endedAt: update.endedAt }),
          ...(update.act === "waiting" && {
            waitingRequest: update.waitingRequest,
            ...(update.waitingEnd !== null && { waitingEnd: update.waitingEnd }),
          }),
          known: knownInfo.known,
          movedFrom: knownInfo.movedFrom,
        },
      ].slice(-MAX_TOLD),
    });
  };

  /** Whether the pairing reaches a Citation's Document, as `namedWords` reads it. */
  const reachesIn =
    (inScope: ReadonlySet<string>, live: readonly LiveDocument[]) =>
    (attributes: Record<string, unknown>) => {
      const kept = citationOf(attributes);
      return inScope.has(liveDocumentOf(kept, live)?.id ?? kept.documentId);
    };

  /**
   * How an agent reads a Note by name: each Citation of its Folders that was found as its
   * token, to keep or cite again, and the others as handles that only keep them. `cited`
   * hears the Documents.
   */
  const namedWords = (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    cited: string[],
    live: readonly LiveDocument[] = deps.liveDocuments(),
  ) => ({
    citation: (attributes: Record<string, unknown>) => {
      const kept = citationOf(attributes);
      // A Document deleted and added again is its Citations' source, as read_mind names it: the
      // token is of its Passage that holds the quote.
      const documentId = liveDocumentOf(kept, live)?.id ?? kept.documentId;
      if (!inScope.has(documentId) || kept.check !== "found" || kept.passageId === "") return null;
      const replacement =
        documentId === kept.documentId
          ? null
          : deps
              .passagesBetween(documentId, 0, Number.MAX_SAFE_INTEGER)
              .find((passage) => kept.quote !== "" && passage.text.includes(kept.quote));
      if (replacement === undefined) return null;
      const citation = replacement
        ? {
            ...kept,
            documentId,
            passageId: replacement.passageId,
            documentName: replacement.documentName,
            contentHash: replacement.contentHash,
          }
        : kept;
      cited.push(documentId);
      return citeTag(mint(pairing, citation).token);
    },
    waiting: t("agents.mind.waiting"),
    busy: t("agents.mind.busy"),
    yours: t("agents.mind.yours"),
    yoursRemoved: t("agents.mind.yoursRemoved"),
    table: (rows: number) => t("agents.mind.table", { rows: rowsSaid(rows, t) }),
    untitledTab: (number: number) => t("noteTabs.defaultTitle", { n: number }),
  });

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
    newId: deps.newId,
    now: deps.now,
  });

  /** Everything the pairing may read now: its Documents, its Folders and the Notes there it reaches. */
  const reachOf = (pairing: AdmittedPairing) => {
    let minds: Set<string> | null = null;
    const reached = reachedFolders(deps, pairing);
    return {
      documentIds: new Set(scopeOf(pairing, undefined)),
      folderIds: new Set([...reached].filter((id) => id !== NOT_IN_A_FOLDER_ID)),
      unfiled: reached.has(NOT_IN_A_FOLDER_ID),
      get mindIds(): Set<string> {
        minds ??= new Set(
          deps
            .minds()
            .filter((mind) => reaches(pairing, mind, reached))
            .map((mind) => mind.id),
        );
        return minds;
      },
    };
  };

  /**
   * What a figure is worked out over for the pairing: its Documents, and the Library's lists of
   * those, its Folders and the other Notes it reaches, named as its Folders are (#3363).
   */
  const workFor = (pairing: AdmittedPairing): WorkFor => {
    const reach = reachOf(pairing);
    return {
      pairingId: pairing.id,
      documentIds: reach.documentIds,
      lists(checking) {
        const read: AgentReach = {
          documentIds: [...reach.documentIds],
          folderIds: [...reach.folderIds],
          mindIds: [...reach.mindIds].filter((id) => id !== checking),
        };
        // Named as the User granted them: a Folder inside one is part of it.
        const granted = grantedFolders(deps, pairing);
        const names = [
          ...deps
            .folders()
            .filter((folder) => granted.includes(folder.id))
            .map((folder) => folder.name),
          ...(reach.unfiled ? [t("library.unsorted")] : []),
        ];
        const source: LibrarySource = {
          kind: "scope",
          name: names[0] ?? "",
          more: Math.max(0, names.length - 1),
        };
        return {
          lists: deps.libraryLists({ ...read, source }),
          read,
          version: checking === null ? null : deps.libraryVersion(checking),
        };
      },
    };
  };

  /**
   * The Library's lists this pairing's grant covers for a Check of `mindId` (#2525); undefined
   * when the pairing currently reaches no Folder or unfiled scope.
   */
  const listsForCheck = (pairing: AdmittedPairing, mindId: string): LibraryLists | undefined =>
    reachedFolders(deps, pairing).size > 0 ? workFor(pairing).lists(mindId).lists : undefined;

  const libraryVersionOf = (pairing: AdmittedPairing, mindId: string): string | null => {
    const lists = listsForCheck(pairing, mindId);
    return lists ? libraryVersion(lists) : null;
  };

  const handedFileTool = createHandedFileTool({
    bound,
    deps,
    t,
    call,
    notStopped,
    reached: (pairing) => reachedFolders(deps, pairing),
    again: () => deps.admit(pairingId),
    documentsIn: (pairing) => new Set(scopeOf(pairing, undefined)),
    noteReached: (pairing, mindId) => {
      const mind =
        deps.minds().find((each) => each.id === mindId) ?? deps.fileCheckTarget?.(mindId);
      return mind !== undefined && reaches(pairing, mind);
    },
    placeToWriteIn,
    waitMs: deps.checkWaitMs ?? CHECK_WAIT_MS,
    within: grant?.kind === "conversation" ? (grant.front.folder ?? "") : null,
    onHandedFile: (kind) =>
      deps.onHandedFile?.(
        kind,
        grant?.kind === "conversation" ? "note_conversation" : "outside_agent",
      ),
    onHandedFix: (fileId, mindId, versionKey) => {
      const askedMindId =
        grant?.kind === "conversation"
          ? grant.front.fixAsk === true
            ? grant.front.mindId
            : null
          : (deps.fixAskMindOf?.(pairingId) ?? null);
      const fromFixAsk =
        askedMindId !== null &&
        ((mindId !== null && askedMindId === mindId) ||
          deps.handedFileOfMind?.(askedMindId) === fileId);
      if (fromFixAsk) deps.onFixAskLanded?.(`handed:${versionKey}`);
    },
  });

  const wordFileTool = createWordFileTool({
    t,
    handOver: handedFileTool.handOver,
    noteName: (mindId) => {
      const known = deps.minds().find((mind) => mind.id === mindId);
      return known ? mindName(known) : "";
    },
    noteInScope: mindInScope,
    placeToWriteIn,
    // Not `checkReach`: a file another agent cited by its path is one read_mind hides from this one.
    reaches: (pairing) => {
      const own = deps.citations.documentsOf(pairing.id);
      const reach = new Set([
        ...scopeOf(pairing, undefined),
        ...deps.citedFiles().filter((documentId) => own.has(documentId)),
      ]);
      return (documentId) => reach.has(documentId);
    },
    draftTitle,
    draftText,
    draftBlocks: async (title, written) => {
      const visuals = await visualsFor([written]);
      const inlineFiles = await resolveInlineFileCitations([written]);
      // What the User grants may have changed while the pictures and cited files were read.
      const pairing =
        inlineFiles.read.length > 0
          ? stillReaching(inlineFiles.read.filter((documentId) => !deps.citedOutside(documentId)))
          : deps.admit(pairingId);
      const inScope = new Set(scopeOf(pairing, undefined));
      const inline = resolveInlineCitations(pairing, inScope, [written], inlineFiles, true);
      const resolved = inline.texts[0] ?? "";
      const tokens = tokensIn(pairing, inScope, [resolved], true);
      const made = draftBlocks(resolved, tokens, visuals);
      const cited = [...tokens.values()];
      return {
        nodes: underItsTitle(title, made.nodes).nodes,
        finalizeCitations: () => {
          let livePairing: AdmittedPairing | null = null;
          try {
            livePairing = deps.admit(pairingId);
          } catch {
            livePairing = null;
          }
          const liveScope = livePairing
            ? new Set(scopeOf(livePairing, undefined))
            : new Set<string>();
          const liveDocs = livePairing ? deps.liveDocuments() : [];
          const liveOwnFiles = livePairing
            ? new Set(
                deps
                  .citedFiles()
                  .filter((id) => deps.citations.documentsOf(livePairing.id).has(id)),
              )
            : new Set<string>();
          const disclosedDocumentIds: string[] = [];
          const resolvePending = (
            report: AgentCheckedCitation,
            pending: PendingAdvice,
          ): AgentCheckedCitation => {
            if (!livePairing) return report;
            let advice: CitationAdvice;
            if (pending.kind === "token") {
              const keptNow = deps.citations.find(livePairing.id, pending.token);
              advice =
                pending.existed || keptNow !== null
                  ? { text: t("agents.propose.citationUnknownToken") }
                  : unknownTokenAdvice(
                      livePairing,
                      liveScope,
                      liveDocs,
                      pending.token,
                      recheckKept,
                    );
            } else if (pending.kind === "handle") {
              advice = unknownHandleAdvice(
                livePairing,
                liveScope,
                liveDocs,
                pending.ref,
                recheckKept,
              );
            } else {
              advice = malformedTagAdvice(
                livePairing,
                liveScope,
                liveDocs,
                pending.raw,
                recheckKept,
              );
            }
            if (advice.documentId !== undefined) disclosedDocumentIds.push(advice.documentId);
            return { ...report, text: advice.text };
          };
          const redactIfRevoked = (
            report: AgentCheckedCitation,
            documentId: string | undefined,
          ): AgentCheckedCitation => {
            if (documentId === undefined) return report;
            const allowed =
              report.check === "found"
                ? liveScope.has(documentId) || liveOwnFiles.has(documentId)
                : liveScope.has(documentId);
            if (allowed) return report;
            return {
              cite: report.cite,
              check: report.check,
              document: null,
              location: null,
              quote: null,
              changed: false,
            };
          };
          const citations = [
            ...cited.map((each) =>
              each.pendingAdvice
                ? resolvePending(each.report, each.pendingAdvice)
                : redactIfRevoked(each.report, each.cited?.minted.documentId),
            ),
            ...inline.extraReports.map((report) => {
              const source = inline.extraReportSources.get(report);
              if (source?.pendingAdvice) return resolvePending(report, source.pendingAdvice);
              return redactIfRevoked(report, source?.documentId);
            }),
          ];
          return { citations, disclosedDocumentIds };
        },
        refused: leftOut(made.refused),
        documentIds: [
          ...cited.flatMap((each) => (each.cited ? [each.cited.minted.documentId] : [])),
          ...inline.read,
        ],
      };
    },
    wordFile: (source, at, reaches) => deps.wordFile(source, at, reaches),
    // A Note's own conversation runs with the User at its window, who can answer where a file goes.
    saveWordFile: (source, fileName, data) =>
      deps.saveWordFile(source, fileName, data, grant?.kind === "conversation"),
  });

  const deckEditTools = createDeckEditTools({
    bound,
    t,
    call,
    recheck: (id, needsWrite) => {
      const admitted = deps.admit(id);
      if (needsWrite && !admitted.propose) {
        throw new AgentRefusedError("read-only", t("agents.problem.read-only"));
      }
      return admitted;
    },
    documentInScope: (pairing, documentId) => {
      if (pairing.folderIds.length === 0) {
        throw new AgentRefusedError("no-folders", t("agents.problem.no-folders"));
      }
      const doc = deckReachedByPairing(deps, pairing, documentId);
      if (!doc) throw new NotReachedError(t("agents.problem.not-found"));
      return doc;
    },
    readDeckBytes: (documentId) => {
      if (!deps.readDeckBytes) {
        throw new AgentRefusedError("invalid", t("agents.deck.notAvailable"));
      }
      return deps.readDeckBytes(documentId);
    },
    reachesDocument: (pairing, documentId) => {
      const inScope = new Set(scopeOf(pairing, undefined));
      return inScope.has(documentId);
    },
    lookupCitation: (documentId, passageId) => {
      if (passageId) {
        const passage = deps.passage(passageId);
        if (!passage || passage.documentId !== documentId) return null;
        return {
          document: passage.documentName,
          location: passage.pageFrom !== null ? `p. ${passage.pageFrom}` : null,
          quote: passage.text,
        };
      }
      const doc = deps.deckDocument?.(documentId) ?? null;
      return doc ? { document: doc.name, location: null, quote: "" } : null;
    },
    resolveCitation: (pairing, token) => {
      const inScope = new Set(scopeOf(pairing, undefined));
      const sentence = parseSentenceHandle(token);
      if (sentence) {
        const resolved = resolveLiveSentenceHandle(pairing, inScope, sentence);
        return resolved.status === "found" && resolved.citation
          ? mint(pairing, resolved.citation)
          : null;
      }
      const kept = deps.citations.find(pairing.id, token);
      if (!kept || !usable(inScope, kept.documentId)) return null;
      return kept;
    },
    propose: (input) => {
      if (!deps.proposeDeckChanges) {
        throw new AgentRefusedError("invalid", t("agents.deck.notAvailable"));
      }
      return deps.proposeDeckChanges(input);
    },
  });

  const canvasTools = createCanvasTools({
    bound,
    filesByPath: grant === undefined,
    deps: {
      ...deps,
      canvasChanged: (change) => {
        deps.canvasChanged(change);
        if (change.kind === "published") opened({ kind: "canvas", canvasId: change.canvasId });
      },
    },
    t,
    call,
    reached: (pairing) => reachedFolders(deps, pairing),
    placeToWriteIn,
    again: () => deps.admit(pairingId),
    cited: async (pairing, html) => {
      const { citedTokens } = await import("../canvases/markers");
      const inScope = new Set(scopeOf(pairing, undefined));
      return citedTokens(html).map((token) => {
        const kept = deps.citations.find(pairing.id, token);
        if (!kept || !usable(inScope, kept.documentId)) return { token, citation: null };
        const { pairingId: _, ...citation } = kept;
        return { token, citation };
      });
    },
  });

  /** What `show_citation` is asked to show again without a Citation (#3534), the first named. */
  const shownItem = (input: AgentShowInput | undefined) => {
    for (const kind of ["note", "file", "canvas"] as const)
      if (input?.[kind] !== undefined) return { kind, id: input[kind] };
    return null;
  };

  /**
   * Shows a Note, the check of a handed-over file's newest version, or a Canvas in front, as a
   * Citation is shown: it changes nothing, and an id the pairing doesn't reach is not found.
   */
  const showItem = ({ kind, id }: { kind: "note" | "file" | "canvas"; id: unknown }) =>
    call("show_citation", typeof id === "string" ? id : "", [READ_DOCUMENTS], (pairing) => {
      const given = text(id, kind, 200);
      if (kind === "canvas") {
        const canvas = canvasTools.reached(pairing, given);
        deps.opened({ item: { kind: "canvas", canvasId: canvas.id }, front: true });
        return {
          result: { shown: true as const, document: canvas.title, location: null },
          count: 1,
          documentIds: [],
        };
      }
      const mind =
        kind === "file"
          ? checkTargetInScope(pairing, deps.handedNote(given) ?? "")
          : mindInScope(pairing, given);
      deps.opened({ item: { kind: "mind", mindId: mind.id }, front: true });
      return {
        result: { shown: true as const, document: mindName(mind), location: null },
        count: 1,
        documentIds: [],
      };
    });

  /**
   * What a request named, as it is now: each Document and Folder that was deleted since is left
   * out, and one that exists but isn't this pairing's to read now refuses the request, as a Note
   * out of reach does, which then waits for the User to share it again.
   */
  const lookingNow = (pairing: AdmittedPairing, named: RequestNamed): Looking => {
    const reached = reachedFolders(deps, pairing);
    const readable = documentsReadBy(deps, pairing, reached);
    const folders = new Map(deps.folders().map((folder) => [folder.id, folder.name]));
    const documents = new Map(
      deps.documentsNamed([...named.open, ...named.documents]).map((each) => [each.id, each.name]),
    );
    const outOfReach = () =>
      new AgentRefusedError("outside-scope", t("agents.problem.requestOutOfReach"));
    const still = (
      ids: readonly string[],
      nameOf: (id: string) => string | undefined,
      reads: (id: string) => boolean,
    ) =>
      ids.flatMap((id) => {
        const name = nameOf(id);
        if (name === undefined) return [];
        if (!reads(id)) throw outOfReach();
        return [{ id, name }];
      });
    const document = (id: string) => documents.get(id);
    const canReadDoc = (id: string) =>
      readable.has(id) || deckReachedByPairing(deps, pairing, id, reached)?.kind === "pptx";
    return {
      open: still(named.open, document, canReadDoc),
      folders: still(
        named.folders,
        (id) => folders.get(id),
        (id) => reached.has(id),
      ),
      documents: still(named.documents, document, canReadDoc),
    };
  };

  function sortingRequest(
    pairing: AdmittedPairing,
    target: NonNullable<RequestNamed["organize"]>,
    looking: Looking,
  ) {
    let scope: string;
    let nextTarget: typeof requestedSorting = null;
    if (target === "selected") {
      const ids = looking.documents.map((doc) => doc.id);
      nextTarget = { kind: "selected", ids: new Set(ids) };
      scope = t("agents.ask.organize.selected", {
        ids: JSON.stringify(ids),
      });
    } else {
      const reached = reachedFolders(deps, pairing);
      if (target === "loose") {
        if (!reached.has(NOT_IN_A_FOLDER_ID))
          throw new AgentRefusedError("outside-scope", t("agents.problem.requestOutOfReach"));
        nextTarget = { kind: "loose" };
        scope = t("agents.ask.organize.loose");
      } else {
        const folder = looking.folders[0]?.id;
        if (!folder)
          throw new AgentRefusedError("not-found", t("agents.problem.requestNoteDeleted"));
        const children = deps
          .foldersInside(folder)
          .filter((id) => id !== folder && reached.has(id));
        nextTarget = { kind: "folder", folderIds: new Set([folder]) };
        scope = t("agents.ask.organize.folder", { folder, folders: JSON.stringify(children) });
      }
    }
    return { text: t("agents.ask.request.organize", { scope }), target: nextTarget };
  }

  /** A Note's check record as this agent reaches it, and what it reaches. */
  const reachedRecord = async (mindId: string) => {
    // What the agent reaches may have changed while a Check ran, and again while its record is
    // read: a result resting on a Document the agent doesn't reach doesn't stand for it, so the
    // record is read again with what it reaches once it is read, and nothing told goes beyond.
    let granted = deps.admit(pairingId);
    checkTargetInScope(granted, mindId);
    let inScope = checkReach(granted);
    let libVersion = libraryVersionOf(granted, mindId);
    let record = await deps.checkRecord(mindId, inScope, libVersion);
    for (let reads = 1; ; reads++) {
      granted = deps.admit(pairingId);
      checkTargetInScope(granted, mindId);
      const now = checkReach(granted);
      const nowLib = libraryVersionOf(granted, mindId);
      if (
        now.size === inScope.size &&
        [...now].every((id) => inScope.has(id)) &&
        nowLib === libVersion
      )
        break;
      if (reads >= MAX_RECORD_READS) {
        throw new AgentRefusedError("outside-scope", t("agents.problem.reachChanged"));
      }
      inScope = now;
      libVersion = nowLib;
      record = await deps.checkRecord(mindId, inScope, libVersion);
    }
    return { record, granted, inScope, libVersion };
  };

  /** The counts and the sentences that need a look, for the reply to the User when a check ends. */
  const checkEnd = (record: AgentCheckRecord): CheckEnd => {
    const look = record.sentences.flatMap((item, at) =>
      toldRow(item) === "look"
        ? [
            {
              n: at + 1,
              words: firstWords(item.text),
              result: item.verdictWord ?? CLAIM_RESULTS[item.result],
            },
          ]
        : [],
    );
    return {
      counts: countedNote(record),
      toLook: look.slice(0, LOOK_LISTED),
      ...(look.length > LOOK_LISTED && { toLookMore: look.length - LOOK_LISTED }),
    };
  };

  /** How many of a Note's sentences its page counts in each result, as this agent may be told. */
  const countedNote = (record: AgentCheckRecord): AgentCheckCounts => {
    const counted = (row: CheckRow) =>
      record.sentences.filter((item) => toldRow(item) === row).length;
    return {
      supported: counted("supported"),
      needLook: counted("look"),
      notChecked: counted("toCheck") + counted("cantCheck") + (record.notChecked ?? 0),
      canBeCited: counted("notYetCited"),
      ownViews: counted("ownViews"),
    };
  };

  /**
   * The results a Note holds, as its page counts them, and what a Document says of each sentence
   * that needs a look: what this agent reaches only. The Documents read are in `read`.
   */
  const checkedNote = async (
    mindId: string,
  ): Promise<{ note: AgentCheckedNote; listed: number; read: string[]; readsUnknown: boolean }> => {
    const { record, granted, inScope, libVersion } = await reachedRecord(mindId);
    const liveDocs = deps.liveDocuments();
    const read = new Set<string>();
    let readsUnknown = false;
    const noteReasonReads = (item: (typeof record.sentences)[number], showedSays: boolean) => {
      for (const docId of item.readDocumentIds ?? []) read.add(docId);
      if (showedSays && item.readSetUnknown) readsUnknown = true;
    };
    const listed = CLAIM_GROUPS.flatMap(([rows, group]) =>
      record.sentences
        .filter((item) => rows.some((row) => row === toldRow(item)))
        .map((item) => ({ ...item, group })),
    );
    const claims = listed.slice(0, MAX_CHECKED_CLAIMS).map((item): AgentCheckedClaim => {
      const unsaid = { says: null, document: null, location: null, quote: null, cite: null };
      const sentence = clip(item.text, READY_QUOTE_CHARS);
      const { group } = item;
      if (beyondReach(item)) {
        return {
          sentence,
          group,
          result: "not-checked",
          reason: "beyond-reach",
          ...unsaid,
          ...(item.walledReason && { says: item.says ?? t("agents.check.reasonKeptInside") }),
        };
      }
      // What the page calls Supported, not yet cited reads Supported here, not as the Not checked, found elsewhere it is stored as.
      const claim = {
        sentence,
        group,
        result:
          group === "canBeCited"
            ? ("supported" as const)
            : (item.verdictWord ?? CLAIM_RESULTS[item.result]),
        reason: group === "canBeCited" ? null : item.reason,
      };
      // A sentence whose check no longer stands (including after a grant or Library change) keeps no prior explanation or evidence.
      if (group === "notChecked") {
        if (item.walledReason) {
          return {
            ...claim,
            result: "not-checked",
            reason: "beyond-reach",
            ...unsaid,
            says: item.says ?? t("agents.check.reasonKeptInside"),
          };
        }
        return { ...claim, ...unsaid };
      }
      // A sentence judged in parts keeps nothing at the head and lists each part's word, reason and Document inside reach.
      if (group === "needLook" && item.parts && item.parts.length > 0) {
        const language = deps.language();
        const parts = item.parts.map((part): AgentCheckedClaimPart => {
          const partJudgedOn = part.judgedOn ? citationOf(part.judgedOn) : null;
          if (partJudgedOn?.documentId === LIBRARY_FACTS && part.evidence) {
            if (
              libVersion === null ||
              partJudgedOn.contentHash !== libVersion ||
              partJudgedOn.location?.kind !== "library" ||
              partJudgedOn.location.source.kind !== "scope"
            ) {
              return { word: part.word, says: null, document: null };
            }
            return {
              word: part.word,
              says:
                part.supported || part.says === null ? null : clip(part.says, EXPLANATION_CHARS),
              document: sourceWords(partJudgedOn.location.source, t, language),
            };
          }
          const resolvedPartDocId =
            (part.judgedOn ? liveDocumentOf(part.judgedOn, liveDocs)?.id : undefined) ??
            partJudgedOn?.documentId ??
            "";
          if (
            !partJudgedOn ||
            !part.evidence ||
            resolvedPartDocId === "" ||
            !inScope.has(resolvedPartDocId)
          ) {
            return { word: part.word, says: null, document: null };
          }
          read.add(resolvedPartDocId);
          return {
            word: part.word,
            says: part.supported || part.says === null ? null : clip(part.says, EXPLANATION_CHARS),
            document: part.evidence.name,
          };
        });
        const showedPartSays = parts.some((part) => part.says !== null);
        if (showedPartSays || parts.some((part) => part.document !== null)) {
          noteReasonReads(item, showedPartSays);
        }
        return { ...claim, ...unsaid, parts };
      }
      // A sentence that can be cited is given the Passage an Add would cite, not the one it rests on.
      const passage = group === "canBeCited" ? item.toCite : item;
      const judgedOn = passage?.judgedOn ? citationOf(passage.judgedOn) : null;
      if (passage && judgedOn?.documentId === LIBRARY_FACTS && passage.evidence) {
        if (
          libVersion === null ||
          judgedOn.contentHash !== libVersion ||
          judgedOn.location?.kind !== "library" ||
          judgedOn.location.source.kind !== "scope"
        ) {
          return { ...claim, ...unsaid };
        }
        const language = deps.language();
        const says = passage.says === null ? null : clip(passage.says, EXPLANATION_CHARS);
        noteReasonReads(item, says !== null);
        return {
          ...claim,
          says,
          document: sourceWords(judgedOn.location.source, t, language),
          location: clip(libraryRow(judgedOn.location, t, language), LOCATION_CHARS),
          quote: null,
          cite: null,
        };
      }
      // What a Document outside the pairing's Folders says stays there.
      const resolvedDocId =
        (passage?.judgedOn ? liveDocumentOf(passage.judgedOn, liveDocs)?.id : undefined) ??
        judgedOn?.documentId ??
        "";
      if (
        !passage ||
        !judgedOn ||
        !passage.evidence ||
        resolvedDocId === "" ||
        !inScope.has(resolvedDocId)
      ) {
        return { ...claim, ...unsaid };
      }
      read.add(resolvedDocId);
      const says = passage.says === null ? null : clip(passage.says, EXPLANATION_CHARS);
      noteReasonReads(item, says !== null);
      const resolvedJudgedOn =
        judgedOn.documentId === resolvedDocId
          ? judgedOn
          : { ...judgedOn, documentId: resolvedDocId };
      const { quote } = passage.evidence;
      const found =
        quote !== null &&
        resolvedJudgedOn.quote !== "" &&
        resolvedJudgedOn.passageId !== "" &&
        !deps.notCited(resolvedJudgedOn.passageId) &&
        deps.recheck(resolvedJudgedOn).check === "found";
      return {
        ...claim,
        says,
        document: passage.evidence.name,
        location:
          passage.evidence.location === null
            ? null
            : clip(passage.evidence.location, LOCATION_CHARS),
        quote: quote === null ? null : clip(quote, READY_QUOTE_CHARS),
        cite: found ? citeTag(mint(granted, { ...judgedOn, check: "found" }).token) : null,
      };
    });
    return {
      note: { models: record.models, ...countedNote(record), claims },
      listed: listed.length,
      read: [...read],
      readsUnknown,
    };
  };

  /** Fits a checked Note's `claims` inside the enclosing result `wrap` (#3941). */
  const fitChecked = <R extends object>(
    note: AgentCheckedNote,
    totalListed: number,
    wrap: (fitted: AgentCheckedNote) => R,
  ): R =>
    fitWhile(note.claims.length, (count) => {
      const omitted = totalListed - count;
      return wrap({
        ...note,
        claims: note.claims.slice(0, count),
        ...(count < note.claims.length && {
          left: t(omitted === 1 ? "agents.check.claimsLeft.one" : "agents.check.claimsLeft.other", {
            count: omitted,
            total: totalListed,
          }),
        }),
      });
    }).result;

  const formatReadPassage = (
    pairing: AdmittedPairing,
    each: WindowedPassage,
    cited: boolean,
  ): AgentReadResult["passages"][number] => {
    const reading = passageReading(each);
    let textShown = each.text;
    let timedShown = reading.timedText;
    if (cited && !deps.notCited(each.passageId)) {
      const indexed = passageCites.indexPassage(
        pairing.id,
        each.passageId,
        each.contentHash,
        each.text,
        placeOf(each),
      );
      textShown = formatCitedWindow(each.text, 0, each.text.length, indexed);
      if (timedShown !== undefined) {
        timedShown = formatCitedTimedText(timedShown, indexed);
      }
    }
    return {
      passageId: each.passageId,
      location: reading.location,
      ...(timedShown !== undefined && { timedText: timedShown }),
      text: textShown,
    };
  };

  const readSinglePassage = (
    pairing: AdmittedPairing,
    reach: ReadonlySet<string>,
    singlePassageId: unknown,
    inDocument: string | undefined,
    before: number,
    after: number,
    cited: boolean,
  ): Done<AgentReadResult> => {
    const passage = passageInScope(pairing, reach, singlePassageId, (id) =>
      inDocument !== undefined && reach.has(inDocument)
        ? t("agents.read.passageUnknown", { passageId: clip(id, 60) })
        : t("agents.problem.not-found"),
    );
    const documentId = passage.documentId;
    const from = Math.max(0, passage.position - before);
    const to = passage.position + after;
    const read = deps.passagesBetween(documentId, Math.max(0, from - 1), to + 1);
    const inRange = read.filter((each) => each.position >= from && each.position <= to);
    const first = inRange[0];
    if (!first) throw new NotReachedError(t("agents.problem.not-found"));
    const previous = read.find((each) => each.position === from - 1)?.passageId ?? null;
    const next = read.find((each) => each.position === to + 1)?.passageId ?? null;
    const notRead = partialFor([documentId])[0]?.notRead ?? null;
    const rest = next === null ? 0 : passagesFrom(documentId, to + 1);
    const state: DocumentState =
      next !== null
        ? { kind: "next", count: rest, total: to + 1 + rest }
        : previous === null
          ? { kind: "whole" }
          : { kind: "end" };
    const asked: AgentReadResult = {
      documentId,
      document: first.documentName,
      passages: inRange.map((each) => formatReadPassage(pairing, each, cited)),
      previous,
      next,
      state: stateSaid(state),
      ...(notRead !== null && { notRead }),
    };
    // Too long beside its neighbours: the Passage asked for, read on from it as a part is (#3941).
    const part = resultFits(asked) ? null : partOf(pairing, documentId, passage.position, cited);
    const result = part ? part.result : asked;
    const readRecord: RunCallRead = part
      ? part.read
      : {
          documentId,
          contentHash: first.contentHash,
          totalParts: next === null ? (inRange.at(-1)?.position ?? 0) + 1 : to + 1 + rest,
          ...(notRead !== null && { incomplete: true }),
          parts: inRange.map((each) => ({
            position: each.position,
            start: 0,
            end: each.text.length,
            requiredStart: 0,
            requiredEnd: each.text.length,
          })),
        };
    return {
      result,
      count: result.passages.length,
      documentIds: [documentId],
      summary: first.documentName.trim(),
      reads: [readRecord],
    };
  };

  const readPassagesSingle = (input: AgentReadInput): Promise<AgentReadResult> => {
    const limit = currentPartBound();
    let failedSummary = "";
    return call<AgentReadResult>(
      "read_passages",
      "",
      [READ_DOCUMENTS],
      async (pairing) => {
        if (input?.part !== undefined) {
          throw new AgentRefusedError(
            "invalid",
            t(
              input.passageId !== undefined ||
                input.passageIds !== undefined ||
                input.from !== undefined
                ? "agents.read.partsOrOne"
                : "agents.read.partOfWhat",
            ),
          );
        }
        if (input?.passageIds !== undefined || Array.isArray(input?.passageId)) {
          throw new AgentRefusedError("invalid", t("agents.read.passageIdOrList"));
        }
        const reach = new Set(scopeOf(pairing, undefined));
        const cited = input?.cited === true;
        const inDocument = typeof input?.documentId === "string" ? input.documentId : undefined;
        const around = (given: unknown, what: string) =>
          Math.min(MAX_AROUND, whole(given, what, 0, Number.MAX_SAFE_INTEGER, 0));

        if (input?.passageId === undefined) {
          if (input?.from === undefined && input?.documentId === undefined) {
            throw new AgentRefusedError("invalid", t("agents.read.missingTarget"));
          }
          try {
            const rawFrom = typeof input?.from === "number" ? String(input.from) : input?.from;
            const startAlias =
              inDocument !== undefined &&
              reach.has(inDocument) &&
              typeof rawFrom === "string" &&
              (rawFrom.trim() === "" || START_FROM_ALIASES.test(rawFrom.trim()));
            const { result, read } =
              input?.from !== undefined && !startAlias
                ? readOn(pairing, reach, rawFrom, cited, inDocument, limit)
                : await readStart(pairing, reach, input?.documentId, cited, limit);
            const restart =
              typeof rawFrom === "string" && rawFrom !== "" && !startAlias
                ? rawFrom
                : result.passages[0]?.passageId;
            const readCursor =
              result.next !== null || restart !== undefined
                ? {
                    ...(result.next !== null && { next: result.next }),
                    ...(restart !== undefined && { restart }),
                  }
                : undefined;
            // The Document it read, by its name: what the Note's line says it is reading (#3677).
            return {
              result,
              bound: limit,
              count: result.passages.length,
              documentIds: [result.documentId],
              summary: result.document.trim(),
              ...(readCursor && { readCursor }),
              reads: [read],
            };
          } catch (error) {
            if (typeof input?.documentId === "string" && reach.has(input.documentId)) {
              failedSummary = deps.documentsNamed([input.documentId])[0]?.name ?? "";
            }
            throw error;
          }
        }
        return readSinglePassage(
          pairing,
          reach,
          input.passageId,
          inDocument,
          around(input.before, "before"),
          around(input.after, "after"),
          cited,
        );
      },
      () => failedSummary,
      (pairing) => readStarting(pairing, input),
    );
  };

  const readPassagesMany = (
    input: AgentReadInput,
  ): Promise<AgentReadResult | AgentReadManyPassagesResult> =>
    call<AgentReadResult | AgentReadManyPassagesResult>(
      "read_passages",
      "",
      [READ_DOCUMENTS],
      async (pairing) => {
        const rawPassageList =
          input?.passageIds !== undefined
            ? input.passageIds
            : Array.isArray(input?.passageId)
              ? input.passageId
              : undefined;
        if (input?.part !== undefined) {
          throw new AgentRefusedError("invalid", t("agents.read.partsOrOne"));
        }
        if (
          input?.passageIds !== undefined &&
          input?.passageId !== undefined &&
          !Array.isArray(input.passageId)
        ) {
          throw new AgentRefusedError("invalid", t("agents.read.passageIdOrList"));
        }
        if (!Array.isArray(rawPassageList) || rawPassageList.length === 0) {
          throw new AgentRefusedError("invalid", t("agents.read.emptyPassageIds"));
        }
        const reach = new Set(scopeOf(pairing, undefined));
        const cited = input?.cited === true;
        const inDocument = typeof input?.documentId === "string" ? input.documentId : undefined;
        const around = (given: unknown, what: string) =>
          Math.min(MAX_AROUND, whole(given, what, 0, Number.MAX_SAFE_INTEGER, 0));
        const before = around(input?.before, "before");
        const after = around(input?.after, "after");
        const uniqueIds = [...new Set(rawPassageList.map((each) => text(each, "passageId", 200)))];
        if (uniqueIds.length === 1) {
          return readSinglePassage(pairing, reach, uniqueIds[0], inDocument, before, after, cited);
        }
        const byDocument = new Map<
          string,
          { document: string; passages: Map<number, WindowedPassage> }
        >();
        for (const id of uniqueIds) {
          const found = passageInScope(pairing, reach, id, (unknownId) =>
            inDocument !== undefined && reach.has(inDocument)
              ? t("agents.read.passageUnknown", { passageId: clip(unknownId, 60) })
              : t("agents.problem.not-found"),
          );
          let bucket = byDocument.get(found.documentId);
          if (!bucket) {
            bucket = { document: found.documentName, passages: new Map() };
            byDocument.set(found.documentId, bucket);
          }
          if (before === 0 && after === 0) {
            bucket.passages.set(found.position, found);
          } else {
            const fromPos = Math.max(0, found.position - before);
            const toPos = found.position + after;
            for (const each of deps.passagesBetween(found.documentId, fromPos, toPos)) {
              bucket.passages.set(each.position, each);
            }
          }
        }
        const grouped = [...byDocument.entries()].map(([docId, bucket]) => ({
          documentId: docId,
          document: bucket.document,
          passages: [...bucket.passages.values()].sort((a, b) => a.position - b.position),
        }));
        const orderedEntries = grouped.flatMap((group) =>
          group.passages.map((passage) => ({
            documentId: group.documentId,
            document: group.document,
            passage,
            formatted: formatReadPassage(pairing, passage, cited),
          })),
        );
        const allDocIds = grouped.map((group) => group.documentId);
        const notRead = notReadSummary(partialFor(allDocIds));
        const leftFor = (omitted: number) =>
          omitted > 0
            ? t(
                omitted === 1
                  ? "agents.read.passageIdsLeft.one"
                  : "agents.read.passageIdsLeft.other",
                { count: omitted },
              )
            : undefined;

        if (grouped.length === 1 && grouped[0]) {
          const only = grouped[0];
          const buildOne = (count: number): AgentReadResult => {
            const kept = orderedEntries.slice(0, count);
            const firstKept = kept[0]?.passage;
            const lastKept = kept.at(-1)?.passage;
            const previous =
              firstKept && firstKept.position > 0
                ? (deps.passagesBetween(
                    only.documentId,
                    firstKept.position - 1,
                    firstKept.position - 1,
                  )[0]?.passageId ?? null)
                : null;
            const next = lastKept
              ? (deps.passagesBetween(
                  only.documentId,
                  lastKept.position + 1,
                  lastKept.position + 1,
                )[0]?.passageId ?? null)
              : null;
            const leftLine = leftFor(orderedEntries.length - kept.length);
            return {
              documentId: only.documentId,
              document: only.document,
              passages: kept.map((each) => each.formatted),
              previous,
              next,
              state: t(
                kept.length === 1
                  ? "agents.read.selectedPassages.one"
                  : "agents.read.selectedPassages.other",
                { count: kept.length },
              ),
              ...(leftLine !== undefined && { left: leftLine }),
              ...(notRead !== null && { notRead }),
            };
          };
          const fitted = fitWhile(orderedEntries.length, buildOne);
          const overflowLeft = fitted.count === 0 ? leftFor(orderedEntries.length - 1) : undefined;
          const firstPosition = orderedEntries[0]?.passage.position ?? 0;
          const sliced =
            fitted.count > 0
              ? null
              : partOf(pairing, only.documentId, firstPosition, cited, 0, firstPosition);
          const result: AgentReadResult = sliced
            ? {
                ...sliced.result,
                ...(overflowLeft !== undefined && { left: overflowLeft }),
              }
            : fitted.result;
          return {
            result,
            count: result.passages.length,
            documentIds: [only.documentId],
            summary: only.document.trim(),
            ...(sliced && { reads: [sliced.read] }),
          };
        }

        const buildMany = (count: number): AgentReadManyPassagesResult => {
          const kept = orderedEntries.slice(0, count);
          const docs = new Map<
            string,
            {
              documentId: string;
              document: string;
              passages: AgentReadResult["passages"];
            }
          >();
          for (const item of kept) {
            let doc = docs.get(item.documentId);
            if (!doc) {
              doc = { documentId: item.documentId, document: item.document, passages: [] };
              docs.set(item.documentId, doc);
            }
            doc.passages.push(item.formatted);
          }
          const leftLine = leftFor(orderedEntries.length - kept.length);
          return {
            documents: [...docs.values()].map((doc) => ({
              ...doc,
              state: t(
                doc.passages.length === 1
                  ? "agents.read.selectedPassages.one"
                  : "agents.read.selectedPassages.other",
                { count: doc.passages.length },
              ),
            })),
            ...(leftLine !== undefined && { left: leftLine }),
            ...(notRead !== null && { notRead }),
          };
        };
        const fitted = fitWhile(orderedEntries.length, buildMany);
        if (fitted.count === 0 && orderedEntries[0]) {
          const first = orderedEntries[0];
          const sliced = partOf(
            pairing,
            first.documentId,
            first.passage.position,
            cited,
            0,
            first.passage.position,
          );
          const leftLine = leftFor(orderedEntries.length - 1);
          const result: AgentReadResult = {
            ...sliced.result,
            ...(leftLine !== undefined && { left: leftLine }),
          };
          return {
            result,
            count: result.passages.length,
            documentIds: [first.documentId],
            summary: first.document.trim(),
            reads: [sliced.read],
          };
        }
        const result = fitted.result;
        const shownDocIds = result.documents.map((doc) => doc.documentId);
        const summary = result.documents
          .slice(0, 2)
          .map((doc) => doc.document.trim())
          .join(" · ");
        return {
          result,
          count: result.documents.reduce((sum, doc) => sum + doc.passages.length, 0),
          documentIds: shownDocIds,
          summary,
        };
      },
      undefined,
      (pairing) => readStarting(pairing, input),
    );

  const resolveReplyCitations = (
    reply: string,
    persist: boolean,
    cache?: Map<string, Citation | null>,
    resolveMinted?: (tokens: readonly string[]) => Array<{ citation: Citation | null }>,
  ): PersistedReplyCitations => {
    const safe = trimIncompleteCitationTail(reply);
    if (!safe.includes("[cite:") && !safe.includes("[:")) {
      return { reply: safe, citations: [] };
    }
    const pairing = deps.reachOf(pairingId);
    const inScope = new Set(scopeOf(pairing, undefined));
    const citations: NoteCitation[] = [];
    const usedTokens = new Set<string>();
    const previewTokens = new Map<string, string>();
    let seq = 0;

    const syntheticToken = () => {
      for (;;) {
        const token = `r${randomCiteCode(9)}`;
        if (!usedTokens.has(token)) {
          usedTokens.add(token);
          return token;
        }
      }
    };

    const emitCitation = (cacheKey: string, citation: Citation, confirmed: boolean): string => {
      if (persist) {
        if (confirmed) return citeTag(mint(pairing, citation).token);
        const token = syntheticToken();
        citations.push({
          token,
          documentName: citation.documentName,
          quote: citation.quote,
          citation,
        });
        return citeTag(token);
      }
      const existing = previewTokens.get(cacheKey);
      if (existing) return citeTag(existing);
      const token = `s${++seq}`;
      previewTokens.set(cacheKey, token);
      citations.push({
        token,
        documentName: citation.documentName,
        quote: citation.quote,
        citation,
      });
      return citeTag(token);
    };

    const unverifiedCitation = (
      check: "not-found" | "cant-check",
      quote: string,
      documentId = "",
      documentName = "",
    ): Citation => ({
      passageId: "",
      documentId,
      documentName,
      contentHash: "",
      pageFrom: null,
      pageTo: null,
      location: null,
      quote,
      check,
      checkReason: null,
    });

    const resolveSentence = (ref: SentenceRef): string | null => {
      const key = `sent:${sentenceRefKey(ref)}`;
      let citation: Citation | null;
      if (!persist && cache?.has(key)) {
        citation = cache.get(key) ?? null;
      } else {
        const resolved = resolveLiveSentenceHandle(pairing, inScope, ref, persist);
        if (resolved.status === "found" && resolved.citation) {
          citation = resolved.citation;
        } else if (
          (resolved.status === "cant-check" || resolved.status === "not-found") &&
          resolved.citation
        ) {
          citation = resolved.citation;
        } else if (resolved.status === "changed") {
          citation = unverifiedCitation(
            "not-found",
            "",
            resolved.documentId ?? "",
            resolved.document ?? "",
          );
        } else {
          // Short handles carry a check bigram; a wrong-check or unresolved short handle is stripped
          // with nothing stored rather than keeping a synthetic empty not-found Citation (#4065).
          citation = ref.passageNumber !== undefined ? null : unverifiedCitation("not-found", "");
        }
        if (!persist) cache?.set(key, citation);
      }
      return citation ? emitCitation(key, citation, citation.check === "found") : null;
    };

    const resolvePassage = (ref: string, quote: string): string => {
      const key = `passage:${ref}\u0000${quote}`;
      let citation: Citation;
      if (!persist && cache?.has(key)) {
        citation = cache.get(key) ?? unverifiedCitation("not-found", quote);
      } else if (ref === "" || quote === "" || quote.length > MAX_QUOTE_CHARS) {
        citation = unverifiedCitation("not-found", quote);
        if (!persist) cache?.set(key, citation);
      } else {
        const passage = findPassageInScope(pairing, inScope, ref);
        const cited =
          passage && !deps.notCited(passage.passageId)
            ? deps.citing.citeQuote(passage.passageId, quote)
            : null;
        citation = cited ?? unverifiedCitation("not-found", quote);
        if (!persist) cache?.set(key, citation);
      }
      return emitCitation(key, citation, citation.check === "found");
    };

    const rewritten =
      rewriteInlineQuoteTags([safe], (tag) => {
        if (tag.kind === "malformed") return null;
        if (tag.kind === "sentence") return resolveSentence(tag);
        if (tag.kind === "sentence-list") {
          const out: string[] = [];
          const seen = new Set<string>();
          for (const ref of tag.refs) {
            const tok = resolveSentence(ref);
            if (tok !== null && !seen.has(tok)) {
              seen.add(tok);
              out.push(tok);
            }
          }
          return out.length > 0 ? out.join(" ") : null;
        }
        if (tag.kind === "passage") return resolvePassage(tag.ref, tag.quote);
        // File-path tags cannot be read synchronously during reply persistence; mark them
        // cannot-check rather than falsely claiming "Quote not found" (#3889).
        const fileKey = `file:${tag.raw}`;
        return emitCitation(fileKey, unverifiedCitation("cant-check", tag.quote), false);
      })[0] ?? safe;

    if (!persist && resolveMinted) {
      const seenMinted = new Set<string>();
      const mintedTokens = extractCitationTokens(rewritten).filter((tok) =>
        /^[a-z0-9]{8}$/.test(tok),
      );
      if (mintedTokens.length > 0) {
        const uncached = mintedTokens.filter((tok) => !cache?.has(`minted:${tok}`));
        if (uncached.length > 0) {
          const checked = resolveMinted(uncached);
          uncached.forEach((tok, idx) => {
            cache?.set(`minted:${tok}`, checked[idx]?.citation ?? null);
          });
        }
        for (const tok of mintedTokens) {
          if (seenMinted.has(tok)) continue;
          seenMinted.add(tok);
          const cached = cache
            ? (cache.get(`minted:${tok}`) ?? null)
            : (resolveMinted([tok])[0]?.citation ?? null);
          if (cached !== null) {
            citations.push({
              token: tok,
              documentName: cached.documentName,
              quote: cached.quote,
              citation: cached,
            });
          }
        }
      }
    }

    return { reply: rewritten, citations };
  };

  const resolveReadNamed = (
    pairing: AdmittedPairing,
    { documentId, documentIds, passageId, passageIds, folderId }: AgentReadNamedRef,
    readPassageFallback = true,
  ): AgentReadNamed | null => {
    const reach = new Set(scopeOf(pairing, undefined));
    if (passageId !== undefined) {
      const found = findPassageInScope(pairing, reach, passageId);
      return found ? { items: [{ id: found.documentId, name: found.documentName }] } : null;
    }
    if (passageIds !== undefined) {
      const items = new Map<string, string>();
      for (const id of passageIds) {
        const found = findPassageInScope(pairing, reach, id);
        if (found && !items.has(found.documentId)) items.set(found.documentId, found.documentName);
      }
      return items.size > 0 ? { items: [...items].map(([id, name]) => ({ id, name })) } : null;
    }
    if (documentId !== undefined) {
      if (!reach.has(documentId)) return null;
      const name =
        deps.documentsNamed([documentId])[0]?.name ??
        (readPassageFallback
          ? deps.passagesBetween(documentId, 0, 0)[0]?.documentName
          : undefined) ??
        "";
      return { items: [{ id: documentId, name }] };
    }
    if (documentIds !== undefined) {
      const seen = new Set<string>();
      const reached: string[] = [];
      for (const id of documentIds) {
        if (seen.has(id) || !reach.has(id)) continue;
        seen.add(id);
        reached.push(id);
      }
      if (reached.length === 0) return null;
      const firstTwo = reached.slice(0, 2);
      const byId = new Map(deps.documentsNamed(firstTwo).map((each) => [each.id, each.name]));
      const items = reached.map((id, at) => ({
        id,
        name:
          at < 2
            ? (byId.get(id) ??
              (readPassageFallback ? deps.passagesBetween(id, 0, 0)[0]?.documentName : undefined) ??
              "")
            : "",
      }));
      return { items };
    }
    if (folderId !== undefined) {
      if (!reachedFolders(deps, pairing).has(folderId)) return null;
      const folderName = (
        deps.folders().find((folder) => folder.id === folderId)?.name ?? ""
      ).trim();
      const held = new Set(deps.noteTranscripts().map((each) => each.documentId));
      const inFolder = deps.documentsIn([folderId]).filter((id) => reach.has(id) && !held.has(id));
      const unreadIds = new Set(unreadOf(inFolder).map((each) => each.id));
      const readable = inFolder.filter((id) => !unreadIds.has(id));
      if (readable.length === 0 && folderName === "") return null;
      if (folderName !== "" && readable.length > 2) {
        const firstTwo = readable.slice(0, 2);
        const byId = new Map(deps.documentsNamed(firstTwo).map((each) => [each.id, each.name]));
        return {
          items: readable.map((id, at) => ({ id, name: at < 2 ? (byId.get(id) ?? "") : "" })),
          folder: { id: folderId, name: folderName },
        };
      }
      const ordered = deps
        .documentsNamed(readable)
        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
      return {
        items: ordered.map((each) => ({ id: each.id, name: each.name })),
        folder: { id: folderId, name: folderName },
      };
    }
    return null;
  };

  const readStarting = (
    pairing: AdmittedPairing,
    input: AgentReadInput | undefined,
  ): CallStarting => {
    if (!input) return {};
    const passageId = [input.passageId, input.from].find((each) => typeof each === "string");
    let ref: AgentReadNamedRef | null = null;
    if (typeof passageId === "string") ref = { passageId };
    else if (Array.isArray(input.passageIds)) {
      const ids = input.passageIds.filter(
        (id): id is string => typeof id === "string" && id !== "",
      );
      if (ids.length > 0) ref = { passageIds: ids };
    } else if (typeof input.documentId === "string") ref = { documentId: input.documentId };
    else if (Array.isArray(input.documentIds)) {
      const ids = input.documentIds.filter(
        (id): id is string => typeof id === "string" && id !== "",
      );
      if (ids.length > 0) ref = { documentIds: ids };
    } else if (typeof input.folderId === "string") {
      ref = { folderId: input.folderId };
    } else if (typeof input.plan === "string") {
      const kept = planNamed(input.plan.trim());
      if (kept) {
        ref =
          "folderId" in kept.asked
            ? { folderId: kept.asked.folderId }
            : { documentIds: kept.asked.documentIds };
      }
    }
    if (!ref) return {};
    const found = resolveReadNamed(pairing, ref, false);
    if (!found) return {};
    const named = summarizeNoteRead(found.items, found.folder, t);
    return {
      summary: named.summary,
      ...(named.readBatch && { readBatch: named.readBatch }),
      ...(named.documentIds.length > 0 && { documentIds: named.documentIds }),
    };
  };

  return {
    resultBound: bound,
    get partBound() {
      return currentPartBound();
    },
    ...(grant?.kind === "conversation" && { allowedTools: grant.tools }),
    ...(grant?.requestTrace && { requestTrace: grant.requestTrace }),
    searchPhrases(input, signal) {
      const given: unknown = input?.phrases;
      const summary = Array.isArray(given)
        ? given.filter((each) => typeof each === "string").join(" · ")
        : "";
      return call("search", summary, [READ_DOCUMENTS], (pairing) =>
        phraseSearch(pairing, input, signal),
      );
    },

    readParts(input) {
      const limit = currentPartBound();
      return call(
        "read_passages",
        "",
        [READ_DOCUMENTS],
        async (pairing) => {
          const reach = new Set(scopeOf(pairing, undefined));
          const { result, passages, folder, disclosedDocumentIds, reads, declared } =
            await readPart(pairing, reach, input, limit);
          const named = summarizeNoteRead(
            result.documents.map((each) => ({ id: each.documentId, name: each.document })),
            folder,
            t,
          );
          const firstDocId = result.documents[0]?.documentId;
          const firstNext = result.documents.find((each) => each.next !== undefined)?.next;
          const restart =
            firstNext ??
            (firstDocId ? deps.passagesBetween(firstDocId, 0, 0)[0]?.passageId : undefined);
          const readCursor =
            firstNext !== undefined || restart !== undefined
              ? {
                  ...(firstNext !== undefined && { next: firstNext }),
                  ...(restart !== undefined && { restart }),
                }
              : undefined;
          return {
            result,
            bound: limit,
            count: passages,
            documentIds: [...named.documentIds],
            ...(disclosedDocumentIds.length > 0 && { disclosedDocumentIds }),
            summary: named.summary,
            ...(named.readBatch && { readBatch: named.readBatch }),
            ...(readCursor && { readCursor }),
            ...(reads.length > 0 && { reads }),
            ...(declared && { declared }),
          };
        },
        undefined,
        (pairing) => readStarting(pairing, input),
      );
    },

    search(input) {
      const query = typeof input?.query === "string" ? input.query : "";
      return call<AgentSearchResult>("search", query, [READ_DOCUMENTS], async (pairing) => {
        const words = text(input?.query, "query", MAX_QUERY_CHARS);
        const page = whole(input?.page, "page", 1, Number.MAX_SAFE_INTEGER, 1);
        const start =
          input?.from !== undefined
            ? whole(input.from, "from", 0, Number.MAX_SAFE_INTEGER, 0)
            : SEARCH_PAGE_SIZE * (page - 1);
        let activePairing = pairing;
        let reachAtStart = deps.reachVersion?.();
        let documentIds = scopeOf(activePairing, input?.folderIds);
        const refresh = deps.refreshLiveTranscripts(documentIds);
        if (refresh) {
          await refresh;
          activePairing = deps.admit(pairingId);
          reachAtStart = deps.reachVersion?.();
          const current = new Set(scopeOf(activePairing, input?.folderIds));
          documentIds = documentIds.filter((id) => current.has(id));
        }
        const declaredFolders = (input?.folderIds ?? []).filter(
          (each): each is string => typeof each === "string",
        );
        const declared: RunCallDeclaredScope | undefined =
          declaredFolders.length > 0 ? { folderIds: [...new Set(declaredFolders)] } : undefined;
        if (documentIds.length === 0) {
          const line = notShared();
          const examplesLine = hasUnlentExamples(deps, activePairing)
            ? t("agents.read.examplesNotShared")
            : null;
          return {
            result: {
              passages: [],
              page,
              more: false,
              note: t("agents.search.emptyScope"),
              ...(line !== null && { notShared: line }),
              ...(examplesLine !== null && { examplesNote: examplesLine }),
            },
            count: 0,
            documentIds: [],
            ...(declared && { declared }),
          };
        }
        // A search over a page of Documents or fewer reads inside them: every matching Passage.
        // Over more, a result for each Document, so the Documents that share most of a name or
        // its words don't fill the pages with one Document's Passages (#3989).
        const byDocument = documentIds.length > SEARCH_PAGE_SIZE;
        // What the agent reaches may change while the search waits: it counts and tells only what
        // the agent reaches once the search can start (#3412). When no store write occurred
        // meanwhile, reuse the scope just computed instead of scanning 10,000 Documents twice (#3989).
        let granted = activePairing;
        let reach = new Set<string>(documentIds);
        const searched = await deps.searchPage(
          words,
          () => {
            const versionNow = deps.reachVersion?.();
            granted = deps.admit(pairingId);
            if (
              reachAtStart !== undefined &&
              versionNow === reachAtStart &&
              granted.folderIds.length === activePairing.folderIds.length &&
              granted.folderIds.every((id, index) => id === activePairing.folderIds[index])
            ) {
              return documentIds;
            }
            reach = new Set(scopeOf(granted, input?.folderIds));
            return documentIds.filter((id) => reach.has(id));
          },
          {
            ...(byDocument && { perDocument: SEARCH_PASSAGES_PER_RESULT }),
            offset: start,
            count: SEARCH_PAGE_SIZE,
          },
        );
        const terms = keywordTerms(words);
        const cited = input?.cited === true;
        // A Document's Passages come one after another in its result (`searchPage`).
        const results: { passages: AgentPassage[]; matched: number }[] = [];
        let previousPassage: WindowedPassage | undefined;
        for (const passage of searched.passages) {
          if (!reach.has(passage.documentId)) continue;
          let ownStart = 0;
          if (passage.matches && passage.position > 0) {
            const before =
              previousPassage &&
              previousPassage.documentId === passage.documentId &&
              previousPassage.position === passage.position - 1
                ? previousPassage
                : deps.passagesBetween(
                    passage.documentId,
                    passage.position - 1,
                    passage.position - 1,
                  )[0];
            ownStart = repeatedOf(before, passage);
          }
          previousPassage = passage;
          const told = asResult(granted, passage, terms, cited, undefined, ownStart);
          const last = results.at(-1);
          if (byDocument && last?.passages[0]?.documentId === passage.documentId) {
            last.passages.push(told);
          } else {
            results.push({ passages: [told], matched: passage.matched });
          }
        }
        // `more` on a result's last Passage: how many of its Document's matching ones it doesn't
        // show. A Passage hybrid search gives for its meaning alone isn't one of them.
        const matching = new Set(
          searched.passages.filter((each) => each.matches).map((each) => each.passageId),
        );
        const shownOf = (
          result: { passages: AgentPassage[]; matched: number },
          count = result.passages.length,
        ): AgentPassage[] => {
          const kept = result.passages.slice(0, count);
          const last = kept.at(-1);
          const more = result.matched - kept.filter((each) => matching.has(each.passageId)).length;
          return byDocument && last && more > 0 ? [...kept.slice(0, -1), { ...last, more }] : kept;
        };
        const passages = results.flatMap((result) => result.passages);
        // Told with every page: only the agent can tell whether its Passages answer the User.
        const line = holdsMore(deps, granted) ? t("agents.notShared") : null;
        const orderedIds = [...new Set([...passages.map((each) => each.documentId), ...reach])];
        const partials = partialFor(orderedIds);
        const partial = notReadSummary(partials);
        const searchedNow = documentIds.filter((id) => reach.has(id));
        const unread = unreadOf(searchedNow);
        const unreadSaid = unreadLine(unread, searchedNow.length);
        const hasMorePages = searched.results > start + SEARCH_PAGE_SIZE;
        const past =
          start === 0 || start < searched.results
            ? null
            : input?.from !== undefined
              ? t(
                  searched.results === 1
                    ? "agents.search.fromPastEnd.one"
                    : "agents.search.fromPastEnd.other",
                  { from: start, count: searched.results },
                )
              : t("agents.search.pastEnd", {
                  page,
                  last: Math.max(1, Math.ceil(searched.results / SEARCH_PAGE_SIZE)),
                });
        const buildSearch = (
          kept: AgentPassage[],
          keptResults: number,
          omitted: number,
          clippedId?: string,
        ): AgentSearchResult => {
          const nextFrom =
            omitted > 0 || (input?.from !== undefined && hasMorePages)
              ? start + keptResults
              : undefined;
          return {
            passages: kept,
            page,
            more: hasMorePages || omitted > 0,
            ...(nextFrom !== undefined && { nextFrom }),
            matched: { passages: searched.matchedPassages, documents: searched.matchedDocuments },
            ...(searched.unmatched.length > 0 && { unmatched: searched.unmatched }),
            ...(past !== null && { note: past }),
            ...(line !== null && { notShared: line }),
            ...(partial !== null && { notRead: partial }),
            ...(unreadSaid !== null && { unread: unreadSaid }),
            ...(omitted > 0 || clippedId !== undefined
              ? {
                  left: joinLeft(
                    clippedId !== undefined
                      ? t("agents.search.clipped", { passageId: clippedId })
                      : undefined,
                    omitted > 0 && nextFrom !== undefined
                      ? t(omitted === 1 ? "agents.search.left.one" : "agents.search.left.other", {
                          count: omitted,
                          from: nextFrom,
                        })
                      : undefined,
                  ),
                }
              : {}),
          };
        };
        // Fewer results on a page before fewer Passages in one, and a Passage clipped last.
        const fitted = fitWhile(results.length, (count) =>
          buildSearch(
            results.slice(0, count).flatMap((result) => shownOf(result)),
            count,
            results.length - count,
          ),
        );
        let result = fitted.result;
        const firstResult = results[0];
        if (fitted.count === 0 && firstResult) {
          const some = fitWhile(firstResult.passages.length, (count) =>
            buildSearch(shownOf(firstResult, count), 1, results.length - 1),
          );
          result = some.result;
          const first = firstResult.passages[0];
          if (some.count === 0 && first) {
            result = fitWhile(first.text.length, (chars) => {
              const clipped: AgentPassage = {
                passageId: first.passageId,
                documentId: first.documentId,
                document: first.document,
                location: first.location,
                text: `${safeSlice(first.text, chars)}…`,
              };
              return buildSearch(
                shownOf({ passages: [clipped], matched: firstResult.matched }),
                1,
                results.length - 1,
                first.passageId,
              );
            }).result;
          }
        }
        return {
          result,
          count: result.passages.length,
          documentIds: result.passages.map((passage) => passage.documentId),
          disclosedDocumentIds: [
            ...partials.map((each) => each.id),
            ...unread.map((each) => each.id),
          ],
          ...(declared && { declared }),
        };
      });
    },

    readPassages: readPassagesSingle,
    readPassageList: readPassagesMany,

    cite(input) {
      const list: unknown[] = Array.isArray(input?.citations) ? input.citations : [];
      const summary = list
        .map((each) =>
          typeof each === "object" && each !== null && "quote" in each ? String(each.quote) : "",
        )
        .filter(Boolean)
        .join(" · ");
      return call("cite", summary, [READ_DOCUMENTS], async (pairing) => {
        if (list.length === 0) {
          throw new AgentRefusedError(
            "invalid",
            "citations must list at least one quote, with its passageId or path.",
          );
        }
        if (grant && list.some((each) => isRecord(each) && each.path !== undefined)) {
          throw new AgentRefusedError(
            "invalid",
            t(grant.kind === "check" ? "agents.problem.checkRunPath" : "agents.problem.runNoPath"),
          );
        }
        const reachNow = () => new Set(scopeOf(deps.admit(pairingId), undefined));
        let inScope = new Set(scopeOf(pairing, undefined));
        let cachedNotShared: string | null | undefined;
        const extraNotShared = () => {
          if (cachedNotShared === undefined) cachedNotShared = notShared();
          return cachedNotShared;
        };
        const read: string[] = [];
        const citations: AgentCited[] = [];
        // Each answer gives back its quote, and a quote not found up to `PASSAGE_CHARS` of its
        // Passage, so the result is bounded by its size, as a part of a Document is. A list past
        // what one call checks is never refused: the agent is told how many to send again (#3585).
        const leftLine = (count: number) =>
          t(count === 1 ? "agents.cite.left.one" : "agents.cite.left.other", {
            count,
            total: list.length,
          });
        let size = resultSize({ citations, left: leftLine(list.length) });
        let left = 0;
        const fits = (answer: AgentCited, at: number) => {
          const cost = resultSize(answer);
          const tokens = size.tokens + cost.tokens + 1;
          const bytes = size.bytes + cost.bytes + 1;
          if (citations.length > 0 && (tokens > bound.tokens || bytes > bound.bytes)) {
            left = list.length - at;
            return false;
          }
          citations.push(answer);
          size = { ...size, tokens, bytes };
          return true;
        };
        for (const [at, entry] of list.entries()) {
          if (at === MAX_CITES) {
            left = list.length - at;
            break;
          }
          const record = (typeof entry === "object" && entry !== null ? entry : {}) as Record<
            string,
            unknown
          >;
          if (record.passageId === undefined && record.path !== undefined) {
            const quote = text(record.quote, "quote", MAX_QUOTE_CHARS);
            const filed = await deps.citeFile(
              text(record.path, "path", MAX_PATH_CHARS),
              quote,
              pairing.name,
              (documentId) => reachNow().has(documentId),
            );
            // What the User shares may have changed while the file was read (#3458).
            inScope = reachNow();
            cachedNotShared = undefined;
            read.push(filed.documentId);
            const found = filed.citation;
            if (found && deps.notCited(found.passageId)) {
              throw new AgentRefusedError("invalid", WORKINGS_NOT_CITED);
            }
            const minted = found ? mint(pairing, found) : null;
            const answer: AgentCited = {
              passageId: found?.passageId ?? null,
              quote: found?.quote ?? quote,
              check: found ? "found" : "not-found",
              cite: minted ? citeTag(minted.token) : null,
              document: filed.name,
              location: found
                ? label(found.location, found.pageFrom, found.pageTo, filed.documentId, found.quote)
                : null,
              // The agent has the file: IncarnaMind gives back nothing of it but where its quote is.
              text: null,
              ...(!found && filed.notRead ? { notRead: filed.notRead } : {}),
            };
            if (!fits(answer, at)) break;
            continue;
          }
          if (typeof record.passageId !== "string") {
            throw new AgentRefusedError("invalid", t("agents.problem.citeWithoutPassage"));
          }
          const id = text(record.passageId, "passageId", 200);
          const quote = text(record.quote, "quote", MAX_QUOTE_CHARS);
          const passage = findPassageInScope(pairing, inScope, id);
          if (passage && deps.notCited(passage.passageId)) {
            throw new AgentRefusedError("invalid", WORKINGS_NOT_CITED);
          }
          const citation = passage ? deps.citing.citeQuote(passage.passageId, quote) : null;
          // Each quote is answered on its own so one unknown passageId never loses the rest (#3597).
          if (!passage || !citation) {
            const extra = extraNotShared();
            const answer: AgentCited = {
              passageId: id,
              quote,
              check: "not-found",
              cite: null,
              document: null,
              location: null,
              text: [
                t("agents.problem.citeNotFound", { passageId: id }),
                ...(extra ? [extra] : []),
              ].join(" "),
            };
            if (!fits(answer, at)) break;
            continue;
          }
          read.push(passage.documentId);
          const check =
            citation.check === "found" || citation.check === "cant-check"
              ? citation.check
              : "not-found";
          const minted = check === "found" ? mint(pairing, citation) : null;
          const answer: AgentCited = {
            passageId: passage.passageId,
            quote: citation.quote,
            check,
            cite: minted ? citeTag(minted.token) : null,
            document: citation.documentName,
            location: label(
              citation.location,
              citation.pageFrom,
              citation.pageTo,
              passage.documentId,
              citation.quote,
            ),
            text: check === "found" ? null : excerpt(passage.text, null),
          };
          if (!fits(answer, at)) break;
        }
        // Nothing read under an earlier grant goes out under one that leaves it out (#3458).
        stillReaching(read.filter((documentId) => !deps.citedOutside(documentId)));
        return {
          result: {
            citations,
            ...(left > 0 && { left: leftLine(left) }),
          },
          count: citations.filter((each) => each.check === "found").length,
          documentIds: read,
        };
      });
    },

    citationsNow(tokens, stored) {
      const pairing = deps.reachOf(pairingId);
      const inScope = new Set(scopeOf(pairing, undefined));
      const live = deps.liveDocuments();
      const liveById = new Map(live.map((document) => [document.id, document]));
      const hashes = new Map(live.map((document) => [document.id, document.contentHash]));
      const recheck = (kept: AgentCitation) => {
        const hash = hashes.get(kept.documentId) ?? null;
        const was = rechecked.get(kept.token);
        if (was && was.hash === hash) return was.now;
        const now = recheckKept(kept);
        rechecked.set(kept.token, { hash, now });
        return now;
      };
      return tokens.map((token) => {
        const sentence = parseSentenceHandle(token);
        if (sentence) {
          const resolved = resolveLiveSentenceHandle(pairing, inScope, sentence);
          const cite = sentenceRefTag(sentence);
          if (resolved.citation && resolved.passage) {
            const check =
              resolved.status === "found" || resolved.status === "cant-check"
                ? resolved.status
                : "not-found";
            return {
              report: {
                cite,
                check,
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
              },
              citation: resolved.citation,
            };
          }
          if (resolved.status === "changed") {
            return {
              report: {
                cite,
                check: "not-found" as const,
                document: resolved.document,
                location: null,
                quote: null,
                changed: true,
              },
              citation: null,
            };
          }
          return {
            report: {
              cite,
              check: "unknown" as const,
              document: null,
              location: null,
              quote: null,
              changed: false,
            },
            citation: null,
          };
        }
        const kept = deps.citations.find(pairing.id, token);
        if (kept) {
          const replacement = !liveById.has(kept.documentId) ? liveDocumentOf(kept, live) : null;
          if (replacement) {
            if (usable(inScope, replacement.id)) {
              const documentName = replacement.name ?? kept.documentName;
              const now = deps.recheck({
                documentId: replacement.id,
                quote: kept.quote,
                pageFrom: kept.pageFrom,
                pageTo: kept.pageTo,
                location: kept.location,
              });
              const check =
                now.check === "found" || now.check === "cant-check" ? now.check : "not-found";
              const liveCitation: Citation =
                check === "found" && now.contentHash !== null
                  ? {
                      passageId: now.passageId ?? kept.passageId,
                      documentId: replacement.id,
                      documentName,
                      contentHash: now.contentHash,
                      pageFrom: now.pageFrom,
                      pageTo: now.pageTo,
                      location: now.location ?? kept.location,
                      quote: kept.quote,
                      check: "found",
                      checkReason: null,
                    }
                  : {
                      passageId: kept.passageId,
                      documentId: replacement.id,
                      documentName,
                      contentHash: kept.contentHash,
                      pageFrom: kept.pageFrom,
                      pageTo: kept.pageTo,
                      location: kept.location,
                      quote: kept.quote,
                      check,
                      checkReason: now.checkReason,
                    };
              return {
                report: {
                  cite: citeTag(token),
                  check,
                  document: documentName,
                  location: label(
                    liveCitation.location,
                    liveCitation.pageFrom,
                    liveCitation.pageTo,
                    replacement.id,
                    kept.quote,
                  ),
                  quote: kept.quote,
                  changed: now.contentHash !== null && now.contentHash !== kept.contentHash,
                },
                citation: liveCitation,
              };
            }
            return {
              report: {
                cite: citeTag(token),
                check: "unknown" as const,
                document: null,
                location: null,
                quote: null,
                changed: false,
              },
              citation: null,
            };
          }
          if (usable(inScope, kept.documentId)) {
            const { report, found } = checkToken(pairing, inScope, live, token, recheck);
            if (found) return { report, citation: found };
            const now = recheck(kept);
            const check = now.check === "cant-check" ? "cant-check" : "not-found";
            return {
              report,
              citation: {
                passageId: kept.passageId,
                documentId: kept.documentId,
                documentName: withShownName(kept, live).documentName,
                contentHash: kept.contentHash,
                pageFrom: kept.pageFrom,
                pageTo: kept.pageTo,
                location: kept.location,
                quote: kept.quote,
                check,
                checkReason: now.checkReason,
              },
            };
          }
          // A deleted Document keeps its stored quote as not-found ("Document removed"), whereas a
          // live Document moved outside this connection's Folders stays hidden (#3889).
          if (!liveById.has(kept.documentId)) {
            return {
              report: {
                cite: citeTag(token),
                check: "cant-check" as const,
                document: kept.documentName,
                location: label(
                  kept.location,
                  kept.pageFrom,
                  kept.pageTo,
                  kept.documentId,
                  kept.quote,
                ),
                quote: kept.quote,
                changed: false,
              },
              citation: {
                passageId: kept.passageId,
                documentId: kept.documentId,
                documentName: kept.documentName,
                contentHash: kept.contentHash,
                pageFrom: kept.pageFrom,
                pageTo: kept.pageTo,
                location: kept.location,
                quote: kept.quote,
                check: "cant-check" as const,
                checkReason: "document-removed" as const,
              },
            };
          }
          return {
            report: {
              cite: citeTag(token),
              check: "unknown" as const,
              document: null,
              location: null,
              quote: null,
              changed: false,
            },
            citation: null,
          };
        }
        const saved = stored?.get(token);
        if (saved) {
          const { citation } = saved;
          if (!citation.documentId) {
            const check = citation.check === "cant-check" ? "cant-check" : "not-found";
            return {
              report: {
                cite: citeTag(token),
                check,
                document: null,
                location: null,
                quote: saved.quote || null,
                changed: false,
              },
              citation,
            };
          }
          const replacement = !liveById.has(citation.documentId)
            ? liveDocumentOf(citation, live)
            : null;
          const targetDocumentId = replacement?.id ?? citation.documentId;
          if (usable(inScope, targetDocumentId)) {
            const documentName =
              replacement?.name ??
              liveById.get(targetDocumentId)?.name ??
              citation.documentName ??
              saved.documentName;
            const quote = citation.quote || saved.quote;
            if (quote.trim() === "") {
              const check = citation.check === "cant-check" ? "cant-check" : "not-found";
              const liveHash = liveById.get(targetDocumentId)?.contentHash ?? null;
              return {
                report: {
                  cite: citeTag(token),
                  check,
                  document: documentName,
                  location: null,
                  quote: null,
                  changed: liveHash !== null && liveHash !== citation.contentHash,
                },
                citation: {
                  ...citation,
                  documentId: targetDocumentId,
                  documentName,
                  check,
                  checkReason: citation.checkReason ?? null,
                },
              };
            }
            const now = deps.recheck({
              documentId: targetDocumentId,
              quote,
              pageFrom: citation.pageFrom,
              pageTo: citation.pageTo,
              location: citation.location,
            });
            const check =
              now.check === "found" || now.check === "cant-check" ? now.check : "not-found";
            const liveCitation: Citation =
              check === "found" && now.contentHash !== null
                ? {
                    ...citation,
                    documentId: targetDocumentId,
                    passageId: now.passageId ?? citation.passageId,
                    documentName,
                    contentHash: now.contentHash,
                    pageFrom: now.pageFrom,
                    pageTo: now.pageTo,
                    location: now.location ?? citation.location,
                    check: "found",
                    checkReason: null,
                  }
                : {
                    ...citation,
                    documentId: targetDocumentId,
                    documentName,
                    check,
                    checkReason: now.checkReason,
                  };
            return {
              report: {
                cite: citeTag(token),
                check,
                document: documentName,
                location: label(
                  liveCitation.location,
                  liveCitation.pageFrom,
                  liveCitation.pageTo,
                  targetDocumentId,
                  saved.quote,
                ),
                quote: saved.quote,
                changed: now.contentHash !== null && now.contentHash !== citation.contentHash,
              },
              citation: liveCitation,
            };
          }
          if (!replacement && !liveById.has(citation.documentId)) {
            return {
              report: {
                cite: citeTag(token),
                check: "cant-check" as const,
                document: citation.documentName ?? saved.documentName,
                location: label(
                  citation.location,
                  citation.pageFrom,
                  citation.pageTo,
                  citation.documentId,
                  saved.quote,
                ),
                quote: saved.quote,
                changed: false,
              },
              citation: {
                ...citation,
                check: "cant-check" as const,
                checkReason: "document-removed" as const,
              },
            };
          }
        }
        return {
          report: {
            cite: citeTag(token),
            check: "unknown" as const,
            document: null,
            location: null,
            quote: null,
            changed: false,
          },
          citation: null,
        };
      });
    },

    /**
     * Resolves sentence handles and inline quotes in a completed Note conversation reply into
     * durable Citation tokens before the reply is persisted (#3753, #3889). Confirmed quotes are
     * minted in `agent_citations`; unfound or cant-check quotes get reply-local tokens so they
     * render as not-found / cant-check chips instead of being silently dropped.
     */
    persistReplyCitations(reply: string): PersistedReplyCitations {
      return resolveReplyCitations(reply, true);
    },

    previewReplyCitations(
      reply: string,
      cache?: Map<string, Citation | null>,
    ): PersistedReplyCitations {
      return resolveReplyCitations(reply, false, cache, (tokens) => this.citationsNow(tokens));
    },

    noteFolderParts(mindId) {
      const pairing = deps.reachOf(pairingId);
      const mind = deps.minds().find((each) => each.id === mindId);
      if (!mind) return null;
      const folderId = mind.folderId ?? NOT_IN_A_FOLDER_ID;
      if (!reachedFolders(deps, pairing).has(folderId)) return null;
      const documentIds = filedIn(folderId, new Set(scopeOf(pairing, undefined)));
      if (documentIds.length === 0) return null;
      const unread = unreadOf(documentIds);
      const line = unreadLine(unread, documentIds.length);
      const unreadIds = new Set(unread.map((each) => each.id));
      const readIds = documentIds.filter((id) => !unreadIds.has(id));
      const name =
        folderId === NOT_IN_A_FOLDER_ID
          ? ""
          : clipLabel(deps.folders().find((each) => each.id === folderId)?.name ?? "");
      const said = {
        folderId,
        name,
        documents: documentIds.length,
        ...(line !== null && { unread: line, unreadDocumentIds: unread.map((each) => each.id) }),
      };
      if (readIds.length === 0) return said;
      // Counted as list_minds counts a Folder, for `cited`: what the request names, a part serves.
      const counted = partsOf(
        pairing,
        readIds,
        line,
        { asked: { folderId }, cited: true, listed: false },
        MAX_LISTED_PART_CHARS,
      );
      if (counted.plan === null) return { ...said, tooMuch: true };
      const { plan, tokens } = counted;
      if (plan.plan.length === 0) return said;
      if (plan.plan.length === 1) return { ...said, whole: { parts: 1, tokens } };
      handOver(plan);
      return { ...said, whole: { parts: plan.plan.length, tokens, plan: plan.handle } };
    },

    draftTarget(mindId, front, version) {
      let pairing: AdmittedPairing;
      let mind: Mind;
      try {
        pairing = deps.admit(pairingId);
        if (!pairing.propose) return null;
        mind = mindInScope(pairing, mindId);
      } catch (error) {
        if (error instanceof AgentRefusedError) return null;
        throw error;
      }
      const own = wrote(pairing, mind.id);
      const frontForNote = !own && front.mindId === mind.id ? front : null;
      const inScope = new Set(scopeOf(pairing, undefined));
      const { note, emptyNote } = deps.mindBlocks(mind.id, (blocks) => ({
        note: namedNote(blocks, namedWords(pairing, inScope, []), namingOf(own)),
        emptyNote: isEmptyNoteForFirstWrite(blocks),
      }));
      const indexByBlockId = new Map<string, number>();
      const currentBlockIds = new Set<string>();
      const currentByNumber = new Map<number, string>();
      for (let i = 0; i < note.paragraphs.length; i += 1) {
        const p = note.paragraphs[i];
        if (!p) continue;
        indexByBlockId.set(p.blockId, i);
        currentBlockIds.add(p.blockId);
        const n = Number(p.name.slice(1));
        if (Number.isInteger(n)) currentByNumber.set(n, p.blockId);
      }
      const key = versionKey(pairing, mind.id);
      const toldState = version ? deps.versions.get(key) : undefined;
      const toldVersion =
        version && toldState
          ? toldState.told.find((entry) => entry.version === version)
          : undefined;
      const blockIdFor = (n: number): string | null => {
        if (toldVersion) {
          const mapped = toldVersion.blocks.get(n);
          if (mapped !== undefined) return currentBlockIds.has(mapped) ? mapped : null;
          return null;
        }
        return currentByNumber.get(n) ?? null;
      };
      return {
        emptyNote,
        hasSelection: front.selection !== null,
        modeFor(parts) {
          if (own) return "apply";
          if (frontForNote === null) return "waiting";
          if (frontForNote.selection === null) return "apply";
          const placed: NamedChange[] = [];
          for (const part of parts) {
            if (part.anchor.kind === "replace") {
              const at = indexByBlockId.get(part.anchor.blockId);
              if (at === undefined) return "waiting";
              placed.push(
                part.remove ? { kind: "remove", at } : { kind: "rewrite", at, text: part.text },
              );
            } else {
              const after =
                part.anchor.kind === "top"
                  ? null
                  : part.anchor.kind === "after"
                    ? (indexByBlockId.get(part.anchor.blockId) ?? null)
                    : note.paragraphs.length > 0
                      ? note.paragraphs.length - 1
                      : null;
              placed.push({ kind: "add", after, text: part.text });
            }
          }
          return askedChangeApplies(frontForNote, placed, note) ? "apply" : "waiting";
        },
        resolveAnchor(paragraph, previous) {
          const read = PARAGRAPH_NAME.exec(paragraph.trim());
          if (!read) return null;
          if (read[3] === "end") return { kind: "end" };
          const n = read[1] === undefined ? null : Number(read[1]);
          const plus = read[2] === "+";
          if (n === null) {
            if (previous) {
              return previous.kind === "replace"
                ? { kind: "after", blockId: previous.blockId }
                : previous;
            }
            const endedAt = toldVersion?.endedAt;
            if (endedAt === TOP_ENDED_AT) return { kind: "top" };
            if (typeof endedAt === "string" && currentBlockIds.has(endedAt)) {
              return { kind: "after", blockId: endedAt };
            }
            return { kind: "end" };
          }
          if (n === 0 && plus) {
            const titleId = currentByNumber.get(0);
            return titleId ? { kind: "after", blockId: titleId } : { kind: "top" };
          }
          const blockId = blockIdFor(n);
          if (!blockId) return null;
          return plus ? { kind: "after", blockId } : { kind: "replace", blockId };
        },
      };
    },

    readNamed(ref) {
      return resolveReadNamed(deps.reachOf(pairingId), ref);
    },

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
                else walk(child);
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
                needing.push({
                  cite: "[kept]",
                  check: "unknown",
                  document: null,
                  location: null,
                  quote: null,
                  changed: false,
                });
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
                needing.push({
                  cite: citeTag(token),
                  check: "unknown",
                  document: null,
                  location: null,
                  quote: null,
                  changed: false,
                });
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
              ? { text: t("agents.propose.citationUnknownToken") }
              : unknownTokenAdvice(pairing, inScope, live, token, recheckKept);
            if (advice.documentId !== undefined) checkedDocs.push(advice.documentId);
            citations.push({
              cite: citeTag(token),
              check: "unknown",
              document: null,
              location: null,
              quote: null,
              changed: false,
              text: advice.text,
            });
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
            const advice = unknownHandleAdvice(pairing, inScope, live, ref, recheckKept);
            if (advice.documentId !== undefined) checkedDocs.push(advice.documentId);
            citations.push({
              cite: raw,
              check: "unknown",
              document: null,
              location: null,
              quote: null,
              changed: false,
              text: advice.text,
            });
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
            citations.push({
              cite: raw,
              check: "unknown",
              document: null,
              location: null,
              quote: null,
              changed: false,
            });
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
            citations.push({
              cite: clip(tag.raw, 120),
              check: "unknown",
              document: null,
              location: null,
              quote: null,
              changed: false,
              text: t("agents.propose.citationMalformed"),
            });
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

    showCitation(input) {
      const item = input?.cite === undefined ? shownItem(input) : null;
      if (item) return showItem(item);
      const given = typeof input?.cite === "string" ? input.cite : "";
      return call("show_citation", given, [READ_DOCUMENTS], (pairing) => {
        const tag = text(input?.cite, "cite", 100);
        const sentence = parseSentenceHandle(tag);
        if (sentence) {
          const inScope = new Set(scopeOf(pairing, undefined));
          const resolved = resolveLiveSentenceHandle(pairing, inScope, sentence);
          if (resolved.status === "changed") {
            throw new NotReachedError(
              resolved.document
                ? t("agents.problem.passageChanged", { document: resolved.document })
                : t("agents.problem.not-found"),
            );
          }
          if (resolved.status !== "found" || !resolved.citation || !resolved.passage) {
            throw new NotReachedError(t("agents.problem.not-found"));
          }
          const location = resolved.citation.location;
          const where = label(
            location,
            resolved.citation.pageFrom,
            resolved.citation.pageTo,
            resolved.passage.documentId,
            resolved.citation.quote,
          );
          deps.show({
            documentId: resolved.passage.documentId,
            ...(resolved.citation.pageFrom !== null && { pageFrom: resolved.citation.pageFrom }),
            ...(resolved.citation.pageTo !== null && { pageTo: resolved.citation.pageTo }),
            quote: resolved.citation.quote,
            citation: {
              check: "found",
              ...(where && { label: where }),
              contentHash: resolved.passage.contentHash,
              ...(location && { location }),
            },
          });
          return {
            result: {
              shown: true as const,
              document: resolved.citation.documentName,
              location: where,
            },
            count: 1,
            documentIds: [resolved.passage.documentId],
          };
        }
        const token = [...tag.matchAll(CITATION_TOKEN)][0]?.[1] ?? tag;
        const kept = deps.citations.find(pairing.id, token);
        if (!kept || !usable(new Set(scopeOf(pairing, undefined)), kept.documentId)) {
          throw new NotReachedError(t("agents.problem.not-found"));
        }
        const now = deps.recheck({
          documentId: kept.documentId,
          quote: kept.quote,
          pageFrom: kept.pageFrom,
          pageTo: kept.pageTo,
          location: kept.location,
        });
        if (now.contentHash === null) {
          throw new NotReachedError(t("agents.problem.not-found"));
        }
        const location = now.location ?? kept.location;
        const where = label(location, now.pageFrom, now.pageTo, kept.documentId, kept.quote);
        deps.show({
          documentId: kept.documentId,
          ...(now.pageFrom !== null && { pageFrom: now.pageFrom }),
          ...(now.pageTo !== null && { pageTo: now.pageTo }),
          quote: kept.quote,
          citation: {
            check: now.check,
            ...(where && { label: where }),
            contentHash: now.contentHash,
            ...(location && { location }),
          },
        });
        return {
          result: {
            shown: true as const,
            document: withShownName(kept, deps.liveDocuments()).documentName,
            location: where,
          },
          count: 1,
          documentIds: [kept.documentId],
        };
      });
    },

    listSorting(after) {
      return call("list_sorting", "", [READ_DOCUMENTS], (pairing) => {
        const result = deps.sorting.list(sortingScope(pairing), after, bound);
        return {
          result,
          count: result.documents.length,
          documentIds: result.documents.map((doc) => doc.id),
        };
      });
    },

    proposeSorting(proposals) {
      return call(
        "propose_sorting",
        "",
        [{ action: "write", scope: { kind: "library" } }],
        (pairing) => {
          const { taken, documentIds } = deps.sorting.submit(
            sortingScope(pairing),
            pairing.name,
            proposals,
          );
          return { result: taken, count: taken.waiting, documentIds };
        },
      );
    },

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
        // No Note it wrote is older than the pairing, which spares reading the others' records.
        const yours = (mind: Mind) =>
          mind.createdAt >= pairing.createdAt && wrote(pairing, mind.id);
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

    readMind(input) {
      const mindId = typeof input?.mindId === "string" ? input.mindId : "";
      const effects: Effect[] = [{ action: "read", scope: { kind: "mind", mindId } }];
      const known = deps.minds().find((mind) => mind.id === mindId);
      return call("read_mind", known ? mindName(known) : "", effects, (pairing) => {
        const id = text(input?.mindId, "mindId", 200);
        const offset = whole(input?.offset, "offset", 0, Number.MAX_SAFE_INTEGER, 0);
        if (input?.named !== undefined && typeof input.named !== "boolean") {
          throw new AgentRefusedError("invalid", t("agents.mind.namedChoice"));
        }
        const hasRange = input?.from !== undefined || input?.to !== undefined;
        if (hasRange && input?.named !== true) {
          throw new AgentRefusedError("invalid", t("agents.mind.rangeNeedsNamed"));
        }
        if (input?.from !== undefined && input?.offset !== undefined && offset > 0) {
          throw new AgentRefusedError("invalid", t("agents.mind.fromOrOffset"));
        }
        const mind = checkTargetInScope(pairing, id);
        const inScope = new Set(scopeOf(pairing, undefined));
        const live = deps.liveDocuments();
        const cited: string[] = [];
        const own = wrote(pairing, mind.id);
        // Read in a later chat, its words alone don't say that none of them is checked (#3432).
        const left =
          offset === 0 && input?.from === undefined && own && isKnownKind(mind.kind)
            ? deps.checkTask(mind.id, inScope, false, libraryVersionOf(pairing, mind.id))
            : null;
        const unchecked = left?.ok ? left.value.sentences.length : 0;
        const next =
          unchecked === 0
            ? null
            : t(unchecked === 1 ? "agents.read.unchecked.one" : "agents.read.unchecked", {
                count: unchecked,
              });
        if (input?.named === true) {
          const naming = namingOf(own);
          const { note, settled } = deps.mindBlocks(mind.id, (blocks) => ({
            note: namedNote(blocks, namedWords(pairing, inScope, cited, live), naming),
            settled: settledOf(blocks, pairing.id, reachesIn(inScope, live)),
          }));
          const from = resolveReadBoundary(note, input.from, "from", t);
          const to = resolveReadBoundary(note, input.to, "to", t);
          const folder = deps.folders().find((each) => each.id === mind.folderId);
          const result = fittedNamedPage(
            namedPagingHost,
            {
              mindId: mind.id,
              title: clipLabel(mind.title || mind.autoTitle || t("mind.untitled")),
              folder: clipLabel(folder?.name ?? ""),
              version: note.version,
              next,
            },
            note,
            {
              offset,
              hasOffset: input?.offset !== undefined,
              from,
              to,
            },
          );
          const wholeRead =
            from === undefined && to === undefined && offset === 0 && result.nextOffset === null;
          told(versionKey(pairing, mind.id), note, settled, {
            act: "read",
            readNumbers: wholeRead ? null : namedNumbersIn(result.markdown),
          });
          return {
            result,
            count: 1,
            documentIds: cited,
          };
        }
        const markdown = deps.mindMarkdown(mind.id, (attributes) => {
          const citation = withShownName(citationOf(attributes), live);
          // A Document deleted and added again is its Citations' source, as Export › Word names it.
          const documentId = liveDocumentOf(citation, live)?.id ?? citation.documentId;
          if (!inScope.has(documentId)) {
            return { source: t("agents.mind.outsideCitation"), unverified: false };
          }
          const where = label(
            citation.location,
            citation.pageFrom,
            citation.pageTo,
            documentId,
            citation.quote,
          );
          const source = where ? `${citation.documentName}, ${where}` : citation.documentName;
          cited.push(documentId);
          if (citation.check !== "found") return { source, unverified: true };
          // Made before Citations kept their Passage, or of a Document deleted since, whose Passage
          // went with it: checked, but nothing to mint from.
          if (citation.passageId === "" || documentId !== citation.documentId)
            return { source, unverified: false };
          return {
            agentCite: citeTag(mint(pairing, citation).token),
            source,
            unverified: false,
          };
        });
        return {
          result: fittedPage(mind, markdown, offset, (part) => ({ ...part, next })),
          count: 1,
          documentIds: cited,
        };
      });
    },

    ask(input, signal) {
      const question = typeof input?.question === "string" ? input.question : "";
      return call("ask", question, [READ_DOCUMENTS], async (pairing) => {
        const asked = text(input?.question, "question", MAX_QUERY_CHARS * 4);
        const documentIds = scopeOf(pairing, input?.folderIds);
        const controller = new AbortController();
        const stop = () => controller.abort();
        signal?.addEventListener("abort", stop, { once: true });
        let outcome: OutsideAnswer;
        try {
          outcome = await deps.answer(asked, documentIds, controller.signal);
        } finally {
          signal?.removeEventListener("abort", stop);
        }
        // Local mode turned on while the call was on its way: paused, as every Tool is.
        if (!outcome.asked && outcome.reason === "local-mode") {
          throw new AgentRefusedError("local-mode", t("agents.problem.local-mode"));
        }
        if (!outcome.asked) {
          throw new AgentRefusedError(
            "chat-not-ready",
            t(
              outcome.reason === "consent-needed"
                ? "agents.problem.chat-consent"
                : "agents.problem.chat-not-ready",
            ),
          );
        }
        if (outcome.status === "failed") {
          throw new AgentRefusedError(
            "failed",
            t("agents.problem.answer-failed", { message: outcome.error?.message ?? "" }),
          );
        }
        // An Answer is written from all it read, cited or not: one that read a Document the agent
        // no longer reaches isn't given.
        const granted = stillReaching([
          ...outcome.read,
          ...outcome.citations.map((each) => each.documentId),
        ]);
        const byMarker = new Map(outcome.citations.map((each) => [each.marker, each]));
        const citations: AgentAnswer["citations"] = [];
        let unchecked = 0;
        const answer = outcome.markdown
          .replace(/\[\^(\d{1,4})\]/g, (_whole, number: string) => {
            const citation = byMarker.get(Number(number));
            if (!citation) return "";
            if (citation.check !== "found") {
              unchecked++;
              return t(
                citation.check === "cant-check"
                  ? "agents.answer.cantCheck"
                  : "agents.answer.notFound",
              );
            }
            const tag = citeTag(mint(granted, citation).token);
            if (!citations.some((each) => each.cite === tag)) {
              citations.push({
                cite: tag,
                document: citation.documentName,
                location: label(
                  citation.location,
                  citation.pageFrom,
                  citation.pageTo,
                  citation.documentId,
                  citation.quote,
                ),
                quote: clip(citation.quote, READY_QUOTE_CHARS),
              });
            }
            return tag;
          })
          .trim();
        const effects: Effect[] = [
          READ_DOCUMENTS,
          ...(outcome.service
            ? [
                {
                  action: "network" as const,
                  scope: {
                    kind: "service" as const,
                    serviceId: outcome.service.id,
                    name: outcome.service.name,
                  },
                },
              ]
            : []),
        ];
        const status = outcome.status;
        const wholeAnswer: AgentAnswer = { status, answer, citations, unchecked };
        const result: AgentAnswer = resultFits(wholeAnswer)
          ? wholeAnswer
          : fitWhile(answer.length, (chars): AgentAnswer => {
              const end = pieceEnd(answer, chars);
              const cutAnswer = `${safeSlice(answer, end).trimEnd()}…`;
              const keptCitations = citations.filter((each) => cutAnswer.includes(each.cite));
              return {
                status,
                answer: cutAnswer,
                citations: keptCitations,
                unchecked,
                left: t("agents.ask.left", { count: Math.max(1, answer.length - end) }),
              };
            }).result;
        return {
          result,
          count: result.citations.length,
          documentIds: outcome.citations.map((each) => each.documentId),
          disclosedDocumentIds: outcome.read,
          effects,
        };
      });
    },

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
        if (!admitted.propose) {
          throw new AgentRefusedError("read-only", t("agents.problem.read-only"));
        }
        const mind = mindInScope(admitted, text(input?.mindId, "mindId", 200));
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
                namedWords(admitted, new Set(scopeOf(admitted, undefined)), []),
                namingOf(wrote(admitted, mind.id)),
              ).paragraphs.at(-1)?.name ?? null,
          ),
        );
        if (version === "" && !isFirstWriteAddOnly(asked)) {
          throw invalidNoteWrite(t, "reread", "agents.propose.version");
        }
        // The request this call was made for, as it is now: the AI may take one sent meanwhile
        // while the pictures are read, which moves the run on to that request's words (#3765).
        const madeFor =
          grant?.kind === "conversation" && grant.front.mindId === mind.id
            ? { ...grant.front }
            : null;
        const rawTexts = asked.flatMap((change) => (change.kind === "remove" ? [] : [change.text]));
        const visuals = await visualsFor(rawTexts);
        const inlineFiles = await resolveInlineFileCitations(rawTexts);
        const readmit = () => {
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
        // a Note's input writing into another User Note keeps waiting for review.
        const immediate = own || grant === undefined;
        // Prepare the open editor only after picture and file-citation waits finish so window
        // tokens are never held across slow file indexing (#3753, #3839).
        const prepared =
          immediate && deps.openNoteEditor
            ? await deps.openNoteEditor.prepareWrite(mind.id)
            : ({ open: false } as const);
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
          const nextText = (inline.texts[textAt++] ?? "").trim();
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
        const fromFixAsk =
          (grant?.kind === "conversation" &&
            grant.front.fixAsk === true &&
            grant.front.mindId === mind.id) ||
          (!grant && deps.fixAskMindOf?.(pairing.id) === mind.id);
        const naming = namingOf(own);
        const key = versionKey(pairing, mind.id);
        const request = deps.newId();
        const mine = (ref: { request: string }) => ref.request === request;
        const forUser = (ref: { request: string }) => !ownPending.has(ref.request);
        const mapWriteError = (error: unknown): never => {
          if (error instanceof ChangeRefused) {
            const line = error.left ? visuals.line(error.left) : "";
            const { rows } = error.values;
            throw invalidNoteWrite(t, refusedChangeProblem(error.key), error.key, {
              ...error.values,
              ...(typeof rows === "number" && { rows: rowsSaid(rows, t) }),
              name: error.paragraph,
              line,
            });
          }
          if (!(error instanceof HeldParagraph)) throw error;
          throw new AgentRefusedError(
            "waiting",
            t(error.held === "busy" ? "agents.problem.busy" : "agents.problem.waiting", {
              paragraph: error.paragraph.name,
            }),
          );
        };
        const reaches = reachesIn(inScope, deps.liveDocuments());
        // Built on a version it was told, the change goes where the Blocks it named then are now,
        // while the Note's words stand as they were then: its own change landing, a window saving
        // the Note again or a Check moved it on, not the User (#3917). A paragraph it changes must
        // still be as much the User's, and cite only what the pairing reaches, as it was then.
        // `read`: the names as that version told them, which the agent holds as it writes.
        const throwIfOutOfRange = (blocksMap: ReadonlyMap<number, string>) => {
          const hasTitle = blocksMap.has(0);
          for (const change of resolvedAsked) {
            if ((change.kind === "add" && change.end) || change.n === null) continue;
            if (change.n === 0 && change.kind === "add") continue;
            if (blocksMap.get(change.n) !== undefined) continue;
            throw new InvalidNoteWrite(
              blocksMap.size === 0
                ? t("agents.propose.noParagraphs", { name: change.name })
                : hasTitle && blocksMap.size === 1
                  ? t("agents.propose.outOfRange.titleOnly", { name: change.name })
                  : t(hasTitle ? "agents.propose.outOfRange.titled" : "agents.propose.outOfRange", {
                      name: change.name,
                      count: blocksMap.size - (hasTitle ? 1 : 0),
                    }),
              "paragraph",
            );
          }
        };
        const builtOnTold = (
          blocks: Y.XmlFragment,
          note: NamedNote,
        ): {
          changes: AskedChange[];
          read: readonly { name: string; blockId: string }[];
          prevKnown: ReadonlySet<number> | null;
          prevMovedFrom: number | null;
          placedAtEndFromRead: boolean;
          placedAfterAccepted: string | null;
        } => {
          if (version === "") {
            if (!isFirstWriteAddOnly(resolvedAsked)) {
              throw invalidNoteWrite(t, "reread", "agents.propose.version");
            }
            if (!isEmptyNoteForFirstWrite(blocks)) {
              throw new AgentRefusedError("changed", t("agents.propose.versionNotEmpty"));
            }
            return {
              changes: resolvedAsked,
              read: note.paragraphs.map(({ name, blockId }) => ({ name, blockId })),
              prevKnown: new Set<number>(),
              prevMovedFrom: null,
              placedAtEndFromRead: false,
              placedAfterAccepted: null,
            };
          }
          const kept = deps.versions.get(key);
          const then = kept?.told.find((each) => each.version === version);
          const firstAsked = resolvedAsked[0];
          const opensWithBareAdd =
            firstAsked?.kind === "add" && !firstAsked.end && firstAsked.n === null;
          if (!then && note.version === version) {
            if (opensWithBareAdd) {
              throw invalidNoteWrite(t, "paragraph", "agents.propose.bareAddNoRecord");
            }
            const currentBlocks = new Map(
              note.paragraphs.map((paragraph) => [
                Number(paragraph.name.slice(1)),
                paragraph.blockId,
              ]),
            );
            throwIfOutOfRange(currentBlocks);
            const unknowns: number[] = [];
            for (const change of resolvedAsked) {
              if (change.kind === "add" && change.end) continue;
              if (change.n === null) continue;
              if (change.kind === "add" && change.n === 0) continue;
              unknowns.push(change.n);
            }
            if (unknowns.length > 0) {
              unknowns.sort((a, b) => a - b);
              const firstU = unknowns[0];
              const lastU = unknowns.at(-1);
              throw new AgentRefusedError(
                "changed",
                firstU !== undefined && lastU !== undefined
                  ? t("agents.propose.namesNoRecordFrom", {
                      from: `¶${firstU}`,
                      to: `¶${lastU}`,
                    })
                  : t("agents.propose.namesNoRecord"),
              );
            }
            return {
              changes: resolvedAsked,
              read: [],
              prevKnown: new Set<number>(),
              prevMovedFrom: null,
              placedAtEndFromRead: false,
              placedAfterAccepted: null,
            };
          }
          const settled = settledOf(blocks, pairing.id, reaches);
          // A version still current holds the words it was told; an older one must settle as it.
          if (!then || (note.version !== version && then.settled !== settled.version)) {
            if (!then && versionFromOtherNote(deps.versions, pairing.id, mind.id, version)) {
              throw invalidNoteWrite(t, "reread", "agents.problem.wrongNoteVersion");
            }
            const rawVersion = settledOf(blocks, "", () => false).version;
            const otherAgent =
              kept?.wrote !== settled.version &&
              versionFromOtherAgent(
                deps.versions,
                pairing.id,
                mind.id,
                rawVersion,
                (otherPairingId) => settledOf(blocks, otherPairingId, () => false).version,
              );
            // Its own last change left the Note's words as they are now: nothing else changed them.
            const cause =
              kept?.wrote === settled.version
                ? "changedByYou"
                : otherAgent
                  ? "changedByAnotherAgent"
                  : !then
                    ? "versionOutOfDate"
                    : "changedByUser";
            throw new AgentRefusedError("changed", t(`agents.problem.${cause}`));
          }
          const now = new Map(
            note.paragraphs.map((paragraph) => [
              paragraph.blockId,
              Number(paragraph.name.slice(1)),
            ]),
          );
          const noteTitled = note.paragraphs[0]?.name === "¶0";
          const latest = kept?.told.at(-1);
          const effective = latest && latest.settled === settled.version ? latest : then;
          let goesOn: number | undefined;
          let placedAtEndFromRead = false;
          let placedAfterAccepted: string | null = null;
          if (opensWithBareAdd) {
            if (effective.act === "waiting") {
              const stillWaiting =
                effective.waitingRequest !== undefined &&
                pendingProposals(blocks).some((ref) => ref.request === effective.waitingRequest);
              if (stillWaiting) {
                throw invalidNoteWrite(t, "waiting", "agents.propose.bareAddWaiting");
              }
              const accepted =
                effective.settled === settled.version &&
                (effective.waitingRequest === undefined ||
                  !blocks.doc ||
                  decisionsOn(blocks.doc, effective.waitingRequest).rejected === 0);
              if (!accepted) {
                throw invalidNoteWrite(t, "paragraph", "agents.propose.bareAddDeclined");
              }
              const ended = effective.waitingEnd
                ? resolveChangeEnd(effective.waitingEnd, note)
                : null;
              const resolvedEnd =
                ended === null ? undefined : ended === TOP_ENDED_AT ? 0 : now.get(ended);
              if (resolvedEnd === undefined) {
                throw invalidNoteWrite(t, "paragraph", "agents.propose.bareAddAcceptedUnknown");
              }
              goesOn = resolvedEnd;
              placedAfterAccepted =
                resolvedEnd === 0 ? (noteTitled ? "¶0" : "top") : `¶${resolvedEnd}`;
            } else if (effective.act === "read") {
              placedAtEndFromRead = true;
            } else {
              const resolvedEnd =
                effective.endedAt === undefined
                  ? undefined
                  : effective.endedAt === TOP_ENDED_AT
                    ? 0
                    : now.get(effective.endedAt);
              if (resolvedEnd === undefined) {
                throw invalidNoteWrite(t, "paragraph", "agents.propose.bareAddUnknown");
              }
              goesOn = resolvedEnd;
            }
          }
          throwIfOutOfRange(then.blocks);
          if (then.known !== null) {
            const unknownSet = new Set<number>();
            for (const change of resolvedAsked) {
              if ((change.kind === "add" && change.end) || change.n === null) continue;
              if (change.n === 0 && change.kind === "add") continue;
              if (then.known.has(change.n)) continue;
              unknownSet.add(change.n);
            }
            if (unknownSet.size > 0) {
              const unknowns = [...unknownSet].sort((a, b) => a - b);
              const firstU = unknowns[0] ?? 0;
              const lastU = unknowns.at(-1) ?? firstU;
              const from = `¶${firstU}`;
              const to = `¶${lastU}`;
              const movedFrom = then.movedFrom;
              if (movedFrom !== null && unknowns.every((n) => n >= movedFrom)) {
                const { after, startFrom } = movedAnchorFor(
                  firstU,
                  movedFrom,
                  then.known,
                  then.blocks,
                );
                throw new AgentRefusedError(
                  "changed",
                  after !== null
                    ? t("agents.propose.movedUnknown", { after, from, to })
                    : t("agents.propose.movedUnknown.start", { startFrom, from, to }),
                );
              }
              const names = firstU === lastU ? from : `${from}–${to}`;
              throw new AgentRefusedError(
                "changed",
                t("agents.propose.unreadName", { names, from, to }),
              );
            }
          }
          const changes = resolvedAsked.map((change, index) => {
            if (change.kind === "add" && change.end) return change;
            if (change.n === null) {
              return index === 0 && goesOn !== undefined ? { ...change, n: goesOn } : change;
            }
            const blockId = then.blocks.get(change.n);
            if (blockId === undefined) return change;
            if (change.kind !== "add") {
              const was = then.kept.get(blockId);
              const is = settled.kept.get(blockId);
              if (was?.users !== is?.users) {
                throw new AgentRefusedError("changed", t("agents.problem.changedByUser"));
              }
              if (was?.reach !== is?.reach) {
                throw new AgentRefusedError("changed", t("agents.problem.citedOutOfReach"));
              }
            }
            const n = now.get(blockId);
            // With the words as they were, only its own change can have taken the paragraph out.
            if (n === undefined)
              throw new AgentRefusedError("changed", t("agents.problem.changedByYou"));
            return { ...change, n };
          });
          const read = [...then.blocks].map(([n, blockId]) => ({ name: `¶${n}`, blockId }));
          return {
            changes,
            read,
            prevKnown: then.known,
            prevMovedFrom: then.movedFrom,
            placedAtEndFromRead,
            placedAfterAccepted,
          };
        };
        const assertVersionAndPlace = (blocks: Y.XmlFragment) => {
          const note = namedNote(blocks, namedWords(pairing, inScope, []), naming);
          const {
            changes,
            read,
            prevKnown,
            prevMovedFrom,
            placedAtEndFromRead,
            placedAfterAccepted,
          } = builtOnTold(blocks, note);
          if (note.paragraphs.length === 0 && waitingChanges(blocks, forUser) > 0) {
            throw new AgentRefusedError("waiting", t("agents.propose.firstWaiting"));
          }
          const placed = placeChanges(changes, note, t);
          return {
            note,
            placed,
            read,
            prevKnown,
            prevMovedFrom,
            placedAtEndFromRead,
            placedAfterAccepted,
          };
        };
        /** The Note as the call leaves it, as it tells the agent so. */
        const leftAs = (blocks: Y.XmlFragment) => ({
          now: namedNote(blocks, namedWords(pairing, inScope, []), naming),
          settled: settledOf(blocks, pairing.id, reaches),
          rawVersion: settledOf(blocks, "", () => false).version,
          neutralSettled: settledOf(blocks, pairing.id, () => false).version,
          waitingInNote: waitingChanges(blocks, forUser),
        });
        // Check >50% User-text rewrite before committing a Checkpoint or Undo step (#3839).
        let held = false;
        if (immediate && resolvedAsked.some((each) => each.kind !== "add")) {
          try {
            held = deps.mindBlocks(mind.id, (blocks) => {
              if (!blocks.doc || ownTextLength(blocks, mind.id) === 0) return false;
              const { note, placed } = assertVersionAndPlace(blocks);
              const copy = new Y.Doc();
              try {
                Y.applyUpdate(copy, Y.encodeStateAsUpdate(blocks.doc));
                const copyBlocks = copy.getXmlFragment(MIND_CONTENT_FIELD);
                proposeNamed(copyBlocks, note, placed, {
                  request,
                  made: {
                    source: "outside-agent",
                    agent: pairing.name,
                    pairingId: pairing.id,
                    createdAt: deps.now(),
                    ...(own &&
                      madeFor !== null && {
                        requested: "edit" as const,
                        instruction: madeFor.words,
                      }),
                  },
                  cited: (token) => tokens.get(token)?.cited ?? null,
                  notFound: t("agents.answer.notFound"),
                  visuals,
                  newId: deps.newId,
                  allowEmptyTab: true,
                });
                return waitsForUser(copy, new Set([request]), mind.id);
              } finally {
                copy.destroy();
              }
            });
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
            read,
            prevKnown,
            prevMovedFrom,
            placedAtEndFromRead,
            placedAfterAccepted,
          } = assertVersionAndPlace(blocks);
          askedHere = mode === "standard" && askedChangeApplies(front, placed, note);
          // A change that waits for the User never takes back this run's own, which applies: rejected,
          // it would leave neither.
          const overOwn =
            mode !== "standard" || askedHere
              ? []
              : placed.flatMap((change) =>
                  change.kind === "add" || note.paragraphs[change.at]?.yours === undefined
                    ? []
                    : [note.paragraphs[change.at]?.name ?? ""],
                );
          if (overOwn[0] !== undefined) {
            throw new AgentRefusedError(
              "waiting",
              t("agents.propose.ownOutsideSelection", { paragraph: overOwn[0] }),
            );
          }
          // What the request itself applied: the run's other requests' changes, though they read as
          // in, are theirs to count and to take back (#3765).
          if (!draftLanded) {
            draftLanded = true;
            hears?.landingDraft?.(mind.id, request, callId);
          }
          const requestOwn = hears?.own ?? ownPending;
          const before = countedBy(blocks, requestOwn);
          const proposed = proposeNamed(blocks, note, placed, {
            request,
            made: {
              source: "outside-agent",
              agent: pairing.name,
              pairingId: pairing.id,
              createdAt: deps.now(),
              ...(((askedHere && front) || (own && madeFor !== null)) && {
                requested: "edit" as const,
                instruction: (front ?? madeFor)?.words,
              }),
              ...(mode === "held" && { held: true as const }),
              ...(mode === "editor-stage" && { staging: true as const }),
              ...(fromFixAsk && { fixAsk: true as const }),
            },
            cited: (token) => tokens.get(token)?.cited ?? null,
            notFound: t("agents.answer.notFound"),
            visuals,
            newId: deps.newId,
            ...(mode === "core-accept" && { checkpoint: () => deps.checkpoint(mind.id) }),
            ...(mode === "editor-stage" && { allowEmptyTab: true }),
            ...(askedHere && { own: requestOwn }),
          });
          const kinds = changeKinds(blocks, mine);
          const summary: ProposalSummary | null =
            mode === "core-accept" || mode === "editor-stage"
              ? summarizeProposalChanges(blocks, mine)
              : null;
          const resolved = mode === "core-accept" ? decideProposals(blocks, mine, "accept") : [];
          const aiUse =
            mode === "core-accept" && blocks.doc && resolved.length > 0
              ? aiUseOfAccepted(blocks.doc, mind.id, resolved, deps.now())
              : [];
          if (askedHere) {
            ownPending.add(request);
            requestOwn.add(request);
          }
          const stateVector =
            mode === "editor-stage" && blocks.doc
              ? Y.encodeStateVector(blocks.doc)
              : new Uint8Array();
          // The line adds up what each change reports: this one reports what it moved the count of
          // the run's changes still waiting here by, read before and after it in this one write,
          // so one that rewrites or takes out its own is never counted twice, and one the window
          // applied meanwhile is never counted against it.
          const after = countedBy(blocks, requestOwn);
          const moved = askedHere
            ? {
                changed: after.changed - before.changed,
                added: after.added - before.added,
                removed: after.removed - before.removed,
                tables: after.tables - before.tables,
                tablesRemoved: after.tablesRemoved - before.tablesRemoved,
              }
            : null;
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
          const heldCounts = new Map<string, number>();
          for (const each of earlierPending) {
            heldCounts.set(each.request, (heldCounts.get(each.request) ?? 0) + 1);
          }
          const heldRequests = [...heldCounts.entries()].map(([heldRequest, count]) => ({
            request: heldRequest,
            count,
          }));
          const left = leftAs(blocks);
          const emptyNote = note.paragraphs.every((paragraph) => paragraph.name === "¶0");
          const firstRemovedAt = placed.reduce(
            (earliest, change) =>
              change.kind === "remove" ? Math.min(earliest, change.at) : earliest,
            Number.POSITIVE_INFINITY,
          );
          const survivingIds = new Set(
            left.now.paragraphs
              .filter((paragraph) => paragraph.yours !== "removed" && !paragraph.gone)
              .map((paragraph) => paragraph.blockId),
          );
          const removalNeighbors: string[] = [];
          if (Number.isFinite(firstRemovedAt)) {
            const afterRemoval = note.paragraphs
              .slice(firstRemovedAt + 1)
              .find((paragraph) => survivingIds.has(paragraph.blockId))?.blockId;
            const beforeRemoval = note.paragraphs
              .slice(0, firstRemovedAt)
              .reverse()
              .find((paragraph) => survivingIds.has(paragraph.blockId))?.blockId;
            if (afterRemoval) removalNeighbors.push(afterRemoval);
            if (beforeRemoval && beforeRemoval !== afterRemoval)
              removalNeighbors.push(beforeRemoval);
          }
          return {
            ...proposed,
            kinds,
            summary,
            aiUse,
            stateVector,
            readBefore: read,
            prevKnown,
            prevMovedFrom,
            placedAtEndFromRead,
            placedAfterAccepted,
            emptyNote,
            removalNeighbors,
            beforeLastParagraph: note.paragraphs.at(-1)?.name ?? null,
            beforeIds: new Set(note.paragraphs.map((paragraph) => paragraph.blockId)),
            rewrittenIds: new Set(
              placed.flatMap((change) =>
                change.kind === "rewrite" ? (note.paragraphs[change.at]?.blockId ?? []) : [],
              ),
            ),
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
              let editorOutcome: Awaited<ReturnType<OpenNoteEditor["acceptInEditor"]>>;
              try {
                editorOutcome = await deps.openNoteEditor.acceptInEditor({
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
                });
              } catch (error) {
                deps.editMind(mind.id, (blocks) => {
                  resolveProposals(blocks, mine, "reject");
                });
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
                  if (pendingProposals(blocks).some(mine)) resolveProposals(blocks, mine, "reject");
                });
                throw new AgentRefusedError("failed", t("agents.problem.failed"));
              } else if (editorOutcome === "timeout") {
                const confirmed = deps.editMind(mind.id, (blocks) => {
                  if (pendingProposals(blocks).some(mine)) {
                    resolveProposals(blocks, mine, "reject");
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
                  throw new AgentRefusedError("changed", t("agents.problem.changedByUser"));
                }
              } else if (editorOutcome === "changed") {
                deps.editMind(mind.id, (blocks) => {
                  resolveProposals(blocks, mine, "reject");
                });
                throw new AgentRefusedError("changed", t("agents.problem.changedByUser"));
              } else {
                let stale = false;
                deps.editMind(mind.id, (blocks) => {
                  const out = outOfDateProposals(blocks);
                  stale = pendingProposals(blocks).some((ref) => mine(ref) && out.has(ref.id));
                  resolveProposals(blocks, mine, "reject");
                });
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
            written = deps.editMind(mind.id, (blocks) => write(blocks, "standard"));
          }
        } catch (error) {
          if (error instanceof AgentRefusedError) throw error;
          throw mapWriteError(error);
        }
        if (written.kinds.length === 0) {
          hears?.clearDraft?.(mind.id, callId);
        }
        // What the agent is told applied: at once, or this run's own at the foot it was asked from.
        const applied = appliedNow || (askedHere && written.holds === null);
        const writtenInfo = writtenByChange(written.beforeIds, written.rewrittenIds, written.now);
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
          applied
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
        if (appliedNow && !appliedInEditor && written.aiUse.length > 0) {
          try {
            deps.recordAiUse?.(written.aiUse);
          } catch (error) {
            reportHookError("recordAiUse", mind.id, pairing, error);
          }
        }
        // A Note the agent wrote, asked from at its foot, took the change already: the line counts it.
        const ownFront =
          own && madeFor !== null && appliedNow && (step !== null || appliedInEditor);
        if ((askedHere || ownFront) && hears) {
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
        if (appliedNow && (step !== null || appliedInEditor)) {
          if (fromFixAsk) deps.onFixAskLanded?.(request);
          const fallback = countsOf(written.kinds);
          const summary: ProposalSummary = written.summary ?? {
            changed: fallback.changed,
            added: fallback.added,
            tables: fallback.tables,
            ...(fallback.tablesRemoved > 0 && { tablesRemoved: true as const }),
            firstBlockId: null,
          };
          try {
            deps.noteChanged({
              mindId: mind.id,
              agent: pairing.name,
              kind: "changed",
              changed: summary.changed,
              added: summary.added,
              tables: summary.tables,
              ...(summary.tablesRemoved && { tablesRemoved: true }),
              ...(summary.removed && { removed: summary.removed }),
              ...(summary.named && { named: summary.named }),
              firstBlockId: summary.firstBlockId,
              ...(appliedInEditor && { appliedInEditor: true }),
              step,
            });
          } catch (error) {
            reportHookError("noteChanged", mind.id, pairing, error);
          }
        }
        const touchedParagraphs = written.now.paragraphs.filter((p) =>
          writtenInfo.blockIds.has(p.blockId),
        );
        const citations = [
          ...[...tokens.values()].map((each) => each.report),
          ...inline.extraReports,
        ].map((report) => {
          if (report.text === undefined || !needsLook(report)) return report;
          const places = matchCitationParagraphs(report.cite, rawTexts, touchedParagraphs);
          if (places.length === 0) return report;
          return {
            ...report,
            text: t("agents.propose.citationInParagraph", {
              where: paragraphStretches(places, t).text,
              text: report.text,
            }),
          };
        });
        let left: ReturnType<typeof deps.checkTask> | null = null;
        if (own) {
          try {
            left = deps.checkTask(mind.id, inScope, false, libraryVersionOf(pairing, mind.id));
          } catch (error) {
            reportHookError("checkTask", mind.id, pairing, error);
          }
        }
        const unchecked = left?.ok ? left.value.sentences.length : 0;
        const lastParagraph = written.now.paragraphs.at(-1)?.name ?? null;
        const removed = takenOutLine(written.takenOut, !applied, t);
        const wroteNames = wroteStretch
          ? applied
            ? wroteStretch.text
            : t("agents.propose.wroteWaiting", { names: wroteStretch.text })
          : undefined;
        const placed = written.placedAtEndFromRead
          ? applied
            ? written.beforeLastParagraph !== null
              ? t("agents.propose.placedAtEnd", { last: written.beforeLastParagraph })
              : t("agents.propose.placedAtEnd.empty")
            : written.beforeLastParagraph !== null
              ? t("agents.propose.placedAtEndWaiting", { last: written.beforeLastParagraph })
              : t("agents.propose.placedAtEndWaiting.empty")
          : written.placedAfterAccepted !== null
            ? applied
              ? written.placedAfterAccepted === "top"
                ? t("agents.propose.placedAfterAccepted.top")
                : t("agents.propose.placedAfterAccepted", { after: written.placedAfterAccepted })
              : written.placedAfterAccepted === "top"
                ? t("agents.propose.placedAfterAcceptedWaiting.top")
                : t("agents.propose.placedAfterAcceptedWaiting", {
                    after: written.placedAfterAccepted,
                  })
            : undefined;
        const paragraphByBlock = new Map(
          written.now.paragraphs.map((paragraph) => [paragraph.blockId, paragraph.name]),
        );
        const uncited = written.uncited.slice(0, MAX_UNCITED).map(({ blockId, sentence }) => {
          const at = paragraphByBlock.get(blockId);
          const clipped = clip(sentence, 200);
          return at ? `${at}: ${clipped}` : clipped;
        });
        const uncitedMore = Math.max(0, written.uncited.length - MAX_UNCITED);
        const uncitedLeft =
          uncitedMore > 0
            ? t(
                uncitedMore === 1
                  ? "agents.write.uncitedLeft.one"
                  : "agents.write.uncitedLeft.other",
                { count: uncitedMore, mindId: mind.id },
              )
            : undefined;
        const disclosedDocumentIds = [
          ...[...tokens.values()].flatMap((each) =>
            each.disclosedDocumentId ? [each.disclosedDocumentId] : [],
          ),
          ...inline.disclosed,
        ];
        const unreadDocuments = unreadNoteWarning(hears);
        return {
          result: tellCitations(
            { kind: "note", id: mind.id },
            citations,
            leftOut(written.refused),
            (told, refused) => ({
              ...(removed !== null && { removed }),
              mindId: mind.id,
              status: applied ? ("applied" as const) : ("waiting" as const),
              waiting: applied ? 0 : written.waiting + written.earlier,
              ...((held || written.holds === "most") && {
                why: t(
                  written.earlier > 0
                    ? "agents.propose.heldMostTextWithEarlier"
                    : "agents.propose.heldMostText",
                ),
              }),
              ...(written.holds === "window" && {
                why: t(
                  written.earlier > 0
                    ? "agents.propose.windowGoneWithEarlier"
                    : "agents.propose.windowGone",
                ),
              }),
              ...(!held &&
                front !== null &&
                !askedHere && { why: t("agents.propose.outsideSelection") }),
              waitingInNote: written.waitingInNote,
              version: written.now.version,
              lastParagraph,
              ...(wroteNames !== undefined && { wrote: wroteNames }),
              ...(placed !== undefined && { placed }),
              ...(outline !== undefined && { outline }),
              ...(outlineLeft !== undefined && { outlineLeft }),
              ...told,
              // As the change's bar counts them, from what was written, each named by its paragraph.
              uncited,
              refused,
              next: leftToCheck(unchecked, false),
              ...(unreadDocuments !== undefined && { unreadDocuments }),
            }),
            uncitedLeft,
          ),
          // An activity row of changes that applied at once counts none waiting: null says so.
          count: applied ? null : written.waiting,
          ...(written.kinds.length > 0 && {
            changeRequest: request,
            ...(written.heldRequests.length > 0 && { heldRequests: written.heldRequests }),
            ...(applied && {
              changeCounts: callCounts,
              ...(written.emptyNote && { changeFilled: true as const }),
            }),
            ...(blockIds.length > 0 && { blockIds }),
          }),
          documentIds: [
            ...[...tokens.values()].flatMap((each) =>
              each.cited ? [each.cited.minted.documentId] : [],
            ),
            ...inline.read,
          ],
          ...(disclosedDocumentIds.length > 0 && { disclosedDocumentIds }),
        };
      };
      return call("propose_changes", named, effects, async (admitted, hears) => {
        try {
          return await runPropose(admitted, hears);
        } finally {
          if (!draftLanded && mindId !== "") hears?.clearDraft?.(mindId, callId);
        }
      });
    },

    createMind(input) {
      const named = typeof input?.title === "string" ? input.title.trim() : "";
      const unmade: Effect = { action: "write", scope: { kind: "mind", mindId: "" } };
      return call("create_mind", named, [READ_DOCUMENTS, unmade], async (admitted, hears) => {
        if (!admitted.propose) {
          throw new AgentRefusedError("read-only", t("agents.problem.read-only"));
        }
        const title = draftTitle(input?.title);
        const writtenInput = draftText(input?.markdown);
        placeToWriteIn(admitted, input?.folderId);
        const visuals = await visualsFor([writtenInput]);
        const inlineFiles = await resolveInlineFileCitations([writtenInput]);
        notStopped(hears);
        // What the User grants may have changed while the pictures and cited files were read.
        const pairing =
          inlineFiles.read.length > 0
            ? stillReaching(inlineFiles.read.filter((documentId) => !deps.citedOutside(documentId)))
            : deps.admit(pairingId);
        if (!pairing.propose) {
          throw new AgentRefusedError("read-only", t("agents.problem.read-only"));
        }
        const folder = placeToWriteIn(pairing, input?.folderId);
        // Counted once the pictures and cited files are read: from here the Note is written without a wait.
        const since = new Date(Date.parse(deps.now()) - HOUR_MS).toISOString();
        if (deps.notesWrittenSince(pairing.id, since) >= MAX_NOTES_AN_HOUR) {
          throw new AgentRefusedError(
            "too-many",
            t("agents.problem.too-many", { max: MAX_NOTES_AN_HOUR }),
          );
        }
        const inScope = new Set(scopeOf(pairing, undefined));
        const inline = resolveInlineCitations(pairing, inScope, [writtenInput], inlineFiles);
        const written = (inline.texts[0] ?? "").trim();
        if (written === "") {
          throw new AgentRefusedError("invalid", t("agents.create.emptyText"));
        }
        const tokens = tokensIn(pairing, inScope, [written]);
        const made = draftBlocks(written, tokens, visuals);
        const placed = underItsTitle(title, made.nodes);
        const mind = deps.createMind(placed.named ? title : "", folder.id);
        deps.editMind(mind.id, (blocks) => {
          insertBlocks(blocks, placed.nodes);
          if (!blocks.doc) return;
          const ids = blocks.toArray().flatMap((each) => {
            const id = each instanceof Y.XmlElement ? each.getAttribute(BLOCK_ID_ATTRIBUTE) : null;
            return typeof id === "string" ? [id] : [];
          });
          setTextOrigin(blocks.doc, ids, "outside-agent");
          recordNoteWriter(blocks.doc, {
            source: "outside-agent",
            agent: pairing.name,
            pairingId: pairing.id,
            mindId: mind.id,
            createdAt: deps.now(),
          });
        });
        try {
          deps.noteChanged({
            mindId: mind.id,
            agent: pairing.name,
            kind: "wrote",
            changed: 0,
            added: 0,
            tables: 0,
            step: null,
          });
        } catch (error) {
          reportHookError("noteChanged", mind.id, pairing, error);
        }
        try {
          opened({ kind: "mind", mindId: mind.id });
        } catch (error) {
          reportHookError("opened", mind.id, pairing, error);
        }
        const listed = deps.minds().find((each) => each.id === mind.id);
        let left: ReturnType<typeof deps.checkTask> | null = null;
        try {
          left = deps.checkTask(mind.id, inScope, false, libraryVersionOf(pairing, mind.id));
        } catch (error) {
          reportHookError("checkTask", mind.id, pairing, error);
        }
        const { listed: uncited, more: uncitedMore } = uncitedIn(
          [proseOf(written)],
          (token) => tokens.get(token)?.cited?.citable === true,
        );
        const uncitedLeft =
          uncitedMore > 0
            ? t(
                uncitedMore === 1
                  ? "agents.write.uncitedLeft.one"
                  : "agents.write.uncitedLeft.other",
                { count: uncitedMore, mindId: mind.id },
              )
            : undefined;
        const disclosedDocumentIds = [
          ...[...tokens.values()].flatMap((each) =>
            each.disclosedDocumentId ? [each.disclosedDocumentId] : [],
          ),
          ...inline.disclosed,
        ];
        const unreadDocuments = unreadNoteWarning(hears);
        return {
          result: tellCitations(
            { kind: "note", id: mind.id },
            [...[...tokens.values()].map((each) => each.report), ...inline.extraReports],
            leftOut(made.refused),
            (told, refused) => ({
              mindId: mind.id,
              title: (listed && mindName(listed)) || title,
              folder: folder.name,
              ...told,
              uncited,
              refused,
              next: leftToCheck(left?.ok ? left.value.sentences.length : 0, true),
              ...(unreadDocuments !== undefined && { unreadDocuments }),
            }),
            uncitedLeft,
          ),
          count: 1,
          documentIds: [
            ...[...tokens.values()].flatMap((each) =>
              each.cited ? [each.cited.minted.documentId] : [],
            ),
            ...inline.read,
          ],
          ...(disclosedDocumentIds.length > 0 && { disclosedDocumentIds }),
          effects: [READ_DOCUMENTS, { action: "write", scope: { kind: "mind", mindId: mind.id } }],
        };
      });
    },

    checkMind(input) {
      const mindId = typeof input?.mindId === "string" ? input.mindId : "";
      const known = deps.minds().find((mind) => mind.id === mindId);
      // Its marks are written into the Note, and its sentences go to the User's AI model.
      const effects: Effect[] = [
        READ_DOCUMENTS,
        { action: "write", scope: { kind: "mind", mindId } },
      ];
      return call("check_mind", known ? mindName(known) : "", effects, async (pairing) => {
        const mind = ownNote(pairing, input?.mindId);
        const { running } = deps.checkRuns;
        const run = checkOf(pairing, mind.id);
        const outcome = await within(run, deps.checkWaitMs ?? CHECK_WAIT_MS);
        // Its end is told once: the call after starts a Check of what changed since.
        if (outcome && running.get(mind.id) === run) running.delete(mind.id);
        if (outcome && !outcome.asked) throw notAsked(outcome.reason, mind);
        const result = outcome?.result ?? null;
        if (result?.kind === "not-ready") throw notAsked("not-ready", mind);
        if (result?.kind === "local-mode") throw notAsked("local-mode", mind);
        if (result?.kind === "failed") {
          throw new AgentRefusedError(
            "failed",
            t("agents.check.failed", { message: result.error.message }),
          );
        }
        if (result?.kind === "no-documents") {
          throw result.unsearchable === "reading" ? stillReading() : noDocuments(mind);
        }
        const stopped =
          result?.kind === "cancelled"
            ? t("agents.check.stopped.user")
            : result?.kind === "checked" && result.stop
              ? t(`agents.check.stopped.${result.stop.reason}`)
              : null;
        const { note, listed, read, readsUnknown } = await checkedNote(mind.id);
        const status =
          !result || result.kind === "running"
            ? ("running" as const)
            : stopped
              ? ("stopped" as const)
              : ("checked" as const);
        return {
          result: fitChecked(note, listed, (fitted) => ({
            mindId: mind.id,
            title: mindName(mind),
            status,
            stopped,
            ...fitted,
          })),
          count: listed,
          documentIds: read,
          ...(readsUnknown && { readsUnknown: true }),
        };
      });
    },

    checkThisNote(requestSignal) {
      const front = grant?.kind === "conversation" ? grant.front : null;
      const effects: Effect[] = front
        ? [{ action: "read", scope: { kind: "mind", mindId: front.mindId } }]
        : [];
      return call<AgentThisNoteCheck>("check_this_note", "", effects, async (pairing, hears) => {
        notStopped(hears);
        if (!front || !hears?.checkThisNote)
          throw new AgentRefusedError("invalid", t("agents.check.conversationOnly"));
        const mind = mindInScope(pairing, front.mindId);
        const signal =
          requestSignal && hears.signal
            ? AbortSignal.any([requestSignal, hears.signal])
            : (requestSignal ?? hears.signal);
        if (signal?.aborted) throw stoppedCall(hears);
        const check = hears.checkThisNote();
        const settled = await within(check.result, deps.checkWaitMs ?? CHECK_WAIT_MS, signal);
        notStopped(hears);
        if (signal?.aborted) throw stoppedCall(hears);

        const done = (result: AgentThisNoteCheck): Done<AgentThisNoteCheck> => ({
          result,
          count: null,
          documentIds: [],
          summary: mindName(mind),
        });
        if (!settled) {
          const progress = check.progress();
          return done({ status: "running", ...(progress && { progress }) });
        }
        if (
          settled.kind === "link" ||
          (settled.kind === "problem" &&
            (settled.problem === "check-unsupported" || settled.problem === "managed-settings"))
        ) {
          return done({
            status: "unavailable",
            message: t("agents.check.conversationUnavailable"),
          });
        }
        if (settled.kind === "stopped")
          return done({ status: "stopped", message: t("agents.check.stopped.user") });
        const agent = settled.pairing.name;
        const problem = settled.kind === "problem" ? settled.problem : settled.end.problem;
        const message = problem
          ? t(`agents.ownCheck.problem.${problem}`, {
              agent,
              ...(settled.kind === "problem" && settled.versions),
            })
          : t("agents.check.stopped.user");
        if (settled.kind === "problem") return done({ status: "failed", message });
        const { record } = await reachedRecord(mind.id);
        notStopped(hears);
        const { counts, ...results } = checkEnd(record);
        const { canBeCited, supported, ...otherCounts } = counts;
        const end = { ...results, counts: { ...otherCounts, supported: supported + canBeCited } };
        if (settled.end.outcome === "landed") return done({ status: "checked", ...end });
        return done({ status: settled.end.outcome, message, ...end });
      });
    },

    checkMindYourself(input) {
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
          const askedCheckHolds = deps.askedChecks.holds(pairing.id, mind.id);
          const scopeMindId =
            grant?.kind === "check" && grant.reply ? grant.reply.scopeMindId : mind.id;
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
              throw notJudged("changed", mind);
            }
            if (activeDelivery.sheetsKey !== "" && deps.checkSheets) {
              const live = deps.checkSheets(
                mind.id,
                checkReach(pairing),
                libraryVersionOf(pairing, scopeMindId),
              );
              if (!live.ok) throw notJudged(live.reason, mind);
              if (JSON.stringify(live.value.sheets) !== activeDelivery.sheetsKey) {
                activeDelivery.stale = true;
                throw notJudged("changed", mind);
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
              if (activeDelivery.sheetsKey !== "" && activeDelivery.sheetsKey === lastSheetsKey) {
                const deliveryEntries = deliveryPlan
                  ? deliveryPlan.entries
                  : flattenFramingSheets(activeDelivery.framingSheets);
                recordDeliveredEntries(
                  activeDelivery.sheetsKey,
                  deliveryEntries,
                  sheetsFrom,
                  packed.deliveredEnd,
                );
              }
            }
            return {
              result: buildPart(packed.sheets, packed.sheetsNext),
              count: 0,
              documentIds: [],
            };
          }
          const { text: checkNotRead, ids: checkNotReadIds } = notReadOfCheck(pairing, mind);
          // The call just after a check's rules came alone gives the page they had no room for.
          const afterAlone = rulesAlone.delete(mind.id);
          const shareTask = (drawnTaskId: string) => {
            if (grant?.kind === "check") grant.onShareTask?.(drawnTaskId);
            else if (grant?.kind === "conversation") hears?.onShareTask?.(mind.id, drawnTaskId);
          };
          const nothingLeftOf = async (
            taskId: string,
            clippedTitle: string,
            sheets: readonly string[] | undefined,
            sheetFraming: readonly SheetFramingInput[] | undefined,
            tooLongNotice: string | undefined,
            packSheets: <P extends object>(
              listed: readonly { cell?: string }[],
              build: SheetsBuild<P>,
              track?: boolean,
            ) => P,
          ) => {
            const given = {
              mindId: mind.id,
              title: clippedTitle,
              task: taskId,
              sentences: [] as AgentCheckTask["sentences"],
              ...(checkNotRead !== null && { notRead: checkNotRead }),
            };
            const doneHow =
              joinLeft(tooLongNotice, t("agents.check.nothingLeft")) ??
              t("agents.check.nothingLeft");
            const doneWith =
              (checked?: AgentCheckedNote) =>
              (
                useSheets: string[] | undefined,
                sheetsNext: number | undefined,
                sheetNotes: readonly string[],
              ): AgentCheckTask => ({
                ...given,
                how: withSheetNotes(doneHow, sheetsNext, sheetNotes),
                ...(useSheets && useSheets.length > 0 && { sheets: useSheets }),
                ...(sheetsNext !== undefined && { sheetsNext }),
                ...(checked && { checked }),
              });
            if (grant?.kind === "check" && grant.reply) {
              return {
                result: packSheets([], doneWith(), false),
                count: 0,
                documentIds: [],
                ...(checkNotReadIds.length > 0 && { disclosedDocumentIds: checkNotReadIds }),
                effects,
                nothingLeft: true as const,
              };
            }
            // A Note checked already, in this chat or another: what the User asks is answered from its marks (#3465).
            const { note, listed, read, readsUnknown } = await checkedNote(mind.id);
            notStopped(hears);
            // Its marks come first: the sheets have what room the marks leave.
            const inParts = sheets && sheets.length > 0;
            const marksFirst = fitChecked(note, listed, (fitted) =>
              doneWith(fitted)(
                inParts ? [] : undefined,
                inParts ? Number.MAX_SAFE_INTEGER : undefined,
                inParts && sheetFraming && sheetFraming.length > 0
                  ? omittedSheetLines(buildSheetFramingPlan(sheetFraming, []))
                  : [],
              ),
            );
            return {
              result: packSheets([], doneWith(marksFirst.checked), false),
              count: 0,
              documentIds: read,
              ...(checkNotReadIds.length > 0 && { disclosedDocumentIds: checkNotReadIds }),
              ...(readsUnknown && { readsUnknown: true }),
              effects: [...effects, READ_DOCUMENTS],
              usageMeta: { mindId: mind.id, askedCheckHolds },
              nothingLeft: true as const,
            };
          };
          const share = shareOf(hears, mind.id, true);
          if (share) {
            for (const prev of tasksGiven) {
              const entry = share.tasks.get(prev);
              if (
                entry &&
                !entry.givenBack &&
                entry.lines.some(
                  (id) =>
                    share.held.get(id) === prev && !share.landed.has(id) && !share.refused.has(id),
                )
              ) {
                deps.giveBack(prev, share);
              }
            }
            heldTasks.delete(mind.id);
            const title = mindName(mind);
            const isConversation = grant?.kind === "conversation";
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
                checkNotRead,
              );
            };
            let sent: JudgingRules | undefined;
            const drawn = await drawShared(
              pairing,
              mind.id,
              share,
              input?.again === true,
              buildDrawn,
              (part) => drawnTask(mind, part, checkNotRead),
              (holds) => {
                const rules = howFor(
                  mind.id,
                  {
                    given: !isConversation,
                    folderId: mind.folderId,
                    ...holds,
                    notRead: checkNotRead !== null,
                  },
                  afterAlone ? "afterAlone" : "call",
                );
                sent = rules.sent;
                return rules.how;
              },
              true,
              shareTask,
              isConversation
                ? {
                    scopeMindId,
                    runKey: checkRunKey,
                    handed: false,
                    afterAlone,
                    numbering: hears?.checkNumbering?.(mind.id),
                  }
                : undefined,
            );
            notStopped(hears);
            if (!drawn.ok) throw notJudged(drawn.reason, mind);
            workOut.checks(pairing.id, mind.id);
            const { task, sentences, passages, sheets, framingSheets, sheetFraming } = drawn.value;
            if (drawn.value.waits) {
              return {
                result: {
                  ...buildDrawn({
                    task,
                    sentences,
                    ...(passages !== undefined && { passages }),
                    left: share.left,
                    how: drawn.value.how,
                    ...(drawn.value.facts !== undefined && { facts: drawn.value.facts }),
                  }),
                  more: t("agents.check.rulesAlone", {
                    call: callFor(isConversation && input?.again === true),
                  }),
                },
                count: 0,
                documentIds: [],
                ...(checkNotReadIds.length > 0 && { disclosedDocumentIds: checkNotReadIds }),
                effects,
                rules: { mindId: mind.id, sent, alone: true },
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
              return {
                result:
                  sentences.length > 0
                    ? packDrawn(mind.id, pairing.id, drawn.value, share.left, buildDrawn)
                    : { mindId: mind.id, title, task, sentences, how: t("agents.check.allGiven") },
                count: sentences.length,
                documentIds: [...new Set((passages ?? []).map((each) => each.documentId))],
                ...(sentences.length > 0 &&
                  checkNotReadIds.length > 0 && { disclosedDocumentIds: checkNotReadIds }),
                effects: isConversation ? effects : [...effects, READ_DOCUMENTS],
                rules: { mindId: mind.id, sent },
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
            const nothingLeft = await nothingLeftOf(
              task,
              clipLabel(title),
              sheets,
              sheetFraming,
              tooLongNotice,
              (listed, build) => {
                if (!sheets || sheets.length === 0) return build(undefined, undefined, []);
                const priorities = prioritySheetsFor(listed);
                const orderedFraming = orderFramingSheets(framingSheets ?? sheets, priorities);
                const plan =
                  sheetFraming && sheetFraming.length > 0
                    ? buildSheetFramingPlan(sheetFraming, priorities)
                    : undefined;
                const sheetNotes = omittedSheetLines(plan);
                const packed = packWorkbookSheets({
                  sheets: [...sheets],
                  framingSheets: orderedFraming,
                  plan,
                  withoutFigures: rowsWithoutFiguresOf(sheetFraming),
                  from: undefined,
                  buildResult: (partSheets, sheetsNext) =>
                    build(partSheets, sheetsNext, sheetNotes),
                  maxTokens: bound.tokens,
                  maxBytes: bound.bytes,
                });
                return build(packed.sheets, packed.sheetsNext, sheetNotes);
              },
            );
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
            checkNotRead,
            runKey,
            afterAlone ? "afterAlone" : "call",
            goesOn ? check : (over ?? null),
            (page) => page,
          );
          if (next.kind === "page" || next.kind === "alone") {
            return {
              result: next.result,
              count: next.kind === "page" ? next.count : 0,
              documentIds: [],
              ...(checkNotReadIds.length > 0 && { disclosedDocumentIds: checkNotReadIds }),
              rules: { mindId: mind.id, sent: next.sent, alone: next.kind === "alone" },
              usageMeta: {
                mindId: mind.id,
                askedCheckHolds,
              },
            };
          }
          if (next.kind === "waits") {
            throw new Error("Only a report's result leaves a page to the next call.");
          }
          return nothingLeftOf(
            next.task,
            next.title,
            next.sheets,
            next.sheetFraming,
            next.tooLongNotice,
            next.packSheets,
          );
        },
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
          const share = shareOf(hears, mind.id, false);
          if (grant?.kind === "conversation" && !share) throw notJudged("changed", mind);
          const task = text(input?.task, "task", 200);
          if (!Array.isArray(input?.results) || input.results.length > MAX_REPORTED_SENTENCES) {
            throw new AgentRefusedError(
              "invalid",
              t("agents.check.results", { max: MAX_REPORTED_SENTENCES }),
            );
          }
          const reach = reachOf(pairing);
          const inScope = reach.documentIds;
          const worked = new Set<string>();
          const workings: { n: number; problem: string }[] = [];
          type ReportCiteOutcome =
            | { kind: "found"; citation: Citation }
            | { kind: "changed"; document: string | null; documentId: string | null }
            | { kind: "unknown" }
            | { kind: "not-found" };
          const resolvedCites = new Map<string, ReportCiteOutcome>();
          const resolveReportCite = (given: string): ReportCiteOutcome => {
            const trimmed = given.trim();
            const sentence = parseSentenceHandle(trimmed);
            if (sentence) {
              const cached = resolvedCites.get(trimmed);
              if (cached) return cached;
              const resolved = resolveLiveSentenceHandle(pairing, inScope, sentence);
              const outcome: ReportCiteOutcome =
                resolved.status === "found" && resolved.citation
                  ? { kind: "found", citation: resolved.citation }
                  : resolved.status === "changed"
                    ? {
                        kind: "changed",
                        document: resolved.document,
                        documentId: resolved.documentId,
                      }
                    : resolved.status === "not-found" || resolved.status === "cant-check"
                      ? { kind: "not-found" }
                      : { kind: "unknown" };
              resolvedCites.set(trimmed, outcome);
              return outcome;
            }
            const token = [...given.matchAll(CITATION_TOKEN)][0]?.[1] ?? trimmed;
            const cached = resolvedCites.get(token);
            if (cached) return cached;
            const kept = deps.citations.find(pairing.id, token);
            let outcome: ReportCiteOutcome;
            if (!kept) {
              outcome = { kind: "unknown" };
            } else if (!usable(inScope, kept.documentId) || deps.notCited(kept.passageId)) {
              outcome = { kind: "not-found" };
            } else {
              const found = foundNow(kept, recheckKept(kept));
              outcome = found ? { kind: "found", citation: found } : { kind: "not-found" };
            }
            resolvedCites.set(token, outcome);
            return outcome;
          };
          const citationOfToken = (given: string): Citation | null => {
            const outcome = resolveReportCite(given);
            return outcome.kind === "found" ? outcome.citation : null;
          };
          const rowsApply: Record<string, unknown> | undefined = isRecord(input.rows)
            ? input.rows
            : undefined;
          const changedDocsByN = new Map<number, string[]>();
          const judged = input.results.flatMap((each: unknown): JudgedSentence[] => {
            if (!isRecord(each) || typeof each.n !== "number" || !Number.isInteger(each.n))
              return [];
            const verdict = OWN_VERDICTS[each.verdict as OwnVerdict];
            if (verdict === undefined) return [];
            const rawStrings = (given: unknown): string[] =>
              (Array.isArray(given) ? given : []).filter(
                (cite): cite is string => typeof cite === "string" && cite.trim() !== "",
              );
            const rawOtherwise = rawStrings(each.otherwise);
            const rawNamed = rawStrings(each.cites);
            const otherwiseOutcomes = rawOtherwise.map(resolveReportCite);
            const namedOutcomes = rawNamed.map(resolveReportCite);
            const otherwise = otherwiseOutcomes.flatMap((item) =>
              item.kind === "found" ? [item.citation] : [],
            );
            const named = namedOutcomes.flatMap((item) =>
              item.kind === "found" ? [item.citation] : [],
            );
            const cited = [...named, ...otherwise.filter((citation) => !named.includes(citation))];
            const change = givenChange(each.change);
            const workingOutcomes =
              isRecord(each.working) && Array.isArray(each.working.inputs)
                ? each.working.inputs.flatMap((entry) => {
                    if (
                      !isRecord(entry) ||
                      typeof entry.cite !== "string" ||
                      entry.cite.trim() === ""
                    ) {
                      return [];
                    }
                    const trimmed = entry.cite.trim();
                    return parseSentenceHandle(trimmed) !== null
                      ? [resolveReportCite(trimmed)]
                      : [];
                  })
                : [];
            const working = isRecord(each.working)
              ? workedFrom(each.working, citationOfToken, cited)
              : undefined;
            const run = working
              ? working.ok
                ? working.worked
                : null
              : typeof each.run === "string" && each.run.trim() !== ""
                ? workOut.confirmed(each.run, pairing.id, mind.id, reach, cited)
                : undefined;
            if (run?.ok) for (const id of run.backing.documentIds) worked.add(id);
            const outcomes = [...namedOutcomes, ...otherwiseOutcomes];
            const unresolvedFrom = (list: readonly ReportCiteOutcome[]) => {
              const changedDocs = [
                ...new Set(
                  list.flatMap((item) =>
                    item.kind === "changed" && item.document ? [item.document] : [],
                  ),
                ),
              ];
              if (list.some((item) => item.kind === "changed")) {
                return { problem: "changed-cite" as const, changedDocs };
              }
              if (list.some((item) => item.kind === "unknown")) {
                return { problem: "unknown-cite" as const, changedDocs };
              }
              return null;
            };
            const runCiteProblem =
              (verdict === "supported" || verdict === "contradicted") &&
              run &&
              !run.ok &&
              run.reason === "number-not-worked-out"
                ? unresolvedFrom(outcomes)
                : null;
            const workingCiteProblem =
              (verdict === "supported" || verdict === "contradicted") && working && !working.ok
                ? unresolvedFrom(workingOutcomes)
                : null;
            if (working && !working.ok && !workingCiteProblem) {
              workings.push({ n: each.n, problem: working.problem });
            }
            // The run's report named it too; told here beside the sentence, the agent can cite its quote.
            if (
              run &&
              !run.ok &&
              run.reason === "number-not-worked-out" &&
              run.detail &&
              !runCiteProblem
            ) {
              workings.push({
                n: each.n,
                problem: `the run's code writes ${run.detail} itself, and no quote cited with this sentence gives it: cite the quote that states it with the sentence, or work the figure out without it`,
              });
            }
            let evidenceProblem: JudgedSentence["evidenceProblem"];
            if (runCiteProblem ?? workingCiteProblem) {
              const foundProblem = runCiteProblem ?? workingCiteProblem;
              if (foundProblem) {
                evidenceProblem = foundProblem.problem;
                if (foundProblem.changedDocs.length > 0) {
                  changedDocsByN.set(each.n, foundProblem.changedDocs);
                }
              }
            } else if (
              (verdict === "supported" || verdict === "contradicted") &&
              cited.length === 0 &&
              run === undefined
            ) {
              if (outcomes.length === 0) {
                evidenceProblem = "no-cite";
              } else if (!outcomes.some((item) => item.kind === "not-found")) {
                const foundProblem = unresolvedFrom(outcomes);
                if (foundProblem) {
                  evidenceProblem = foundProblem.problem;
                  if (foundProblem.changedDocs.length > 0) {
                    changedDocsByN.set(each.n, foundProblem.changedDocs);
                  }
                }
              }
            }
            return [
              {
                n: each.n,
                verdict,
                evidence: cited,
                ...(run !== undefined && { worked: run }),
                ...(evidenceProblem !== undefined && { evidenceProblem }),
                explanation:
                  typeof each.explanation === "string" && each.explanation.trim() !== ""
                    ? clip(each.explanation.trim(), EXPLANATION_CHARS)
                    : null,
                otherwise,
                change,
                ...(rowsApply && { rowsApply }),
              },
            ];
          });
          if (share) {
            inItsTask(
              share,
              task,
              judged.map((each) => each.n),
            );
          }
          const scopeMindId =
            grant?.kind === "check" && grant.reply ? grant.reply.scopeMindId : mind.id;
          // A report that can land no verdict, as on the task of a Note with nothing left, has no
          // sheets to read first (#3974).
          const landsNone = judged.length === 0 || task === NOTHING_LEFT_TASK;
          const pendingSheets = landsNone
            ? undefined
            : sheetDelivery.forTask(connection, task, pairing.id);
          if (pendingSheets?.stale) {
            if (share) {
              deps.giveBack(task, share);
              if (heldTasks.get(mind.id) === task) heldTasks.delete(mind.id);
            }
            throw notJudged("changed", mind);
          }
          if (!landsNone && !pendingSheets && sheetDelivery.isWorkbookTask(task)) {
            const blocked: AgentReported = {
              mindId: mind.id,
              title: mindName(mind),
              marked: 0,
              unconfirmed: [],
              unreported: judged.map((each) => each.n),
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
            );
            if (!live.ok) throw notJudged(live.reason, mind);
            if (live.value.sheets.length > 0) throw notJudged("changed", mind);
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
                title: mindName(mind),
                marked: 0,
                unconfirmed: [],
                unreported: judged.map((each) => each.n),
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
          const reportDocIds = [
            ...[...resolvedCites.values()].flatMap((each) =>
              each.kind === "found" ? [each.citation.documentId] : [],
            ),
            ...worked,
          ];
          const changedDocIds = [...resolvedCites.values()].flatMap((each) =>
            each.kind === "changed" && each.documentId ? [each.documentId] : [],
          );
          // Rule 1 (#4050): an exact read list exists only where IncarnaMind started the session
          // (a sealed check run or a Note's conversation); standing connections are always unknown.
          let reportedReadIds: string[] | null;
          if (!grant) {
            reportedReadIds = null;
          } else if (grant.kind === "check") {
            reportedReadIds = sessionReadsKnown
              ? [
                  ...new Set(
                    [...sessionReadIds, ...reportDocIds, ...changedDocIds].filter(
                      (id) => id !== "" && !isLibraryDocumentId(id),
                    ),
                  ),
                ]
              : null;
          } else {
            const convReads = grant.sessionReads?.() ?? null;
            reportedReadIds =
              convReads === null
                ? null
                : [
                    ...new Set(
                      [...convReads, ...reportDocIds, ...changedDocIds].filter(
                        (id) => id !== "" && !isLibraryDocumentId(id),
                      ),
                    ),
                  ];
          }
          const held =
            share || grant?.kind === "conversation"
              ? undefined
              : deps.checkRuns.direct.get(directKey(pairing.id, mind.id));
          // The task's check: this one, or one it came after. A report of an earlier one lands in
          // it but never carries it on in place of this one, which would end on its verdicts.
          const checks = held ? [held, ...held.before] : [];
          const holder = checks.find((each) => each.tasks.has(task));
          const byNumber = holder?.tasks.get(task);
          const givenAt = holder?.givenAt.get(task);
          // A result never replaces one that a check of every sentence again begun after this page
          // was given landed for the same sentence, while that result stands: the User asked for
          // every sentence again since (#3948).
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
            againLanded.length > 0
              ? sentencesNow(pairing, mind.id, true, scopeMindId, reportRunKey)
              : null;
          const toJudge = inNote
            ? (sentencesNow(pairing, mind.id, false, scopeMindId, reportRunKey)?.sentences ?? null)
            : null;
          const now = inNote ? resultsNow(inNote) : null;
          const passHolds = new Set(
            againLanded.flatMap(({ n, id, pass }) =>
              now && toJudge && standsAmong(now, toJudge, pass.landed)(id) ? [n] : [],
            ),
          );
          // A task none of the checks of this Note by this AI kept gave is refused as unknown,
          // even one the core still holds: a later check may hold a result for its sentences.
          const landed: Judged<LandedCheck> =
            held && !holder
              ? { ok: false, reason: "unknown-task" }
              : deps.landJudged(
                  mind.id,
                  inScope,
                  pairing.name,
                  task,
                  passHolds.size > 0 ? judged.filter((each) => !passHolds.has(each.n)) : judged,
                  libraryVersionOf(pairing, scopeMindId),
                  share,
                  reportRunKey,
                  reportedReadIds,
                );
          // A report on sentences that changed since is refused, and the ask stands, as the refusal
          // tells the agent to take them again: the User may go on writing while their AI checks.
          if (!landed.ok) {
            if (share && (landed.reason === "changed" || landed.reason === "unknown-task")) {
              deps.giveBack(task, share);
              if (heldTasks.get(mind.id) === task) heldTasks.delete(mind.id);
            }
            throw notJudged(landed.reason, mind);
          }
          deps.askedChecks.clearReportRefusals(pairing.id, targetId, reportRunKey);
          const {
            marked,
            unconfirmed,
            unreported,
            unknown,
            changed,
            unknownCites = [],
            changedCites = [],
            changesNotKept,
            explainIn,
            evidenceUnkept,
            left,
            results,
            rowsNotGiven = [],
            rowsNotListed = [],
            rowsNotAnswered = [],
            rowExample,
          } = landed.value;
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
              const result = each.verdict === "nothing-to-check" ? null : results.get(id);
              if (result !== undefined) holder.landed.set(id, result);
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
              if (left) {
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
            if (left) return left.pending();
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
          const evidenceLines = evidenceUnkept.flatMap(({ n, cite, ended, text }) => {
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
          const changedOf = (ns: readonly number[]) =>
            ns.map((n) => ({ n, documents: changedDocsByN.get(n) ?? [] }));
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
            ...(sayAgain ? citeLines(changedOf(changedCites), unknownCites) : []),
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
          const title = mindName(mind);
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
          const { text: checkNotRead, ids: checkNotReadIds } = notReadOfCheck(pairing, mind);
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
                part.sheetsNext !== undefined
                  ? t("agents.check.sheetsMore", { from: part.sheetsNext })
                  : undefined,
                ...(part.sheetNotes ?? []),
              ) ?? null,
            task: part.task,
            ...(part.how !== undefined && { how: part.how }),
            ...(part.frames && part.frames.length > 0 && { frames: part.frames }),
            sentences: part.sentences,
            ...(part.passages !== undefined && { passages: part.passages }),
            left: part.left,
            ...(part.sheets && part.sheets.length > 0 && { sheets: part.sheets }),
            ...(part.sheetsNext !== undefined && { sheetsNext: part.sheetsNext }),
            ...(checkNotRead !== null && { notRead: checkNotRead }),
          });
          let sent: JudgingRules | undefined;
          // Only the task held now draws more, not a report again on an earlier one (#3946).
          // Marks already landed: a search failure while drawing the next batch must never turn
          // this report into a refusal or count toward the repeat rule (#3961).
          let more: Awaited<ReturnType<typeof drawShared>> | null = null;
          let drawError: string | null = null;
          if (share && task === heldTasks.get(mind.id) && (!isConversation || !asksFirst)) {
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
            try {
              more = await drawShared(
                pairing,
                mind.id,
                share,
                false,
                withDraw,
                (part) => drawnTask(mind, part, checkNotRead),
                (holds) => {
                  const rules = howFor(
                    mind.id,
                    {
                      given: !isConversation,
                      folderId: mind.folderId,
                      ...holds,
                      notRead: checkNotRead !== null,
                    },
                    "handed",
                  );
                  sent = rules.sent;
                  return rules.how;
                },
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
                      redo: shareRedo,
                      numbering: hears?.checkNumbering?.(mind.id),
                    }
                  : undefined,
              );
            } catch (error) {
              if (error instanceof StoppedCall) throw error;
              if (error instanceof AgentRefusedError) {
                drawError = error.message;
              } else {
                deps.reportError(error);
                drawError = t("agents.check.nextDrawFailed");
              }
            }
          }
          let page: DirectPage<AgentReported> | null = null;
          if (!share && !isConversation && !asksFirst && morePending && !againUntracked) {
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
                checkNotRead,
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
              if (error instanceof AgentRefusedError) {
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
            drawError ?? (more !== null && !more.ok ? notJudged(more.reason, mind).message : null);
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
          const checkEnds = isConversation
            ? !asksFirst && ended
            : !again && changed.length === 0 && explainIn === null && ended;
          let finalizedUnkept = 0;
          if (checkEnds) {
            const unkept =
              grant?.kind === "check"
                ? 0
                : (deps.finalizeUnkept?.(mind.id, share, reportRunKey) ?? 0);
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
          const record =
            checkEnds && task !== NOTHING_LEFT_TASK && grant?.kind !== "check"
              ? (await reachedRecord(mind.id)).record
              : undefined;
          const end = record && checkEnd(record);
          // A model that lost its context told the User its earlier pages' results were in doubt, from
          // the last result alone, which its reply is written after (#3948).
          const pagesGiven = share
            ? [...share.tasks.values()].filter((entry) => entry.numbers.length > 0).length
            : [...(held?.tasks.values() ?? [])].filter((numbers) => numbers.size > 0).length;
          const standsLine = pagesGiven > 1 ? [t("agents.check.countedStands")] : [];
          // What the User checked against Documents this AI can't read counts as not checked here,
          // though their page shows its result (#3465): the line says so, so no count is contradicted.
          const unseen = record ? record.sentences.filter(beyondReach).length : 0;
          const countedLine =
            unseen === 0
              ? t("agents.check.counted")
              : t(
                  unseen === 1
                    ? "agents.check.countedUnseen.one"
                    : "agents.check.countedUnseen.other",
                  { count: unseen },
                );
          notStopped(hears);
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
          const result = end
            ? reportOf([...after, countedLine, ...standsLine], end)
            : next && share
              ? packDrawn(mind.id, pairing.id, next, share.left, withDraw)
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
          const reportDisclosed = [...changedDocIds, ...(next || shown ? checkNotReadIds : [])];
          return {
            result,
            rules: { mindId: mind.id, sent: given },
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
            checkReport: {
              mindId: mind.id,
              verdicts: [
                ...(landed.value.verdicts ?? []),
                ...(more?.ok ? (more.value.tooLongVerdicts ?? []) : []),
              ],
              finished: grant?.kind !== "check" && checkEnds,
              unkept: finalizedUnkept,
            },
            usageMeta: { mindId: mind.id, askedCheckHolds },
          };
        },
      );
      return call("report_check", known ? mindName(known) : "", effects, run);
    },

    runAnalysis(input, signal) {
      const runId = typeof input?.runId === "string" ? input.runId.trim() : "";
      const title = typeof input?.title === "string" ? input.title : runId;
      const effects: Effect[] =
        runId !== ""
          ? [READ_DOCUMENTS]
          : [READ_DOCUMENTS, { action: "execute", scope: { kind: "sandbox" } }];
      const pageReport = (id: string, full: string, offset: number): AgentAnalysed => {
        const start = Math.min(full.length, offset);
        const tail = full.length - start;
        const endFor = (chars: number) => {
          const raw = Math.min(full.length, start + chars);
          if (raw >= full.length) return full.length;
          const nl = full.lastIndexOf("\n", raw);
          const snapped = nl > start + Math.floor(chars * 0.75) ? nl + 1 : raw;
          const code = full.charCodeAt(snapped - 1);
          return snapped > start + 1 && code >= 0xd800 && code <= 0xdbff ? snapped - 1 : snapped;
        };
        return fitWhile(tail, (chars): AgentAnalysed => {
          const end = endFor(chars);
          const more = full.length - end;
          return {
            id,
            report: full.slice(start, end),
            offset: start,
            nextOffset: more > 0 ? end : null,
            ...(more > 0 && {
              left: t("agents.analysis.left", {
                count: more,
                total: full.length,
                runId: id,
                offset: end,
              }),
            }),
          };
        }).result;
      };
      return call("run_analysis", title, effects, async (pairing) => {
        if (runId !== "") {
          const offset = whole(input?.offset, "offset", 0, Number.MAX_SAFE_INTEGER, 0);
          const stored = workOut.reportOf(runId, pairing.id, reachOf(pairing));
          if (!stored) throw new NotReachedError(t("agents.analysis.runNotFound"));
          return {
            result: pageReport(runId, stored.report, offset),
            count: 1,
            documentIds: [...stored.documentIds],
          };
        }
        if (!pythonRuns(deps.analysisRuntime)) {
          throw new AgentRefusedError("no-python", t("agents.problem.no-python"));
        }
        if (pairing.folderIds.length === 0) {
          throw new AgentRefusedError("no-folders", t("agents.problem.no-folders"));
        }
        const given = isRecord(input) ? input : {};
        const done = await workOut.analyse(
          given,
          workFor(pairing),
          signal ?? new AbortController().signal,
        );
        // Worked out from what it read: none of it is given once the agent no longer reaches that.
        stillReaching(done.documentIds);
        const analysisReadMeta = {
          ...(done.codeReads && done.codeReads.length > 0 && { reads: done.codeReads }),
          ...(done.touchedDocuments && { touchedDocuments: true }),
        };
        if (resultFits(done.result)) {
          return { ...done, ...analysisReadMeta, count: done.result.id === null ? 0 : 1 };
        }
        const result: AgentAnalysed =
          done.result.id !== null
            ? pageReport(done.result.id, done.result.report, 0)
            : fitWhile(
                done.result.report.length,
                (chars): AgentAnalysed => ({
                  id: null,
                  report: `${safeSlice(done.result.report, chars)}…`,
                  left: t("agents.analysis.clipped", {
                    count: Math.max(1, done.result.report.length - chars),
                  }),
                }),
              ).result;
        return { ...done, ...analysisReadMeta, result, count: result.id === null ? 0 : 1 };
      });
    },

    publishCanvas: async (input) => fitResult(tellCanvas(await canvasTools.publishCanvas(input))),
    readCanvas: async (input) => fitResult(await canvasTools.readCanvas(input)),
    updateCanvas: async (input) => fitResult(tellCanvas(await canvasTools.updateCanvas(input))),
    async handOverFile(input) {
      const handed = await handedFileTool.handOverFile(input);
      if (handed.mindId !== null) opened({ kind: "mind", mindId: handed.mindId });
      return fitResult(handed);
    },
    async saveAsWord(input) {
      const saved = await wordFileTool.saveAsWord(input);
      if (saved.mindId !== null) opened({ kind: "mind", mindId: saved.mindId });
      const result = tellCitations(
        { kind: "word", mindId: saved.mindId },
        saved.citations,
        saved.refused,
        (told, refused) => ({ ...saved, ...told, refused }),
        saved.left,
      );
      if (resultFits(result)) return result;
      const claimsFitted = fitWhile(result.claims.length, (kept) => {
        const omitted = result.claims.length - kept;
        const claimsLeft =
          omitted > 0
            ? saved.mindId !== null
              ? t(omitted === 1 ? "agents.handOver.left.one" : "agents.handOver.left.other", {
                  count: omitted,
                  mindId: saved.mindId,
                })
              : t(
                  omitted === 1
                    ? "agents.handOver.leftNoNote.one"
                    : "agents.handOver.leftNoNote.other",
                  { count: omitted },
                )
            : undefined;
        const left = joinLeft(result.left, claimsLeft);
        return {
          ...result,
          claims: result.claims.slice(0, kept),
          ...(left !== undefined && { left }),
        };
      }).result;
      return fitResult(claimsFitted);
    },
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
        (named.open.length > 0 ||
          named.folders.length > 0 ||
          named.documents.length > 0 ||
          named.organize !== undefined);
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
        if (looking !== null && req.mindId === null && !first && req.named?.organize !== "loose") {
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
        const rawTitle =
          req.mindId !== null
            ? titleOf(req.mindId)
            : req.named?.organize
              ? req.title
              : (looking?.open[0]?.name ?? "");
        return rawTitle.length > MAX_SHOWN_NAME ||
          !resultFits({ mindId: req.mindId, title: rawTitle, request: "" })
          ? fitWhile(Math.min(rawTitle.length, MAX_SHOWN_NAME), (chars) => ({
              mindId: req.mindId,
              title: chars < rawTitle.length ? `${safeSlice(rawTitle, chars)}…` : rawTitle,
              request: "",
            })).result.title
          : rawTitle;
      };
      const redactFixText = (
        req: KeptRequest,
        pairing: AdmittedPairing,
        raw: string,
      ): { text: string; remaining: RequestFixQuote[] } => {
        const entries = req.named?.fixQuotes;
        if (!entries || entries.length === 0 || req.mindId === null || !deps.allowFixQuote) {
          return { text: raw, remaining: entries ?? [] };
        }
        const sorted = [...entries].sort((a, b) => a.start - b.start);
        let out = "";
        let cursor = 0;
        let removed = 0;
        const remaining: RequestFixQuote[] = [];
        for (const entry of sorted) {
          const start = Math.max(cursor, Math.min(raw.length, entry.start));
          const end = Math.max(start, Math.min(raw.length, entry.end));
          if (end <= start) continue;
          if (deps.allowFixQuote(pairing.id, req.mindId, entry.sentence)) {
            out += raw.slice(cursor, end);
            remaining.push({
              start: start - removed,
              end: end - removed,
              sentence: entry.sentence,
            });
          } else {
            out += raw.slice(cursor, start);
            removed += end - start;
          }
          cursor = end;
        }
        out += raw.slice(cursor);
        return { text: out, remaining };
      };
      const redactFixSlice = (
        req: KeptRequest,
        pairing: AdmittedPairing,
        raw: string,
        sliceStart: number,
        sliceEnd: number,
      ): string => {
        const entries = req.named?.fixQuotes;
        if (!entries || entries.length === 0 || req.mindId === null || !deps.allowFixQuote) {
          return raw.slice(sliceStart, sliceEnd);
        }
        const denied = entries
          .filter(
            (entry) =>
              entry.end > sliceStart &&
              entry.start < sliceEnd &&
              !deps.allowFixQuote?.(pairing.id, req.mindId ?? "", entry.sentence),
          )
          .sort((a, b) => a.start - b.start);
        if (denied.length === 0) return raw.slice(sliceStart, sliceEnd);
        let out = "";
        let cursor = sliceStart;
        for (const entry of denied) {
          const start = Math.max(cursor, entry.start);
          const end = Math.min(sliceEnd, entry.end);
          if (start > cursor) out += raw.slice(cursor, start);
          if (end > cursor) cursor = end;
        }
        if (cursor < sliceEnd) out += raw.slice(cursor, sliceEnd);
        return out;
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
          const rulesOnlyPaged =
            paged.rules !== undefined &&
            paged.inst === undefined &&
            paged.open === undefined &&
            paged.scope === undefined &&
            paged.sel === undefined &&
            (stored.named?.fixQuotes?.length ?? 0) > 0;
          const sliceTail = (chars: number): string => {
            if (rulesOnlyPaged && paged.rules) {
              const rawStart = paged.rules[0] + rel;
              return redactFixSlice(stored, pairing, stored.text, rawStart, rawStart + chars);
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
        const organized =
          looking && chosen.named?.organize
            ? sortingRequest(pairing, chosen.named.organize, looking)
            : null;
        const { openItems, scopeItems } =
          !organized && looking ? lookingParts(looking, t) : { openItems: [], scopeItems: [] };
        const selStart =
          !organized && chosen.named?.selectionStart !== undefined
            ? Math.min(chosen.text.length, chosen.named.selectionStart)
            : null;
        const instStart =
          !organized && chosen.named?.instructionStart !== undefined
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
          !organized && instStart === null && selStart === null
            ? redactFixText(chosen, pairing, chosen.text)
            : null;
        if (organized) {
          rules = organized.text;
        } else if (instStart !== null) {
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
          fixRedacted !== null && chosen.named
            ? (() => {
                const { fixQuotes: _dropped, ...restNamed } = chosen.named;
                return {
                  ...restNamed,
                  ...(fixRedacted.remaining.length > 0 && { fixQuotes: fixRedacted.remaining }),
                };
              })()
            : chosen.named;
        if (resultFits(wholeResult)) {
          const read = deps.requests.markRead(
            chosen.id,
            fullRequest,
            fixRedacted !== null ? baseNamed : undefined,
          );
          if (!read) return none;
          askedFromIncarnaMind = true;
          requestedSorting = organized ? organized.target : null;
          return {
            result: wholeResult,
            count: 1,
            documentIds: [],
            ...requestDisclosures(chosen, looking),
            requestId: read.id,
            summary: title,
            usageMeta: {
              ...(askedCheckHolds && { askedCheckHolds: true }),
              fixAskMindId,
            },
          };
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
        const read = deps.requests.markRead(chosen.id, fullRequest, updatedNamed);
        if (!read) return none;
        askedFromIncarnaMind = true;
        requestedSorting = organized ? organized.target : null;
        return {
          result,
          count: 1,
          documentIds: [],
          ...requestDisclosures(chosen, looking),
          requestId: read.id,
          summary: title,
          usageMeta: {
            ...(askedCheckHolds && { askedCheckHolds: true }),
            fixAskMindId,
          },
        };
      });
    },
  };
}

/** Notes as `list_minds` lists them: the latest changed first. */
const newestFirst = (minds: readonly Mind[]): Mind[] =>
  [...minds].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

/** A Note's name as the User's line may give it: without its quotation marks or case. */
const comparableName = (name: string) =>
  name
    .normalize("NFC")
    .trim()
    .replace(/^["“”'‘’「」『』]+|["“”'‘’「」『』]+$/gu, "")
    .trim()
    .toLocaleLowerCase();
