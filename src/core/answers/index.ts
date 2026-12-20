/**
 * Answering during a live call and filling a Meeting's notes: the core builds
 * the Question context, has the Answer engine stream an Answer, and writes it
 * as it arrives into its conversation (../conversations, ADR-0017) or its
 * Meeting fill, pushing the Answer event stream for UI state and evaluation.
 *
 * A Question in a conversation reads the Mind it was asked from (#544), as
 * it is when the Answer is written (./context, `readMind`); the Answer records
 * which Mind it read, and its version.
 *
 * Everything here depends on the `AnswerEngine` port, not on the AI SDK.
 */

import { randomUUID } from "node:crypto";
import type * as Y from "yjs";
import { asGenerated } from "../../shared/aiText";
import { markersIn, withCalculatedFigures } from "../../shared/answerBlocks";
import { ANSWER_CHECKING_LIMIT } from "../../shared/answerChecking";
import { citationNode, withCitations } from "../../shared/blockJson";
import { placeCitationsInBlocks } from "../../shared/citationStop";
import type { LiveDocument } from "../../shared/citations";
import { type CitedSentence, citedSentences } from "../../shared/citedSentences";
import { withFigures } from "../../shared/figureMarkers";
import { readFigures } from "../../shared/figures";
import { helpLayout, helpReplyRead } from "../../shared/helpReplyRead";
import { translate } from "../../shared/i18n";
import { type CallHelpKind, HELP_SHAPE, type MeetingHelpKind } from "../../shared/meetingHelp";
import { missingNumberWords, withMissingNumbers } from "../../shared/missingNumbers";
import { decisionsOn, waitingChanges } from "../../shared/proposals";
import { moneyOf } from "../../shared/readBudget";
import { folderScope, hasSearchScope, NO_SCOPE } from "../../shared/searchScope";
import { comparableSentence } from "../../shared/sentences";
import { normaliseText } from "../../shared/text";
import {
  ANSWER_BLOCK,
  type AnswerAttributes,
  type AnswerPhase,
  type AnswerPlace,
  type AnswerSteps,
  type AnswerToolCall,
  type AnswerUsage,
  type AskResult,
  BLOCK_ID_ATTRIBUTE,
  type ChatModelChoice,
  type ChatReadiness,
  type CitationSupport,
  type ConversationAnswer,
  type ConversationAskResult,
  type ConversationQuestion,
  type CoreEventName,
  type CoreEvents,
  type MarkedCitation,
  type MarkedFigure,
  type MindFocus,
  type Money,
  type ProviderError,
  type QuoteRetry,
  type RunEstimate,
  type SearchScope,
  type ThirdPartyReason,
  type ThirdPartySource,
  type UncalculatedFigure,
  type UncitedCheck,
  type UnreadFile,
  type FigureRetry,
} from "../api";
import type {
  AddedTurn,
  AnswerRead,
  AnswerWrite,
  QuestionInput,
  RetryOrigin,
  Turn,
} from "../conversations";
import type { WindowedPassage } from "../documents/search";
import { ChatNotReadyError, InvalidInputError, isRecord } from "../errors";
import type { createEventHub } from "../events";
import type { Language } from "../language";
import type { MindContent } from "../mindContent";
import {
  givesStructuredOutput,
  calculates as offersCalculate,
  readsImages,
} from "../providers/capabilities";
import type { AnswerFlow } from "../providers/catalog/answerPaths";
import type { ThinkingKind } from "../providers/catalog/types";
import type { PreparedChatModel } from "../providers/chat";
import { type GaveWay, refusedGoesTo } from "../providers/modelRefusal";
import { type ModelCallKind, ownRoom, withRoom } from "../providers/outputLimits";
import { classifyProviderError } from "../providers/providerErrors";
import { currentTask } from "../runs/current";
import type { RunStep, TokenUsage } from "../runs/engine";
import type { RepliesOut } from "../runs/replies";
import { pendingWaits, REPLY_WAIT_LIMIT_MS, waitingOnLimits } from "../runs/requestWait";
import { type PaceTimers, realTimers } from "../sources/pace";
import { inFlow } from "../timing/flows";
import { DOCUMENT_TOOLS, type ToolProviderKind } from "../tools";
import type { WorkWall } from "../workWall";
import { contentHash, type NodeJSON, textAttribute, topLevelBlocks } from "./blocks";
import { answerLanguage, whole } from "./calculations";
import type { ChangedScale } from "./changedScale";
import {
  type AnswerCheckInput,
  type JudgementCut,
  type JudgementStop,
  type SupportResult,
  type UncitedResult,
  type UncitedSentence,
  uncitedSentences,
} from "./checks/answerCheck";
import { waitLine } from "./checks/waitLine";
import {
  type AnswerDocuments,
  createCitationSession,
  documentNamedAmong,
  type QuoteInput,
  withoutDeadMarkers,
  withoutFootnoteDefinitions,
} from "./citations";
import {
  conversationContextOf,
  estimateTokens,
  MIND_TOKEN_LIMIT,
  type MindCut,
  type MindReading,
  type MindSection,
  QUESTION_CONTEXT_TOKEN_BUDGET,
  type QuestionContext,
  type RequestMind,
  readMind,
  withLineBefore,
} from "./context";
import {
  type ContextCitations,
  createContextCitations,
  withoutWrittenIds,
} from "./contextCitations";
import { blocksNeedDocuments, messagesNeedDocuments } from "./contextDocuments";
import {
  coverageInstructions,
  coverageOf,
  documentsAsked,
  namedCoverageOf,
  type SizedDocument,
} from "./coverage";
import {
  documentSkimBlock,
  documentTextBlock,
  givenUpFront,
  SMALL_SCOPE_DOCUMENTS,
  skimTokens,
  skimWithin,
  upFrontTokens,
} from "./documentText";
import type {
  AnswerEngine,
  AnswerSearchOptions,
  AnswerTools,
  CitationRecordInput,
  CiteOptions,
  DocumentLanguage,
  ToolSet,
} from "./engine";
import { type FoundForSentence, withFoundCitations } from "./foundCitations";
import { helpAskedLines } from "./helpCitations";
import { countingJudges } from "./judge";
import {
  type LiveTranscript,
  listenedTokens,
  newestWithin,
  readLiveTranscript,
  scopedScreens,
  withBeforeQuestion,
  withLiveTranscript,
  withTranscript,
} from "./liveTranscript";
import { markdownToBlocks } from "./markdown";
import { withFigureCitations } from "./markerPlacement";
import {
  anewInItsLanguage,
  FOUND_TOKEN_LIMIT,
  foundWithin,
  HELP_DOCUMENTS,
  helpOwnLines,
  LIVE_TEXT_BEHIND_NOTE,
  meetingHelpInstructions,
  withFound,
  withHelp,
} from "./meetingHelp";
import { createPlainCalculator } from "./plainCalculator";
import {
  answerInstructions,
  CALL_SCOPE_NOTE,
  CALL_TAGS,
  documentInstructions,
  LISTED_DOCUMENTS,
  type LibraryDocuments,
  type ListedDocuments,
  languageInstruction,
  meetingInstructions,
  stillReadingNote,
  unrecordedMarkersNote,
  withPassageNotes,
} from "./prompt";
import { quotedWordsIn, withoutQuotationMarks } from "./quotedWords";
import { withSharedScreenPicture } from "./sharedScreenPicture";
import { setAsideMarksInWords } from "./sheetRows";
import type { ChangeStates } from "./toolRecord";
import type { TurnCheck } from "./turnChecks";

export type { AnswerDocuments } from "./citations";
export { createAiSdkAnswerEngine } from "./engine";

/**
 * How often a streaming Answer is written: often enough to look live, seldom
 * enough not to store one update per token.
 */
const ANSWER_WRITE_INTERVAL_MS = 50;

/** The Tools an Answer calls to work a figure out: once it calls one, its later steps think harder (#3462). */
const WORKING_TOOLS: ReadonlySet<string> = new Set([DOCUMENT_TOOLS.calculate]);

type Outcome = { status: "done" | "stopped" } | { status: "failed"; error: ProviderError };

interface Generation {
  home: AnswerHome;
  /** The model writing it. */
  model: ChatModelChoice;
  /** Writes what has arrived with the final status, now. Later calls do nothing. */
  finish(outcome: Outcome): void;
  /** Written in the background: it doesn't hold background work back as an Answer does. */
  task: boolean;
}

/**
 * Where an Answer is written as it streams: into a conversation's rows
 * (ADR-0017), or a Meeting fill. `place` is what its events say.
 */
interface AnswerHome {
  place: AnswerPlace;
  /** Writes the Answer as it stands; false when it is gone (or its conversation is). */
  write(answer: WrittenAnswer, outcome?: Outcome): boolean;
}

/** An Answer as it stands, for its home to write. */
interface WrittenAnswer {
  /** What the model wrote: Markdown, with Citation markers, its footnote definitions left out. */
  markdown: string;
  /** Its Blocks, each marker a Citation node, its words AI text: the final ones once it has ended. */
  blocks(): NodeJSON[];
  /** Its Citations, in the order of their markers in the text: the final ones once it has ended. */
  citations(): MarkedCitation[];
  /** Its calculated figures, in the order of their markers in the text, each once. */
  figures(): MarkedFigure[];
  toolCalls: AnswerToolCall[];
  support: CitationSupport | null;
  /** Where the third-party text its Run had read came from (#78); null: none. */
  textOrigin: ThirdPartySource | null;
  /** The Mind it read, for an Answer in a conversation (#544); null: none. */
  read: AnswerRead | null;
  /** How it was reached: what an Answer in a conversation shows above its text (#391). */
  steps: AnswerSteps;
  /** The model writing it, where that isn't the one it was asked of: call help's own (#2526). */
  writtenBy: ChatModelChoice | null;
}

/** The Mind a Question in a conversation reads, as read when it was asked. */
interface MindToRead {
  mindId: string;
  reading: MindReading;
  /** The ids its Citations read with, which the Answer's `cite` takes (#1800). */
  ids: ContextCitations;
  /** What of it the Question context holds, before the model is known: at most `MIND_TOKEN_LIMIT` tokens. */
  section: MindSection;
}

/**
 * How much of a Mind a Question reads whole (#564): a quarter of a cloud
 * model's window, at most `MIND_TOKEN_LIMIT` tokens; for a model in Ollama, as
 * much as its own window holds once the rest of the request is in (see
 * ./window); the old Question context budget when the model's window isn't known.
 */
function mindLimit(prepared: PreparedChatModel): number {
  if (!prepared.window) return QUESTION_CONTEXT_TOKEN_BUDGET;
  if (prepared.provider.kind === "ollama") return MIND_TOKEN_LIMIT;
  return Math.min(MIND_TOKEN_LIMIT, Math.floor(prepared.window.tokens / 4));
}

/** What Answers need of conversations (see ../conversations). */
export interface AnswerConversations {
  /** An Answer as stored; null if it is gone. */
  answer(answerId: string): ConversationAnswer | null;
  /** Writes an ended Answer's Citations again while it still reads `text`; false if it doesn't. */
  writeCitations(
    answerId: string,
    text: string,
    citations: readonly MarkedCitation[],
    /** `text` with the markers of Citations the judgement added. */
    marked?: string,
    /** The sentences with no Citation the judgement marked (#3410). */
    uncited?: readonly UncitedCheck[],
  ): boolean;
  /**
   * Adds a Question, and its conversation with its first one, and its Answer, being
   * written, which reads `read`.
   */
  add(
    input: QuestionInput,
    answerModel: ChatModelChoice | null,
    read: AnswerRead | null,
    emit?: boolean,
    askedIn?: (conversationFolderId: string | null) => string,
    pressed?: MeetingHelpKind | null,
  ): AddedTurn;
  /** Emits a turn added with `emit: false`, once its Question can be asked. */
  publish(turn: Turn): void;
  /** Discards a turn added with `emit: false` when its Question can't be asked. */
  discard(added: AddedTurn): void;
  /** The Question of an Answer, to check its Citations again. */
  questionOf(input: unknown): {
    answerId: string;
    question: ConversationQuestion;
  };
  /**
   * Empties an Answer, where it is, to write it again, reading `read`; with `origin`, records it
   * on the Question in the same transaction.
   */
  restartAnswer(
    answerId: string,
    answerModel: ChatModelChoice | null,
    read: AnswerRead | null,
    emit?: boolean,
    origin?: RetryOrigin,
    pressed?: MeetingHelpKind | null,
  ): Turn;
  /** Writes an Answer as it stands; false when it is gone: its conversation was deleted. */
  writeAnswer(answerId: string, write: AnswerWrite): boolean;
}

/** Why a Question wasn't asked, before anything was kept or sent. */
type NotAsked = Extract<AskResult, { reason: "not-ready" }>;

/** A Meeting's notes as filled in (see `answerMeetingFill`). */
export interface CellAnswer {
  status: "done" | "stopped" | "failed";
  markdown: string;
  /** Its Blocks, each marker a Citation node, its words AI text (`GENERATED_MARK`). */
  blocks: NodeJSON[];
  citations: MarkedCitation[];
  /** An amount it writes at another scale than its Citations give it. */
  changedScale: ChangedScale | null;
  error: ProviderError | null;
}

const FIGURE_CITATIONS_FROM = 9000;

// With nothing to search, a model wrote what a Document says, uncited, into the User's Mind and
// blamed its Tools (#1359).
const NOTHING_TO_CITE =
  "That is why no Tool searches or cites Documents in this Answer; none failed, so never say a Tool is unavailable. Answer from the Note you read, the conversation and the request itself. When the request needs what a Document says (to quote, cite, summarise or compare it), write nothing into a Note and never state what a Document says: answer in one sentence, in the User's language, giving that reason.";

/** Tells the model its Question's Search scope holds no Documents, so it answers from what it has (#748). */
const EMPTY_SCOPE_NOTE = `The User limited this Question to a Search scope (Folders, Tags or Documents) that holds no Documents, so there is nothing to search. ${NOTHING_TO_CITE} The line under your Answer offers to search all their Documents instead.`;

const noDocumentsNote = (examples: boolean, library: number) =>
  `None of the User's own Documents can be searched yet${examples ? " (the examples IncarnaMind made aren't theirs)" : ""}, so there is nothing to search.${library > 0 ? ` The User's Library holds ${library} Document${library === 1 ? "" : "s"} in all: never say it holds fewer than ${library}.` : ""} ${NOTHING_TO_CITE} They can add Documents to the Library.`;

export interface AnswersOptions {
  content: MindContent;
  events: ReturnType<typeof createEventHub>;
  engine: AnswerEngine;
  /**
   * The name of a Mind a Question in a conversation can read: one that isn't
   * deleted, of a kind this version knows; null for any other.
   */
  readableMindName(mindId: string): string | null;
  /**
   * The live Transcript of the Meeting a Mind records now (#144), indexed up to now: its
   * Passages in reading order, none while it has no line, and whether it is behind; null when the
   * Mind's Meeting isn't recording.
   */
  liveTranscript(mindId: string, question: string): Promise<LiveTranscript | null>;
  /**
   * The help a Question in a conversation is, asked from a Mind whose Meeting records or is
   * paused: a button, whose name its text is, or "question", one the User typed in the call-help
   * panel (#2925), known by its id once it is kept. Null for any other Question.
   */
  meetingHelp?(
    mindId: string,
    question: Pick<ConversationQuestion, "text"> & Partial<Pick<ConversationQuestion, "id">>,
  ): CallHelpKind | null;
  /**
   * A Note's call (#3005): whether its Meeting records or is paused, and that Meeting's Transcript
   * Document, null until it has one. Null for a Note with no call; a voice memo is none.
   */
  noteCall?(mindId: string): { live: boolean; transcript: string | null } | null;
  /**
   * The Transcripts of every call but a Mind's own, which its help buttons never read (#3005);
   * with `mindId` null, every call's.
   */
  otherCallTranscripts?(mindId: string | null): readonly string[];
  /** See `CoreAdapters.helpFormJudged`. */
  helpFormJudged?(): boolean;
  /** See `CoreAdapters.quotesAsGiven`. */
  quotesAsGiven?(): boolean;
  /** See `CoreAdapters.callsUnmarked`. */
  callsUnmarked?(): boolean;
  providerExists(providerId: string): boolean;
  /**
   * An Answer's sentences with Citations, checked against what they cite (#2311):
   * each checked marker's result; null when none could be checked.
   */
  checkAnswer?(input: AnswerCheckInput): Promise<Map<number, SupportResult> | null>;
  /** What judging an Answer's sentences would cost, sending nothing; null when nothing is left. */
  estimateAnswerCheck?(input: Omit<AnswerCheckInput, "signal">): Promise<RunEstimate | null>;
  /** The default model, before its readiness is checked. */
  defaultModel(): ChatModelChoice | null;
  /** Whether this model reads pictures: one that can't is sent none (#1937). */
  readsImages?(choice: ChatModelChoice): boolean;
  /** Whether Questions can be asked with this model (the default one when undefined). */
  readiness(choice: ChatModelChoice | undefined): Promise<ChatReadiness>;
  /** The model, once the User has accepted its data flow (see `Core.prepareChatModel`). */
  prepareModel(
    choice: ChatModelChoice,
    thinking: "off" | "summary" | ThinkingKind,
    options?: { background?: boolean },
  ): Promise<PreparedChatModel>;
  /**
   * Whether the monthly cap can set aside replies of `outputTokens` on this model, for a Run whose
   * kind asks for more room than every call has; true with no cap or no price.
   */
  capHolds?(choice: ChatModelChoice, outputTokens: number): boolean;
  /** Where an Answer marks its provider while it is written (../runs/replies). */
  repliesOut?: RepliesOut;
  /** The clock a rate limit's wait is kept by; the real one when left out (#2944). */
  timers?: PaceTimers;
  /** Says that what `id` (an Answer) waits on a rate limit until (ms since the epoch), or no longer does (#2944). */
  waiting?(id: string, until: number | null): void;
  /**
   * The model call help answers on under `answers` (#2526), of the same provider; null:
   * `answers` itself.
   */
  helpModel?(answers: ChatModelChoice): ChatModelChoice | null;
  /**
   * `model`, call help's, gave way to `answers` for a press, on `error`: refused by its provider,
   * busy, or not prepared. Heard as the press goes to `answers`, whatever `answers` does next.
   */
  helpModelGaveWay?(
    model: ChatModelChoice,
    answers: ChatModelChoice,
    error: unknown,
    why: GaveWay | "not-prepared",
  ): void;
  /** `model`, call help's, was refused by its provider, and `answers` took the press instead. */
  helpModelRefused?(model: ChatModelChoice): void;
  /**
   * The model for the calls that don't write the Answer, asked to skip thinking:
   * the quick-tasks model for an Answer asked with `answers`, which may be
   * `answers` itself; with `own`, always `answers` itself, for the one call that stays with the
   * model that wrote the reply: a Meeting fill's ask for its reply's Citation records (#3099).
   */
  prepareQuickModel?(
    answers: ChatModelChoice,
    prepared: PreparedChatModel,
    own?: boolean,
    options?: { background?: boolean },
  ): Promise<PreparedChatModel["model"]>;
  /** Whether this model writes the Answer, then cites it, in the Tool loop, in this flow (#489). */
  writesThenCites?(prepared: PreparedChatModel, flow: AnswerFlow): boolean;
  /** Whether a call-help press on this model is answered in one reply, its records first (#3354). */
  answersInOneReply?(prepared: PreparedChatModel, flow: AnswerFlow): boolean;
  /** Searching the User's Documents, and what Citations point to. */
  documents: DocumentsForAnswers;
  /** What an Answer is written in when its Question has no language of its own. */
  interfaceLanguage(): Language;
  /**
   * With no Search scope, what an Answer asked from `mindId` searches: the examples until the User
   * has a Document of their own, then theirs and the examples `mindId` cites (#1942, #3083); an
   * example's Mind searches every Document, unless it is only the Note in focus (`focusOnly`,
   * #3487). Null: every Document.
   */
  unscopedDocuments?(mindId: string | null, focusOnly?: boolean): string[] | null;
  mindFolder(mindId: string): string | null;
  wall: Pick<
    WorkWall,
    | "resolveScope"
    | "scopeInsideWall"
    | "searchedScope"
    | "walledFolder"
    | "walledFolderId"
    | "walledDocuments"
  >;
  /** What an Answer says when its Question's Search scope has no Documents to search. */
  emptyScopeAnswer(): string;
  /**
   * The line a help button's Answer starts with while its Meeting's live text is behind (#1366),
   * in the User's language: that none of the call is written yet, or, with `lines`, that it rests
   * on the lines so far. With no line there is nothing to answer from, so it is the whole Answer
   * and the model isn't asked.
   */
  liveTextBehind(lines: boolean): string;
  /** The conversations Answers are written into. */
  conversations: AnswerConversations;
  /**
   * Hears whether any Answer is being written, each time that changes: from
   * when the first one starts until none is left. Background model work
   * gives way to Answers (see ../backgroundQueue).
   */
  onWritingChange?(writing: boolean): void;
  reportError(error: unknown): void;
}

/** The one Tool call that sums up an Answer's `calculate` calls: the figures it shows, and those it couldn't. */
const calculatedCall = (): AnswerToolCall => ({
  id: "calculated-figures",
  tool: DOCUMENT_TOOLS.calculate,
  source: "documents",
  input: {},
  status: "running",
  resultCount: 0,
});

/** Where a Tool-call card says a call's Tool comes from: its provider's kind, as Minds store it. */
const CARD_SOURCES: Record<ToolProviderKind, AnswerToolCall["source"]> = {
  documents: "documents",
  skills: "skill",
  connector: "connector",
  sources: "sources",
  web: "web",
  minds: "minds",
  analysis: "analysis",
  commands: "commands",
  asks: "asks",
};

/**
 * What the core gives Answers from Documents: `AnswerDocuments`, counting,
 * listing and searching only the Documents of a Search scope when given their
 * ids (null: every Document).
 */
export interface DocumentsForAnswers
  extends Pick<
    AnswerDocuments,
    "citationSource" | "pageTexts" | "documentDate" | "speakers" | "callOf"
  > {
  searchableCount(documentIds: readonly string[] | null): number;
  /** The Library's count as its page shows it: the examples' until the User has one, then theirs. */
  libraryCount(): number;
  /** Every live Document's names: what a Citation in the Question context names its Document by. */
  names(): readonly LiveDocument[];
  /**
   * How many Documents there are to search, and the names of the `limit` most recently added,
   * newest first; `webPages`: the saved web pages among them, by id, each named by its own title.
   */
  searchableNames(
    documentIds: readonly string[] | null,
    limit: number,
  ): ListedDocuments & { webPages: string[] };
  /** The Documents to search, the most text first. */
  searchableBySize(documentIds: readonly string[] | null): SizedDocument[];
  /** The User's highlights and notes among these Documents (null: every one) that hold the words (#327), as lines for the model. */
  highlightText(documentIds: readonly string[] | null, query: string): string;
  passage(passageId: string): WindowedPassage | null;
  /** The live Passages of a live Document at positions `from` to `to`, in reading order. */
  passagesBetween(documentId: string, from: number, to: number): WindowedPassage[];
  /** Live Passages covering pages `from` to `to`, or intersecting them when `overlapping`. */
  passagesCovering(
    documentId: string,
    from: number | null,
    to: number | null,
    overlapping?: boolean,
  ): WindowedPassage[];
  /** The languages the Documents to search are in, the most common first, with how many are in each. */
  searchableLanguages(documentIds: readonly string[] | null): DocumentLanguage[];
  /** The Documents among these (null: every Document) whose text couldn't be read, or some of it. */
  unread(documentIds: readonly string[] | null): UnreadFile[];
  /** The Documents among these (null: every Document) whose text is still being read: nothing a search finds is from them yet. */
  reading(documentIds: readonly string[] | null): { name: string }[];
  search(
    query: string,
    documentIds: readonly string[] | null,
    signal?: AbortSignal,
    options?: AnswerSearchOptions,
  ): Promise<WindowedPassage[]>;
}

/**
 * A Citation Check again judges: one not checked, except a call help press's Citation of another
 * call, which is never checked (#3005).
 */
const checkedAgain = (citation: MarkedCitation) =>
  citation.check === "not-checked" && citation.checkReason !== "other-call";

/** The Documents one Answer searches: those of its Question's Search scope, or all of them (null). */
function inScope(
  documents: DocumentsForAnswers,
  documentIds: readonly string[] | null,
): AnswerDocuments {
  return {
    searchableCount: () => documents.searchableCount(documentIds),
    search: (query, signal, within, options) =>
      documents.search(query, within ?? documentIds, signal, options),
    citationSource: (passageId) => documents.citationSource(passageId),
    pageTexts: (documentId, contentHash, from, to) =>
      documents.pageTexts(documentId, contentHash, from, to),
    documentDate: (documentId) => documents.documentDate(documentId),
    speakers: (documentId) => documents.speakers?.(documentId) ?? null,
    callOf: (documentId) => documents.callOf?.(documentId) ?? null,
    passage: (passageId) => documents.passage(passageId),
    passagesBetween: (documentId, from, to) => documents.passagesBetween(documentId, from, to),
    passagesCovering: (documentId, from, to, overlapping) =>
      documents.passagesCovering(documentId, from, to, overlapping),
    documentNamed: (name) => documentNamedAmong(documents.searchableBySize(documentIds), name),
    annotationText: (query, within) => documents.highlightText(within ?? documentIds, query),
  };
}

function parseId(value: unknown, what: string): string {
  if (typeof value !== "string" || value === "")
    throw new InvalidInputError(`${what} must be text.`);
  return value;
}

function setAttributes(element: Y.XmlElement, attributes: Partial<AnswerAttributes>): void {
  for (const [key, value] of Object.entries(attributes)) {
    if (value === null || value === undefined) element.removeAttribute(key);
    // biome-ignore lint/suspicious/noExplicitAny: Yjs types attribute values loosely.
    else element.setAttribute(key, value as any);
  }
}

/** How often, while a local model loads, Ollama is asked whether it is ready. */
const LOAD_POLL_MS = 1_000;

const CITING_ORDER: readonly CitationSupport[] = ["tools", "structured-output", "none"];

/**
 * How to start citing: what the model's capabilities say, unless an earlier
 * Answer found its provider refuses that (the engine stepped down), which wins.
 */
function startingSupport(
  known: CitationSupport | undefined,
  learnt: CitationSupport | undefined,
): CitationSupport | undefined {
  if (!known || !learnt) return learnt ?? known;
  return CITING_ORDER.indexOf(learnt) > CITING_ORDER.indexOf(known) ? learnt : known;
}

/** Why a model couldn't be prepared, as the kind of error the Answer shows. */
function failureOf(error: unknown): ProviderError {
  if (error instanceof ChatNotReadyError) {
    const { reason } = error.readiness;
    const kind =
      reason === "consent-declined" || reason === "local-mode"
        ? reason
        : reason === "api-key-unreadable"
          ? "api-key-unreadable"
          : reason === "missing-api-key"
            ? "auth"
            : "model";
    return { kind, message: error.message };
  }
  return classifyProviderError(error);
}

/** The button a call's help is pressed with: a question typed in its panel is no press (#2925). */
const pressOf = (help: CallHelpKind | null | undefined): MeetingHelpKind | null =>
  help === "question" || help === undefined ? null : help;

export function createAnswers(options: AnswersOptions) {
  const { content, events, engine } = options;
  const clock = options.timers ?? realTimers;
  /** Answers being written, by id. */
  const active = new Map<string, Generation>();
  /** Whether an Answer not written for a Task is being written. */
  let writing = false;
  const writingChanged = () => {
    const now = [...active.values()].some((generation) => !generation.task);
    if (now === writing) return;
    writing = now;
    options.onWritingChange?.(now);
  };

  /** Marks Answers left "streaming" by an earlier run of the app as stopped: nothing writes them any more. */
  const settleOrphans = (mindId: string) => {
    const orphans = content.read(mindId, (blocks) =>
      topLevelBlocks(blocks).some(
        (block) =>
          block.nodeName === ANSWER_BLOCK &&
          block.getAttribute("status") === "streaming" &&
          !active.has(textAttribute(block, BLOCK_ID_ATTRIBUTE) ?? ""),
      ),
    );
    if (!orphans) return;
    content.edit(mindId, (blocks) => {
      for (const block of topLevelBlocks(blocks)) {
        const id = textAttribute(block, BLOCK_ID_ATTRIBUTE) ?? "";
        if (
          block.nodeName === ANSWER_BLOCK &&
          block.getAttribute("status") === "streaming" &&
          !active.has(id)
        ) {
          setAttributes(block, { status: "stopped", generatedHash: contentHash(block) });
        }
      }
    });
  };

  /**
   * How each model gives Citations, learnt from its earlier Answers: by
   * provider, model and, for a local model, its build (a model pulled again may do more).
   */
  const supportByModel = new Map<string, CitationSupport>();
  const modelKey = (model: ChatModelChoice, prepared: PreparedChatModel) =>
    `${model.providerId}\n${model.modelId}\n${prepared.revision ?? ""}`;

  // A turn whose Folder wasn't recorded may be on either side of a wall: it reads nothing (#1934).
  const UNKNOWN_WALL = "unknown";
  const wallOfTurn = (question: { folderAskedIn?: string }): string | null =>
    question.folderAskedIn === undefined
      ? UNKNOWN_WALL
      : options.wall.walledFolderId(question.folderAskedIn);

  /**
   * The Documents work on one side of the Folder walls may read: the wall's own, else every one
   * outside a wall, whatever its Search scope (#1934). Null: every Document, with no wall at all.
   */
  const readableAcrossWalls = (mindId: string | null, wallId?: string | null): string[] | null =>
    wallId === UNKNOWN_WALL
      ? []
      : wallId
        ? options.wall.resolveScope(folderScope(wallId))
        : options.wall.resolveScope(NO_SCOPE, mindId);

  /** An Answer's Search scope as it had it, for its judgement. */
  const judgedMind = (question: ConversationQuestion): string | null => {
    const from = question.askedFrom;
    return from && !from.deleted ? from.mindId : null;
  };

  /**
   * The Note whose call a Question was asked in, when its Note holds one now and the Answer is a
   * typed Question's, not a help button's press, which reads its own call alone (#3005).
   */
  const callOfQuestion = (
    question: ConversationQuestion,
    answer: ConversationAnswer,
  ): string | null => {
    const mindId = judgedMind(question);
    if (options.callsUnmarked?.() || answer.steps?.pressed !== undefined) return null;
    return mindId !== null && options.noteCall?.(mindId) ? mindId : null;
  };

  /**
   * The scope an ended Answer's sentences are judged again in: its Search scope as it is now. A
   * help button's reply is judged as its press read, without another call's Transcript (#3005).
   */
  const judgedScope = (
    question: ConversationQuestion,
    answer: ConversationAnswer,
  ): string[] | null => {
    const mindId = judgedMind(question);
    const readsMind = mindId !== null && options.readableMindName(mindId) !== null;
    const { documentIds } = scopeNow(
      question.scope,
      mindId,
      readsMind ? null : wallOfTurn(question),
      true,
    );
    // A reply outlives its Note in the conversation; with no Note of its own no call is its own.
    return answer.steps?.pressed !== undefined ? pressScope(documentIds, mindId) : documentIds;
  };

  /**
   * An ended press's reply with each Citation of another call's Transcript not checked for that
   * reason, as Check again reads it (#3005): by its stored reason, and by the press's other calls
   * for a reply stored before the reason was. Nothing found or passed stays on it.
   */
  const withOtherCalls = (
    question: ConversationQuestion,
    answer: ConversationAnswer,
  ): ConversationAnswer => {
    const pressed = answer.steps?.pressed !== undefined && !options.callsUnmarked?.();
    const others = new Set(
      pressed ? (options.otherCallTranscripts?.(judgedMind(question)) ?? []) : [],
    );
    const citations = answer.citations.map((citation): MarkedCitation => {
      if (citation.checkReason !== "other-call" && !others.has(citation.documentId)) {
        return citation;
      }
      const {
        passedAt: _passed,
        quotedWordsFound: _found,
        quotedWords: _words,
        judgedAt: _judged,
        verdict: _verdict,
        verdictDocuments: _verdictDocuments,
        ...rest
      } = citation;
      return { ...rest, check: "not-checked", checkReason: "other-call" };
    });
    return { ...answer, citations };
  };

  /** The judgements of Answers' sentences running, by Answer (#2311): stopping one ends it. */
  const judgements = new Map<
    string,
    { controller: AbortController; conversationId: string; model: ChatModelChoice | null }
  >();
  /**
   * Ends the judgement of an Answer's sentences: its waiting Citations are written not checked;
   * `quietly`, for an Answer going away, it writes nothing more.
   */
  const endJudgement = (answerId: string, quietly = false) => {
    const judgement = judgements.get(answerId);
    if (!judgement) return;
    if (quietly) judgements.delete(answerId);
    judgement.controller.abort();
  };

  /**
   * Judges the sentences of a stored Answer whose Citations wait as checking (#2311), and writes
   * each Citation's result as soon as it has one: found when its sentences are supported,
   * unsupported or contradicted otherwise, and not checked when the judgement couldn't run or was
   * stopped. One judged again in the meantime writes nothing more.
   */
  async function judgeAnswer(
    answer: ConversationAnswer,
    mindId: string | null,
    documentIds: readonly string[] | null,
    limit: Money = ANSWER_CHECKING_LIMIT,
    /** By marker, the places of passed sentences Check again took off to judge them anew. */
    taken: ReadonlyMap<number, readonly number[]> = new Map(),
    /** The Note whose call the Answer was asked in: its Transcript Passages are marked as this call's or an earlier one's (#3005). */
    callIn: string | null = null,
  ) {
    const waiting = new Set(
      answer.citations.filter((each) => each.check === "checking").map((each) => each.marker),
    );
    const controller = new AbortController();
    endJudgement(answer.id, true);
    judgements.set(answer.id, {
      controller,
      conversationId: answer.conversationId,
      model: answer.model,
    });
    let citations = answer.citations;
    /** Whether its line says its sentence check waits on a rate limit (#2944). */
    let limitShown = false;
    /** By marker, where in the text each of its sentences the check passed cites it (#2847). */
    const passedAt = new Map<number, number[]>();
    const judgedBefore = new Set(
      answer.citations
        .filter((each) => ["found", "unsupported", "contradicted"].includes(each.check))
        .map((each) => each.marker),
    );
    /** The places of sentences the model answered about, passed or not. */
    const settled = new Set<number>();
    /** The Passages a look in the Answer's scope found for sentences it passed (#3020). */
    const found: FoundForSentence[] = [];
    /** Its sentences with no Citation, judged against the Passages it read (#3410)… */
    const uncited = uncitedSentences(answer.text);
    const read = answer.steps?.readPassages ?? [];
    const judgesUncited = uncited.length > 0 && read.length > 0;
    /**
     * …and what this judgement found of each, by its words as the assistant shows them: the same
     * words twice are one sentence. Null: judged, with nothing to mark.
     */
    const uncitedNow = new Map<string, UncitedCheck | null>();
    const onUncited = (sentence: UncitedSentence, result: UncitedResult) => {
      const key = comparableSentence(sentence.sentence);
      if (result.check === "found") found.push({ at: sentence.at, passages: [result.citation] });
      if (result.check === "unsupported" || result.check === "contradicted") {
        uncitedNow.set(key, {
          sentence: sentence.sentence,
          check: result.check,
          verdict: result.verdict,
          judgedAt: new Date().toISOString(),
        });
      } else if (!uncitedNow.get(key)) uncitedNow.set(key, null);
    };
    /**
     * The marks to keep: this judgement's, and an earlier one's for a sentence it gave no verdict
     * (stopped, failed or cut short before it). Undefined while no judgement has given one.
     */
    const uncitedChecks = (): UncitedCheck[] | undefined => {
      const stored = answer.steps?.uncitedChecks;
      if (!judgesUncited || (uncitedNow.size === 0 && stored === undefined)) return undefined;
      const order = uncited.map((each) => comparableSentence(each.sentence));
      const kept = (stored ?? []).filter((each) => {
        const key = comparableSentence(each.sentence);
        return order.includes(key) && !uncitedNow.has(key);
      });
      const marks = [...uncitedNow.values()].filter((each) => each !== null);
      const at = (check: UncitedCheck) => order.indexOf(comparableSentence(check.sentence));
      return [...kept, ...marks].sort((a, b) => at(a) - at(b));
    };
    const passed = (sentence: CitedSentence, result: SupportResult | null, read: boolean) => {
      if (read) for (const at of sentence.at) settled.add(at);
      if (result?.check !== "found") return;
      const last = sentence.at.at(-1);
      if (result.found && last !== undefined) {
        found.push({ after: last, passages: result.found.map((each) => each.citation) });
      }
      for (const [index, marker] of sentence.markers.entries()) {
        const at = sentence.at[index];
        if (at !== undefined && (waiting.has(marker) || judgedBefore.has(marker)))
          passedAt.set(marker, [...(passedAt.get(marker) ?? []), at]);
      }
    };
    const judged = (
      marker: number | null,
      result: SupportResult | null,
      stop: JudgementStop | JudgementCut | null = null,
    ) => {
      citations = citations.map((citation): MarkedCitation => {
        if (citation.check !== "checking" || (marker !== null && citation.marker !== marker)) {
          // A judged Citation another judged sentence cites keeps its check, and takes the
          // places this judgement passed there, which Check again took off it first.
          const more = judgedBefore.has(citation.marker)
            ? passedAt.get(citation.marker)
            : undefined;
          if (!more) return citation;
          const places = [...new Set([...(citation.passedAt ?? []), ...more])];
          return { ...citation, passedAt: places.sort((a, b) => a - b) };
        }
        // The places this judgement passed, never an earlier one's: Check again judges anew.
        const {
          passedAt: _earlier,
          searchedScope: _searched,
          unstated: _unstated,
          verdictDocuments: _verdictDocuments,
          ...judging
        } = citation;
        const places = passedAt.get(citation.marker);
        const where = places && { passedAt: places };
        if (!result) return { ...judging, check: "not-checked", checkReason: stop, ...where };
        return {
          ...judging,
          check: result.check,
          checkReason: null,
          judgedAt: new Date().toISOString(),
          ...(result.verdict && { verdict: result.verdict }),
          ...(result.verdict &&
            result.readDocuments &&
            result.readDocuments.length > 0 && { verdictDocuments: [...result.readDocuments] }),
          ...(result.looked && { searchedScope: true as const }),
          ...(result.unsupported && { unstated: result.unsupported }),
          ...where,
        };
      });
      if (judgements.get(answer.id)?.controller === controller) {
        options.conversations.writeCitations(answer.id, answer.text, citations);
      }
    };
    /**
     * A sentence that had passed keeps its ✓ when the model gave no answer about it this time:
     * judging it anew stopped, failed, couldn't reach the model, held no record for it, or had no
     * Passage in scope to send (#2847). Any answer takes the places Check again took off.
     */
    const giveBack = () => {
      let given = false;
      citations = citations.map((citation): MarkedCitation => {
        const back = (taken.get(citation.marker) ?? []).filter((at) => !settled.has(at));
        if (back.length === 0) return citation;
        given = true;
        const places = [...new Set([...(citation.passedAt ?? []), ...back])];
        return { ...citation, passedAt: places.sort((a, b) => a - b) };
      });
      if (given && judgements.get(answer.id)?.controller === controller) {
        options.conversations.writeCitations(answer.id, answer.text, citations);
      }
    };
    try {
      const { checkAnswer } = options;
      if (checkAnswer && answer.model) {
        const model = answer.model;
        // Every request of the judgement counts toward its limit, which the meter never passes.
        await currentTask.run({ id: randomUUID(), budget: limit }, () =>
          checkAnswer({
            text: answer.text,
            citations: answer.citations,
            figures: answer.figures,
            waiting,
            mindId,
            callIn,
            documentIds,
            model,
            signal: controller.signal,
            onJudged: judged,
            onSentence: passed,
            onStop: (stop) => judged(null, null, stop),
            uncited,
            read,
            onUncited,
            onWait: waitLine(clock.now, (until) => {
              limitShown = until !== null;
              options.waiting?.(answer.id, until);
            }),
          }),
        );
      }
    } catch (error) {
      if (!controller.signal.aborted) options.reportError(error);
    } finally {
      if (limitShown) options.waiting?.(answer.id, null);
      if (citations.some((citation) => citation.check === "checking")) judged(null, null);
      giveBack();
      const cited = withFoundCitations(answer.text, citations, found, new Date().toISOString());
      const marks = uncitedChecks();
      if ((cited || marks) && judgements.get(answer.id)?.controller === controller) {
        options.conversations.writeCitations(
          answer.id,
          answer.text,
          cited?.citations ?? citations,
          cited?.text,
          marks,
        );
      }
      if (judgements.get(answer.id)?.controller === controller) judgements.delete(answer.id);
    }
  }

  const contextCitationsFor = (mindId: string | null, wallId?: string | null): ContextCitations => {
    const allowed = readableAcrossWalls(mindId, wallId);
    return createContextCitations((documentId) => allowed === null || allowed.includes(documentId));
  };

  function start(input: {
    home: AnswerHome;
    answerId: string;
    questionId: string;
    model: ChatModelChoice;
    context: QuestionContext;
    /** The ids `context`'s Citations read with, which `cite` takes as they are (#1800). */
    ids?: ContextCitations;
    /** Third-party text the Question context holds: every call counts as having read it (#78). */
    contextReasons: readonly ThirdPartyReason[];
    /** The Mind this Question reads (in a conversation), and how to cut it for a smaller window. */
    mind?: {
      read: AnswerRead | null;
      request: RequestMind;
      share: number;
      within(tokens: number): { context: QuestionContext; request: RequestMind; share: number } | null;
    };
    /** The Documents this Answer searches; null: every live Document. */
    documentIds: string[] | null;
    /** The Question has a Search scope of its own: its instructions say it reads only those Documents. */
    scoped?: boolean;
    /** Its Search scope covers no Document with Passages: nothing is searched or sent. */
    emptyScope: boolean;
    consentNeeded: boolean;
    /**
     * An Answer written outside a Mind or conversation (a Meeting fill): emits no Answer events,
     * and an empty scope says so without asking the model.
     */
    outside?: boolean;
    /** Which Tools the Run is offered. */
    toolSet: ToolSet;
    /** The output limit of each of its replies, when it writes more than an Answer. */
    outputKind?: ModelCallKind;
    /** How hard the model thinks. */
    thinking?: ThinkingKind;
    /** Written in the background: it doesn't hold background work back. */
    task?: boolean;
    /** The live Transcript of the Mind's Meeting, read before the first model call (#144). */
    listening?: () => Promise<LiveTranscript | null>;
    /** The Note whose live call this Answer is asked in (#3005): its Transcript Passages are marked as this call's. */
    callIn?: string;
    /** The Transcript of a Meeting, shown with the Question as context (see `answerMeetingFill`). */
    transcript?: readonly WindowedPassage[];
    /** Which help during a call this Question is (see ../meetingHelp). */
    help?: CallHelpKind;
    /** The Note the conversation Question was asked from, and its wall, for reading Passages and scope. */
    conversation?: {
      mindId: string | null;
      wallId: string | null;
    };
  }) {
    const { home, answerId, model, context } = input;
    const outside = input.outside === true;
    const { help } = input;
    const helpDocuments = help ? HELP_DOCUMENTS[help] : undefined;
    // Call help that answers from the call alone (What should I say, Recap) searches only the
    // live transcript once it has one; without one it searches nothing.
    const callDocuments = helpDocuments === null ? ([] as string[]) : null;
    const scoped = callDocuments !== null || (input.scoped ?? input.documentIds !== null);
    const library: LibraryDocuments | undefined = outside
      ? undefined
      : { total: options.documents.libraryCount(), unread: options.documents.unread(null) };
    const coverageSized =
      input.outside === true || callDocuments !== null
        ? []
        : options.documents.searchableBySize(input.documentIds);
    const asked =
      input.outside === true || callDocuments !== null
        ? { each: false, main: null }
        : documentsAsked(context.question, () => coverageSized.map((each) => each.name));
    const coverage = asked.each || asked.main !== null ? coverageOf(asked, coverageSized) : null;
    const documentIds =
      callDocuments ?? (coverage ? coverage.used.map((each) => each.id) : input.documentIds);
    const { place } = home;
    const announce = <E extends CoreEventName>(event: E, payload: CoreEvents[E]) => {
      if (!outside) events.emit(event, payload);
    };
    const controller = new AbortController();
    /** What the model wrote: Markdown, with Citation markers. */
    let markdown = "";
    const contextReasons: ThirdPartyReason[] = [...input.contextReasons];
    let textOrigin: ThirdPartySource | null =
      input.emptyScope && outside ? null : (contextReasons[0]?.source ?? null);
    /** What the Answer records of the Mind it read: less once the model's window cut it. */
    let read = input.mind?.read ?? null;
    /** How much of the Mind its request holds, from 0 to 1. */
    let readShare = input.mind?.share ?? 1;
    let { messages } = context;
    let mindRequest = input.mind?.request;
    /** It listened to a meeting's live transcript: the Question went with it. */
    let heard: LiveTranscript | null = null;
    let screenUse: NonNullable<AnswerSteps["sent"]>["sharedScreen"];
    let closeScreen: (() => void) | undefined;
    /** Help asked while its Meeting's live text was behind (#1366). */
    let textBehind = false;
    /** The Documents whose whole text went with the Question; null until the request is built. */
    let sentDocuments: Set<string> | null = null;
    /** The Documents the live transcript came from: the "listened" step names them. */
    const transcripts = new Set<string>();
    /** The call's speech went with the Question: its lines, or only the words not yet final. */
    const heardTheCall = () =>
      transcripts.size > 0 ||
      contextReasons.some((each) => each.via === "read" && each.source === "transcript");
    const flow: AnswerFlow = help ? "call-help" : "check";
    let foundAhead = false;
    /** The language the call's newest lines are in, which a help Answer is written in. */
    let callLanguage: string | null = null;
    const pressed = pressOf(help);
    // A press reads no other call (#3005), so it is sent no call marks and no rule about them. A
    // question typed in the panel may read earlier calls, each marked with its call (#2925).
    const unmarked = (options.callsUnmarked?.() ?? false) || pressed !== null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let finished = false;
    /**
     * Call help's reply alone (#2847): the model's text is all written, and what the end adds is
     * written with the end, so a number the app adds never shows before its quote line, nor in a
     * reply still being written. Every other Answer ends as it always has.
     */
    let ending = false;
    /** Ends the Answer's mark on its provider (`AnswersOptions.repliesOut`). */
    let replyEnded = () => {};
    /** Whether its line says its request waits on a rate limit (#2944). */
    let limitShown = false;
    let support: CitationSupport | null = null;
    /** Markers the engine put in for records the model gave without them. */
    let placedMarkers = 0;
    const citedAfterChecking = { count: 0, asked: false };
    /** The one request for exact quotes, if the engine made it (see ./quoteRetry). */
    let quoteRetry: QuoteRetry | null = null;
    /** The one request to fix figures, if the engine made it (see ./figureRetry). */
    let figureRetry: FigureRetry | null = null;
    /** What the model calls counted, the cached input tokens too. */
    const usage: AnswerUsage = {
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
    };
    const count = (more: TokenUsage) => {
      usage.inputTokens += more.inputTokens ?? 0;
      usage.outputTokens += more.outputTokens ?? 0;
      usage.cachedInputTokens += more.cachedInputTokens ?? 0;
      usage.cacheWriteTokens += more.cacheWriteTokens ?? 0;
    };
    const toolCalls: AnswerToolCall[] = [];
    /** When the Question went to the model, and when the Answer ended, in ms since the epoch. */
    let sentAt: number | null = null;
    let finishedAt: number | null = null;
    const phases: AnswerSteps["phases"] = [];
    /** The model's reasoning summary, kept only from a provider that summarizes it. */
    let reasoning = "";
    let reasoningStartedAt: number | null = null;
    let lastReasoningAt: number | null = null;
    /** When the text the Answer keeps began: a preamble taken back doesn't count. */
    let firstTextAt: number | null = null;
    /** The Answer called for working (a calculation), so its later steps think harder (#3462). */
    let careful = false;
    const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
    /** The Documents of the scope still being read, looked at once, when the Answer ends. */
    let stillReadingAtEnd: AnswerSteps["stillReading"] | null | undefined;
    const stillReading = () => {
      if (finishedAt === null) return null;
      if (stillReadingAtEnd === undefined) {
        const reading = options.documents.reading(documentIds);
        const [only] = reading;
        stillReadingAtEnd =
          reading.length === 0
            ? null
            : { count: reading.length, ...(reading.length === 1 && only && { name: only.name }) };
      }
      return stillReadingAtEnd;
    };
    let namedAtEnd: AnswerSteps["coverage"] | null | undefined;
    const covered = () => {
      if (coverage || outside || finishedAt === null) return coverage;
      if (namedAtEnd === undefined) {
        const { cited, passages, searched } = session.documentsRead();
        namedAtEnd = namedCoverageOf(
          context.question,
          cited.length > 0 ? cited : passages,
          [...new Set([...cited, ...passages, ...searched])],
          () => options.documents.searchableBySize(documentIds),
          options.documents.names,
        );
      }
      return namedAtEnd;
    };
    const inConversation = !outside && input.conversation !== undefined;
    /** What the Answer's judgement reads a sentence its model left uncited against (#3410). */
    const readPassages = (): Pick<AnswerSteps, "readPassages"> => {
      const ids = [...new Set(session.shownPassages().map((each) => each.passageId))];
      return ids.length > 0 ? { readPassages: ids } : {};
    };
    const steps = (): AnswerSteps => {
      const summary = reasoning.trim();
      const reading = stillReading();
      const shownCoverage = covered();
      const thoughtUntil =
        firstTextAt !== null && reasoningStartedAt !== null && firstTextAt > reasoningStartedAt
          ? firstTextAt
          : (lastReasoningAt ?? Date.now());
      return {
        sentAt: iso(sentAt),
        finishedAt: iso(finishedAt),
        phases: [...phases],
        reasoning:
          summary && reasoningStartedAt !== null
            ? { summary, ms: Math.max(0, thoughtUntil - reasoningStartedAt) }
            : null,
        ...(read?.partial && { readShare }),
        ...(citedAfterChecking.count > 0 && { citedAfterChecking: citedAfterChecking.count }),
        ...(citedAfterChecking.asked &&
          citedAfterChecking.count === 0 && { notCitedAfterAsking: true as const }),
        ...(sentAt !== null &&
          firstTextAt !== null && { firstWordMs: Math.max(0, firstTextAt - sentAt) }),
        ...(careful && { careful: true as const }),
        ...(shownCoverage && { coverage: shownCoverage }),
        ...(textBehind && { textBehind: true as const }),
        ...(reading && { stillReading: reading }),
        ...((sentDocuments || screenUse) && {
          sent: {
            documents: [...(sentDocuments ?? [])],
            ...(screenUse && { sharedScreen: screenUse }),
            ...(heard && heardTheCall() && { transcript: true as const }),
          },
        }),
        ...(pressed && { pressed }),
        ...(finishedAt !== null && inConversation && readPassages()),
      };
    };
    const searched = inScope(options.documents, documentIds);
    const mindIn = input.conversation?.mindId ?? null;
    const passagesOf = (documentId: string) =>
      options.documents.passagesBetween(documentId, 0, Number.MAX_SAFE_INTEGER);
    const ids = input.ids ?? contextCitationsFor(mindIn, input.conversation?.wallId);
    const notKept = translate(answerLanguage(context.question), "answer.sourceNotKept");
    const setAsideWords = {
      struck: translate(answerLanguage(context.question), "answer.setAsideStruck"),
      hidden: translate(answerLanguage(context.question), "answer.setAsideHidden"),
    };
    /** The other calls' Transcripts a press reads none of (#3005), listed once it cites. */
    let otherCalls: ReadonlySet<string> | null = null;
    const session = createCitationSession(
      searched,
      {
        onRecord: (marker, citation) =>
          announce("answer.citationAdded", { ...place, answerId, marker, citation }),
        defuses: CALL_TAGS,
        quotesStateClaims: () => !options.quotesAsGiven?.(),
        tableCells: () => help !== undefined,
        // Read as each Transcript is shown: a quote can come before listening, and the Meeting's
        // Transcript can appear after it.
        thisCall: (documentId) =>
          input.callIn === undefined || unmarked
            ? undefined
            : options.noteCall?.(input.callIn)?.transcript === documentId,
        // Its quote may still be found there, through a Citation the Note keeps: it isn't checked.
        checkedWithout: (documentId) => {
          if (pressOf(help) === null || options.callsUnmarked?.()) return false;
          otherCalls ??= new Set(options.otherCallTranscripts?.(mindIn) ?? []);
          return otherCalls.has(documentId);
        },
      },
      undefined,
      ids,
    );
    /**
     * Whether its model is offered `calculate` and its steer: a fact of the
     * model, once prepared (ADR-0021). Off, the Answer is as it was before them.
     */
    let calculating = false;
    /** Its `calculate` calls, as one Tool call (see `calculatedCall`), once a figure is recorded. */
    let calculated: AnswerToolCall | null = null;
    const recordedFigures = new Set<number>();
    const figures = createPlainCalculator({
      documents: searched,
      quotes: session.quotes,
      language: answerLanguage(context.question),
      onRecord: (marker) => {
        recordedFigures.add(marker);
        if (!calculated) {
          calculated = calculatedCall();
          toolCalls.push(calculated);
        }
        calculated.resultCount = recordedFigures.size;
        writeSoon();
      },
    });
    // A figure's Citations are its inputs', which the model may leave out of its sentence or write
    // only as footnote definitions (#1831). An input quoted directly is recorded when calculate
    // takes it, numbered far above the model's own, which count from [^1]: a Citation the model
    // writes later never takes a figure's quote.
    const figureQuoteKey = (quote: QuoteInput) =>
      [quote.passage, quote.location, quote.pageFrom, quote.pageTo, quote.quote].join("\n");
    const recordedQuotes = new Map<string, number>();
    const quotesRecorded = new Map<number, QuoteInput>();
    let figureMarker = FIGURE_CITATIONS_FROM;
    const nextMarker = (): number => {
      do figureMarker++;
      while (session.tools.hasRecord?.(figureMarker));
      return figureMarker;
    };
    const recordQuote = (quote: QuoteInput, marker: number) => {
      session.tools.cite([{ ...quote, marker }], { structured: true });
      if (!session.tools.hasRecord?.(marker)) return false;
      recordedQuotes.set(figureQuoteKey(quote), marker);
      quotesRecorded.set(marker, quote);
      return true;
    };
    const recordInputQuotes = (marker: number) => {
      for (const source of figures.inputSources(marker)) {
        if (typeof source !== "number" && !recordedQuotes.has(figureQuoteKey(source)))
          recordQuote(source, nextMarker());
      }
    };
    const calculateFigures = (given: readonly unknown[], calculateOptions?: CiteOptions) => {
      const told = figures.calculate(given, calculateOptions);
      for (const raw of given) {
        const marker = whole((raw as { marker?: unknown } | null)?.marker);
        if (marker !== null) recordInputQuotes(marker);
      }
      return told;
    };
    const citeRecords = (records: readonly CitationRecordInput[], citeOptions?: CiteOptions) => {
      for (const record of records) {
        const quote = quotesRecorded.get(record.marker);
        // The model numbered a Citation of its own with a figure's: the figure's record moves.
        if (quote && figureQuoteKey(quote) !== figureQuoteKey(record)) {
          quotesRecorded.delete(record.marker);
          recordQuote(quote, nextMarker());
        }
      }
      for (const record of records) recordedQuotes.set(figureQuoteKey(record), record.marker);
      return session.tools.cite(records, citeOptions);
    };
    const wordsOf = (marker: number) => {
      const citation = session.quotes.recorded(marker)?.citation;
      return citation && { passage: citation.passageId, quote: normaliseText(citation.quote) };
    };
    // A Citation that quotes an input's words cites that input; another claim's beside the figure,
    // though from the same Passage, doesn't (#1831).
    const covers = (cited: number, marker: number) => {
      const [shown, input] = [wordsOf(cited), wordsOf(marker)];
      return (
        cited === marker ||
        (!!shown &&
          !!input &&
          input.quote !== "" &&
          shown.passage === input.passage &&
          shown.quote.includes(input.quote))
      );
    };
    // An id written as text is a Citation (#1800), made one first: a figure beside it isn't cited twice.
    const citeFigures = (text: string): string =>
      withFigureCitations(
        session.citeWrittenIds(text, notKept),
        (figure, cited) =>
          figures.inputSources(figure).flatMap((source) => {
            const marker =
              typeof source === "number" ? source : recordedQuotes.get(figureQuoteKey(source));
            if (marker === undefined || !session.tools.hasRecord?.(marker)) return [];
            return cited.some((each) => covers(each, marker)) ? [] : [marker];
          }),
        (figure) => figures.figure(figure),
      );
    /** A Citation marker's node as the text around a figure sees it: none for a marker with no record. */
    const citedNode = (marker: number) =>
      session.streamingCitation(marker) ? citationNode(null) : null;
    /** The number the Answer wrote right before a marker that has no figure, as it wrote it; null when it wrote none (#2313). */
    const writtenBefore = (text: string, marker: number): string | null => {
      const at = text.search(new RegExp(`\\[=${marker}\\]`));
      if (at < 0) return null;
      const before = text.slice(Math.max(0, at - 40), at);
      const last = readFigures(before).at(-1);
      return last && before.slice(last.end).trim() === "" ? last.chars : null;
    };
    /**
     * The figures its text shows, each once, with what it wrote right before
     * each marker; and the figure markers that had none.
     */
    const placedFigures = (text: string, final: boolean) => {
      const placed: MarkedFigure[] = [];
      const missing = new Map<number, UncalculatedFigure>();
      if (!calculating) return { figures: placed, missing: [] };
      withFigures(
        withCitations(markdownToBlocks(text, { streaming: !final }), citedNode),
        (marker) => {
          const figure = figures.figure(marker);
          if (!figure) missing.set(marker, { marker, written: writtenBefore(text, marker) });
          return figure;
        },
        (figure, marker, written) => {
          if (!placed.some((each) => each.marker === marker))
            placed.push({ marker, ...figure, written });
          return "";
        },
      );
      return { figures: placed, missing: [...missing.values()] };
    };

    /** Writes the Answer as it stands into its home; false if it is gone. */
    const write = (outcome?: Outcome): boolean => {
      const final = outcome !== undefined;
      // Turned into their Citations when the Answer ends (`finish`): till then none shows.
      const text = withoutFootnoteDefinitions(final ? markdown : withoutWrittenIds(markdown, ids));
      // Final: a marker with no record is removed, and each is counted for the summary. Call help's
      // panel shows each quote's check as it lands, and a reading's moments of the call on the
      // lines it has finished as the end will find them (#2847); an option's quoted words wait for
      // the end, which reads them once its own quotation marks are off.
      const soFar =
        help && !final && HELP_SHAPE[help] === "readings"
          ? session.quotedWordsSoFar(
              quotedWordsIn(
                helpReplyRead(
                  text.slice(0, text.lastIndexOf("\n") + 1),
                  helpLayout(help, { status: "streaming", textBehind }),
                ).text,
              ),
            )
          : null;
      const citationOf = (marker: number) =>
        final
          ? session.finalCitation(marker)
          : session.streamingCitation(marker, help !== undefined, soFar?.get(marker));
      try {
        return home.write(
          {
            markdown: text,
            blocks: () => {
              const blocks = withCitations(markdownToBlocks(text, { streaming: false }), (marker) =>
                session.finalNode(marker),
              );
              const figured = calculating
                ? withCalculatedFigures(
                    blocks,
                    (marker) => figures.figure(marker),
                    { id: answerId, analyses: [] },
                    () => undefined,
                  )
                : blocks;
              return asGenerated(placeCitationsInBlocks(withMissingNumbers(figured)).blocks);
            },
            citations: () => {
              const found: MarkedCitation[] = [];
              // The markers the Blocks would show, so none in code is taken for one.
              withCitations(markdownToBlocks(text, { streaming: !final }), (marker) => {
                const citation = citationOf(marker);
                if (citation && !found.some((each) => each.marker === marker)) {
                  found.push({ marker, ...citation });
                }
                return null;
              });
              return found;
            },
            figures: () => placedFigures(text, final).figures,
            toolCalls,
            support,
            textOrigin,
            read,
            steps: steps(),
            writtenBy,
          },
          outcome,
        );
      } catch (error) {
        options.reportError(error);
        return false;
      }
    };

    /** Call help's own model while it writes the reply; null: the model it was asked of (#2526). */
    let writtenBy: ChatModelChoice | null = null;
    let settled = false;
    /**
     * The text as it ends: each quote checked, once, and the markers no Citation backs taken out.
     * Call help's reply is kept as its panel reads it (#2925), so every later reader of it reads the
     * words its check read.
     */
    const settle = (status: Outcome["status"]) => {
      if (settled) return;
      settled = true;
      markdown = session.citeWrittenIds(markdown, notKept);
      if (help) markdown = helpReplyRead(markdown, helpLayout(help, { status, textBehind })).text;
      // The check runs once, now; its results are stored with each Citation, and each figure's input.
      try {
        session.check();
        figures.check();
        const translated = session.checkQuotedWords(
          quotedWordsIn(withoutFootnoteDefinitions(markdown)),
        );
        if (translated.length > 0) markdown = withoutQuotationMarks(markdown, new Set(translated));
      } catch (error) {
        options.reportError(error);
      }
      // A marker no Citation backs is not kept in the text, and each is counted for the summary.
      markdown = withoutDeadMarkers(markdown, (marker) => session.finalCitation(marker) !== null);
    };

    const finish = (outcome: Outcome) => {
      if (finished) return;
      finished = true;
      closeScreen?.();
      finishedAt = Date.now();
      replyEnded();
      if (limitShown) options.waiting?.(answerId, null);
      if (timer) clearTimeout(timer);
      active.delete(answerId);
      writingChanged();
      controller.abort();
      for (const call of toolCalls) {
        if (call.status === "running") call.status = "failed";
        // What a call was given is kept with the conversation, where no id may be stored (#1800).
        call.input = Object.fromEntries(
          Object.entries(call.input).map(([key, value]) => [
            key,
            typeof value === "string" ? withoutWrittenIds(value, ids) : value,
          ]),
        );
      }
      settle(outcome.status);
      // Its steps say how many figures it shows, and its end how many it couldn't calculate.
      const placed = placedFigures(withoutFootnoteDefinitions(markdown), true);
      if (placed.figures.length > 0 || placed.missing.length > 0) {
        const call = calculated ?? calculatedCall();
        if (!calculated) toolCalls.push(call);
        call.status = "done";
        call.resultCount = placed.figures.length;
        if (placed.missing.length > 0) {
          call.uncalculated = placed.missing.length;
          call.uncalculatedFigures = placed.missing;
        }
      } else if (calculated) {
        toolCalls.splice(toolCalls.indexOf(calculated), 1);
      }
      const written = write(outcome);
      if (outcome.status === "failed") {
        announce("answer.failed", { ...place, answerId, error: outcome.error });
      } else {
        announce("answer.finished", {
          ...place,
          answerId,
          status: written ? outcome.status : "stopped",
          ...session.summary(),
          placedMarkers,
          citedAfterChecking: { ...citedAfterChecking },
          citationSupport: support,
          quoteRetry,
          figures: placed.figures,
          analyses: [],
          uncalculated: placed.missing.length,
          figureRetry,
          usage,
        });
      }
    };

    const writeSoon = () => {
      if (timer || finished || ending) return;
      timer = setTimeout(() => {
        timer = null;
        if (!finished && !write()) finish({ status: "stopped" });
      }, ANSWER_WRITE_INTERVAL_MS);
    };

    active.set(answerId, { home, model, finish, task: input.task === true });
    writingChanged();
    announce("answer.started", { ...place, answerId, questionId: input.questionId, model });

    const base = answerInstructions();
    const language = languageInstruction(
      context.question,
      options.interfaceLanguage(),
      options.documents
        .names()
        .flatMap((document) =>
          [document.name, document.title].filter((each) => typeof each === "string"),
        ),
    );
    const callStarted = (call: AnswerToolCall) => {
      const there = toolCalls.find((each) => each.id === call.id);
      if (there) {
        if (Object.keys(there.input).length === 0) {
          there.input = call.input;
          writeSoon();
        }
        return;
      }
      toolCalls.push(call);
      announce("answer.toolCallStarted", { ...place, answerId, call: { ...call } });
      writeSoon();
    };
    const callFinished = (
      id: string,
      ok: boolean,
      resultCount: number | null,
      found: Pick<AnswerToolCall, "passages" | "error"> = {},
    ) => {
      const call = toolCalls.find((each) => each.id === id);
      if (!call) return;
      call.status = ok ? "done" : "failed";
      call.resultCount = resultCount;
      if (found.passages) call.passages = found.passages;
      if (found.error) call.error = found.error;
      announce("answer.toolCallFinished", { ...place, answerId, call: { ...call } });
      writeSoon();
    };

    const run = async () => {
      if (input.emptyScope && outside) {
        // On a later turn, as a model's Answer would arrive, so whoever asked hears every event.
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (finished) return;
        const text = options.emptyScopeAnswer();
        markdown = text;
        announce("answer.delta", { ...place, answerId, text });
        finish({ status: "done" });
        return;
      }
      let consenting = input.consentNeeded;
      let activity: Extract<
        AnswerPhase,
        "listening" | "searching" | "writing" | "checking-quotes" | "checking-figures"
      > = "writing";
      let loading = false;
      let responded = false;
      let shown: AnswerPhase | null = null;
      const showPhase = () => {
        const phase: AnswerPhase = consenting
          ? "waiting-for-consent"
          : activity !== "writing"
            ? activity
            : loading && !responded
              ? "loading"
              : "writing";
        if (finished || phase === shown) return;
        shown = phase;
        phases.push({ phase, at: new Date().toISOString() });
        announce("answer.phase", { ...place, answerId, phase });
      };
      // Nothing is sent before the User says: the Answer waits for them.
      if (consenting) showPhase();
      let prepared: PreparedChatModel;
      /** The same model asked to think harder, prepared once the Answer first calls for working. */
      let harder: Promise<PreparedChatModel | null> | null = null;
      // Help during a call is read within seconds: the model answers without thinking first.
      const thinking = help ? "off" : (input.thinking ?? (input.task ? "task" : "answer"));
      let fallbackReadsPictures = true;
      const helpModel = help ? (options.helpModel?.(model) ?? null) : null;
      const preparation = { background: input.outputKind === "meeting-fill" };
      try {
        prepared = await options.prepareModel(model, thinking, preparation);
        if (!finished) replyEnded = options.repliesOut?.begin(prepared.provider.id) ?? replyEnded;
        if (helpModel) {
          try {
            const quick = await options.prepareModel(helpModel, thinking);
            fallbackReadsPictures = readsImages(prepared.capabilities);
            // Where the provider refuses call help's model, or it is busy, the press goes on with
            // the Answers model, with nothing said in the panel (#2526).
            prepared = {
              ...quick,
              model: refusedGoesTo(quick.model, prepared.model, {
                switched: (error, why) => {
                  options.helpModelGaveWay?.(helpModel, model, error, why);
                  writtenBy = model;
                  writeSoon();
                },
                refused: () => options.helpModelRefused?.(helpModel),
              }),
            };
            writtenBy = helpModel;
          } catch (error) {
            options.helpModelGaveWay?.(helpModel, model, error, "not-prepared");
          }
        }
      } catch (error) {
        finish({ status: "failed", error: failureOf(error) });
        return;
      }
      // A request a rate limit refused with a stated wait of a minute or less is sent again once
      // it is over, once; any other refusal fails the Answer as it always has (#2944).
      const limited = waitLine(clock.now, (until) => {
        limitShown = until !== null;
        options.waiting?.(answerId, until);
      });
      const told = pendingWaits(limited);
      prepared = waitingOnLimits(prepared, {
        now: clock.now,
        wait: (ms, signal) => clock.sleep(ms, signal ?? controller.signal),
        allows: (asks) => asks <= REPLY_WAIT_LIMIT_MS,
        waiting: (until, on) => told.waiting(until, on),
      });
      calculating = offersCalculate(prepared.capabilities);
      const within = input.mind?.within(mindLimit(prepared));
      if (within) {
        ({ messages } = within.context);
        mindRequest = within.request;
        readShare = within.share;
        if (read) read = within.request.text ? { ...read, partial: true } : null;
      }
      let staleTranscriptId: string | null = null;
      if (input.listening) {
        activity = "listening";
        showPhase();
        try {
          heard = await input.listening();
        } catch (error) {
          options.reportError(error);
        }
        activity = "writing";
        if (finished) return;
        const live = readLiveTranscript(
          heard,
          listenedTokens(prepared.window),
          help,
          context.question,
          session.show,
        );
        staleTranscriptId = live.staleDocumentId;
        // Known before they are shown, so this call's lines are marked as this call's (#3005).
        for (const id of live.transcriptIds) transcripts.add(id);
        if (heard) {
          const screens = scopedScreens(heard, documentIds);
          if (heard.screen && screens.length) {
            const ended = heard.screen.ended;
            const stop = () => finish({ status: "stopped" });
            if (ended.aborted) {
              stop();
              return;
            }
            ended.addEventListener("abort", stop, { once: true });
            closeScreen = () => ended.removeEventListener("abort", stop);
            screenUse = "text";
            contextReasons.push({ via: "read", source: "shared-screen" });
            textOrigin ??= "shared-screen";
          }
          // The words still being transcribed are the others' speech as much as a confirmed line.
          if (live.hasTranscript || live.unconfirmed) {
            contextReasons.push({ via: "read", source: "transcript" });
            textOrigin ??= "transcript";
          }
          messages = withLiveTranscript(messages, live, session.showScreens(screens));
        }
        if (heard && messages.length > 1) {
          messages = withLineBefore(messages, CALL_SCOPE_NOTE, context.question, context.question);
        }
        if (help && heard?.behind) {
          textBehind = true;
          const text = options.liveTextBehind(live.hasTranscript);
          if (!live.hasTranscript) {
            markdown = text;
            announce("answer.delta", { ...place, answerId, text });
            finish({ status: "done" });
            return;
          }
          markdown = `${text}\n\n`;
          announce("answer.delta", { ...place, answerId, text: markdown });
        }
        if (live.hasTranscript) {
          callDocuments?.push(...transcripts);
          if (help) callLanguage = live.callLanguage;
        }
        if (help && helpDocuments !== null && live.ahead !== null) {
          try {
            const found = await session.find(live.ahead, controller.signal, { rerank: false });
            const fitting = foundWithin(
              found.filter((passage) => !live.transcriptIds.has(passage.documentId)),
              FOUND_TOKEN_LIMIT,
            );
            if (fitting.length > 0) {
              messages = withFound(messages, session.show(fitting));
              foundAhead = true;
            }
          } catch (error) {
            if (!controller.signal.aborted) options.reportError(error);
          }
          if (finished) return;
        }
      }
      if (input.transcript) {
        const kept = context.meetingFacts
          ? input.transcript
          : newestWithin(
              input.transcript,
              prepared.window ? Math.floor(prepared.window.tokens / 2) : Number.MAX_SAFE_INTEGER,
            );
        if (kept.length > 0) {
          messages = withTranscript(messages, session.show(kept));
          for (const passage of kept) transcripts.add(passage.documentId);
        }
      }
      if (inConversation) {
        const unread = options.documents.unread(documentIds);
        const blockOf = (
          passages: readonly WindowedPassage[],
          show: (found: readonly WindowedPassage[]) => string,
        ) =>
          documentTextBlock(
            [...new Set(passages.map((passage) => passage.documentName))],
            withPassageNotes(show(passages), unread),
          );
        const scope =
          (heard === null || help !== undefined || asked.each || asked.main !== null) &&
          callDocuments === null &&
          options.documents.searchableCount(documentIds) <= SMALL_SCOPE_DOCUMENTS
            ? options.documents
                .searchableBySize(documentIds)
                .filter((document) => document.id !== staleTranscriptId)
            : [];
        const given = givenUpFront(
          [[], scope],
          upFrontTokens(prepared.window),
          passagesOf,
          (passages) => blockOf(passages, session.measure),
        );
        // A summary of each Document too long to give whole reads each one's skim (#894).
        const share = Math.floor(skimTokens(prepared.window) / Math.max(1, scope.length));
        const skims =
          !given && asked.each
            ? scope.flatMap((document) => skimWithin(passagesOf(document.id), share))
            : [];
        // Only Documents given whole count as sent: a skim is a part of each.
        sentDocuments = new Set(
          given?.passages.flatMap((passage) =>
            transcripts.has(passage.documentId) ? [] : [passage.documentId],
          ),
        );
        const shown = given?.passages ?? skims;
        if (shown.length > 0) {
          messages = withBeforeQuestion(
            messages,
            given
              ? blockOf(given.passages, session.show)
              : documentSkimBlock(
                  [...new Set(skims.map((passage) => passage.documentName))],
                  withPassageNotes(session.show(skims), unread),
                ),
          );
          // Someone else wrote a saved web page: given up front, it is read as a search reads it (#78).
          if (shown.some((passage) => passage.documentKind === "web")) {
            contextReasons.push({ via: "read", source: "web-page" });
            textOrigin ??= "web-page";
          }
        }
      }
      // Stopped while waiting, e.g. for consent: send nothing.
      if (finished) return;
      if (consenting) {
        consenting = false;
        showPhase();
      }
      sentAt = Date.now();
      const sharedWindow = heard?.screen;
      const usePicture =
        sharedWindow &&
        (help === "answer"
          ? sharedWindow.mostlyVisual
          : (!help || help === "question") &&
            (sharedWindow.mostlyVisual || sharedWindow.refersToScreen));
      if (sharedWindow && usePicture) {
        if (!readsImages(prepared.capabilities) || !fallbackReadsPictures) {
          if (sharedWindow.firstTextOnlyAnswer()) screenUse = "no-vision";
        } else {
          const picture = sharedWindow.picture();
          if (picture.state === "limit") screenUse = "limit";
          if (picture.state === "sent") {
            const screen = session.pictureOfScreen(picture.id);
            if (screen) {
              prepared = {
                ...prepared,
                model: withSharedScreenPicture(
                  prepared.model,
                  screen,
                  picture.data,
                  sharedWindow.ended,
                  () => {
                    screenUse = "picture";
                  },
                  () => {
                    screenUse = "budget";
                    session.forgetPicture();
                    picture.refund();
                  },
                ),
              };
            }
          }
        }
      }
      const documents: AnswerTools = {
        get documentCount() {
          return session.tools.documentCount;
        },
        // So the model can search again in the Documents' language (see the search Tool).
        documentLanguages: options.documents.searchableLanguages(documentIds),
        unreadDocuments: () => options.documents.unread(documentIds),
        readingDocuments: () => options.documents.reading(documentIds),
        searchDocuments: (query, signal, searchOptions) =>
          session.tools.searchDocuments(query, signal, searchOptions),
        readDocument: (request) =>
          session.tools.readDocument?.(request) ??
          Promise.resolve({
            text: "Document reads are unavailable for this Answer.",
            passageCount: 0,
          }),
        cite: (records, citeOptions) =>
          calculating
            ? citeRecords(records, citeOptions)
            : session.tools.cite(records, citeOptions),
        hasRecord: (marker) => session.tools.hasRecord?.(marker) ?? false,
        owed: (text) =>
          session.tools.owed?.(
            text,
            calculating ? (marker) => figures.figure(marker) !== null : undefined,
          ) ?? { citations: [], figures: [] },
        unfoundQuotes: () => session.tools.unfoundQuotes?.() ?? [],
        correctQuote: (marker, quote) => session.tools.correctQuote?.(marker, quote) ?? false,
        shownPassages: () => session.tools.shownPassages?.() ?? [],
        quoteFound: (passage, quote) => session.tools.quoteFound?.(passage, quote) ?? false,
        wroteIntoMind: () => false,
        setAsideInWords: (text) => setAsideMarksInWords(text, setAsideWords),
        ...(calculating && {
          calculate: calculateFigures,
          figureProblems: () => figures.problems(),
          citeFigures,
        }),
      };
      const watchLoading = async (loaded: () => Promise<boolean | null>) => {
        for (let first = true; !finished && !responded; first = false) {
          const ready = await loaded().catch(() => null);
          if (finished || responded) return;
          if (ready !== false) {
            loading = false;
            showPhase();
            return;
          }
          if (first) {
            loading = true;
            showPhase();
          }
          await new Promise((resolve) => setTimeout(resolve, LOAD_POLL_MS).unref?.());
        }
      };
      // Until a phase is known, the meta line says "Writing…". Without a model to load, it is known now.
      if (prepared.loaded) void watchLoading(prepared.loaded);
      else showPhase();

      const learntKey = modelKey(writtenBy ?? model, prepared);
      const prepareQuick = options.prepareQuickModel;
      let outcome: Outcome = { status: "stopped" };
      const turnChecks: TurnCheck[] = [
        {
          name: "unrecorded-markers",
          check: (text) => {
            if (ids.size() === 0) return null;
            const unrecorded = [...new Set(markersIn(text))].filter(
              (marker) => !session.tools.hasRecord?.(marker),
            );
            return unrecorded.length > 0
              ? { claims: [], note: unrecordedMarkersNote(unrecorded) }
              : null;
          },
        },
      ];
      // A model cites as the write-then-cite list says, whichever way it searches, so it never
      // cites in a way that list didn't admit it to (#1633).
      const writeFirst = options.writesThenCites?.(prepared, flow) ?? false;
      const asksAnew =
        help === "question" ? anewInItsLanguage(context.question, callLanguage) : null;
      const wider =
        input.outputKind &&
        ownRoom(input.outputKind, prepared.window, prepared.capabilities.facts.maxOutput);
      const room = wider && (options.capHolds?.(model, wider) ?? true) ? wider : undefined;
      const events = engine.generate({
        instructions: (mode, { passages, oneReply = false } = {}) =>
          [
            base,
            mode === "no-documents"
              ? scoped && input.emptyScope
                ? EMPTY_SCOPE_NOTE
                : noDocumentsNote(input.emptyScope, library?.total ?? 0)
              : documentInstructions(
                  mode,
                  options.documents.searchableNames(documentIds, LISTED_DOCUMENTS),
                  passages,
                  scoped,
                  calculating,
                  ids.size() > 0,
                  {
                    writeFirst,
                    minds: false,
                    library,
                    given: context.given === true,
                    oneReply,
                  },
                ),
            stillReadingNote(options.documents.reading(documentIds)),
            coverageInstructions(coverage, asked.each, coverageSized),
            meetingInstructions(heard !== null, unmarked, Boolean(heard?.screen?.readings.length)),
            help ? "" : language,
          ]
            .filter(Boolean)
            .join("\n\n"),
        // Button instructions stay with the Question so presses with the same Search scope share
        // the provider's cache (#1634).
        messages: help
          ? withHelp(
              messages,
              [
                meetingHelpInstructions(help, {
                  found: foundAhead,
                  language: options.interfaceLanguage(),
                  callLanguage,
                  asked: context.question,
                }),
                ...(textBehind ? [LIVE_TEXT_BEHIND_NOTE] : []),
              ].join("\n\n"),
            )
          : messages,
        ...(mindRequest && { mind: mindRequest }),
        question: context.question,
        ...(context.meetingFacts && { meetingFacts: context.meetingFacts }),
        ...(context.given && { given: context.given }),
        model: prepared.model,
        ...(thinking === "answer" && {
          modelAfter: (step: RunStep) => {
            if (!step.calls.some((call) => WORKING_TOOLS.has(call.tool))) return undefined;
            harder ??= options
              .prepareModel(model, "careful", preparation)
              .catch((error: unknown) => {
                console.warn(
                  `The Answer's later steps couldn't be asked to think harder, so they go on as they began: ${error instanceof Error ? error.message : String(error)}`,
                );
                return null;
              });
            return harder.then((each) => {
              if (each) careful = true;
              return each?.model;
            });
          },
        }),
        ...(prepareQuick && {
          quickModel: () => prepareQuick(model, prepared, false, preparation),
          ...(context.meetingFacts && {
            ownQuickModel: () => prepareQuick(model, prepared, true, preparation),
          }),
        }),
        documents,
        tools: [],
        toolSet: input.toolSet,
        ...(help &&
          !options.helpFormJudged?.() && { ownLines: (text: string) => helpOwnLines(help, text) }),
        ...(help === "question" && { askedLines: helpAskedLines }),
        ...(asksAnew && { asksAnew }),
        ...(input.outputKind && { outputKind: input.outputKind }),
        thirdParty: contextReasons,
        support: startingSupport(prepared.support, supportByModel.get(learntKey)),
        writeThenCite: writeFirst,
        retrieveFirst: false,
        ...(help && options.answersInOneReply?.(prepared, flow) && { oneReply: true }),
        structuredOutput: givesStructuredOutput(prepared.capabilities),
        takesTemperature: prepared.capabilities.facts.temperature,
        window: room && prepared.window ? withRoom(prepared.window, room) : prepared.window,
        ...(room && { ownRoom: room }),
        ...(prepared.capabilities.facts.maxOutput !== undefined && {
          maxOutput: prepared.capabilities.facts.maxOutput,
        }),
        ...(prepared.capabilities.facts.toolsEveryRequest && { toolsEveryRequest: true }),
        ...(prepared.provider.kind === "openrouter" && {
          forcedToolChoice: prepared.capabilities.facts.forcedToolChoice,
        }),
        retryQuotes: prepared.retryQuotes,
        cacheKey: place.conversationId ?? place.mindId ?? undefined,
        ...(inConversation && { turnChecks }),
        signal: controller.signal,
      });
      // A judge's call counts here as it is made (./judge).
      for await (const event of countingJudges(events, count)) {
        if (finished) break;
        switch (event.type) {
          case "support":
            support = event.support;
            supportByModel.set(learntKey, event.support);
            // The model has begun to answer: it is loaded.
            responded = true;
            showPhase();
            writeSoon();
            break;
          case "phase":
            if (event.phase !== "checking-claims") {
              activity = event.phase;
              showPhase();
            }
            break;
          case "ending":
            if (help === undefined) break;
            ending = true;
            if (timer) clearTimeout(timer);
            timer = null;
            // What the model wrote shows now; while the end's own requests are out it stands.
            if (!write()) finish({ status: "stopped" });
            break;
          case "markers-placed":
            placedMarkers += event.count;
            break;
          case "cited-after-checking":
            citedAfterChecking.count += event.count;
            citedAfterChecking.asked ||= event.asked;
            break;
          case "mind-cut":
            if (read) read = event.share === 0 ? null : { ...read, partial: true };
            readShare = event.share;
            writeSoon();
            break;
          case "documents-dropped":
            sentDocuments?.clear();
            writeSoon();
            break;
          case "quotes-retried":
            quoteRetry = event.retry;
            break;
          case "figures-retried":
            figureRetry = event.retry;
            break;
          case "usage":
            count(event.usage);
            break;
          case "reasoning":
            // Raw chain of thought is dropped: only a provider's own summary is kept.
            if (!prepared.summarizesReasoning) break;
            reasoningStartedAt ??= Date.now();
            if (!event.text) break;
            lastReasoningAt = Date.now();
            reasoning += event.text;
            announce("answer.reasoning", { ...place, answerId, text: event.text });
            writeSoon();
            break;
          case "text-delta":
            responded = true;
            showPhase();
            firstTextAt ??= Date.now();
            markdown += event.text;
            announce("answer.delta", { ...place, answerId, text: event.text });
            writeSoon();
            break;
          case "text-retracted":
            markdown = markdown.slice(0, Math.max(0, markdown.length - event.length));
            if (markdown === "") firstTextAt = null;
            writeSoon();
            break;
          case "tool-call-started": {
            const { provider } = event;
            callStarted({
              id: event.id,
              tool: event.tool,
              source: CARD_SOURCES[provider.kind],
              ...(provider.kind === "connector" && {
                connector: { id: provider.id, name: provider.name },
              }),
              input: event.input,
              status: "running",
              resultCount: null,
            });
            break;
          }
          case "tool-call-finished":
            callFinished(event.id, event.ok, event.resultCount, {
              ...(event.passages && { passages: [...event.passages] }),
              ...(event.error && { error: event.error }),
            });
            break;
          case "read-third-party":
            if (textOrigin === null) {
              textOrigin = event.source;
              writeSoon();
            }
            break;
          case "made-anew":
            session.anew();
            figures.anew();
            recordedFigures.clear();
            recordedQuotes.clear();
            quotesRecorded.clear();
            if (calculated) toolCalls.splice(toolCalls.indexOf(calculated), 1);
            calculated = null;
            writeSoon();
            break;
          case "finished":
            outcome = { status: "done" };
            break;
          case "failed":
            outcome = { status: "failed", error: event.error };
            break;
        }
      }
      finish(outcome);
    };
    inFlow(flow, run).catch((error: unknown) => {
      options.reportError(error);
      finish({ status: "failed", error: classifyProviderError(error) });
    });
  }

  /** An Answer in a conversation: its row, with its Markdown and Citations. */
  const conversationHome = (conversationId: string, answerId: string): AnswerHome => ({
    place: { mindId: null, conversationId },
    write: (answer, outcome) =>
      options.conversations.writeAnswer(answerId, {
        text: answer.markdown,
        citations: answer.citations(),
        figures: answer.figures(),
        analyses: [],
        toolCalls: answer.toolCalls,
        support: answer.support,
        textOrigin: answer.textOrigin,
        read: answer.read,
        steps: answer.steps,
        ...(answer.writtenBy && { model: answer.writtenBy }),
        ...(outcome && {
          outcome: {
            status: outcome.status,
            error: outcome.status === "failed" ? outcome.error : null,
          },
        }),
      }),
  });

  /**
   * The model a Question is answered with, and whether the User has yet to allow its
   * data flow; or why it can't be asked now. A model picked on a provider since
   * removed falls back to the default.
   */
  async function readyModel(
    picked: ChatModelChoice | null,
  ): Promise<{ model: ChatModelChoice; consentNeeded: boolean } | NotAsked> {
    const choice = picked && options.providerExists(picked.providerId) ? picked : undefined;
    const readiness = await options.readiness(choice);
    if (!readiness.ready) return { asked: false, reason: "not-ready", readiness };
    return {
      model: { providerId: readiness.provider.id, modelId: readiness.modelId },
      consentNeeded: readiness.consent === "needed",
    };
  }

  /**
   * The Mind a Question in a conversation reads (#544): the one it was asked from, as it
   * is now; null when there is none it can read.
   */
  function mindToRead(
    mindId: string | null,
    focus: MindFocus | null,
    question: string,
    model: ChatModelChoice | null = null,
  ): MindToRead | null {
    if (mindId === null) return null;
    const name = options.readableMindName(mindId);
    if (name === null) return null;
    const ids = contextCitationsFor(mindId);
    const readsPictures = model === null || options.readsImages?.(model) !== false;
    const reading = content.peek(mindId, (blocks) =>
      readMind(
        blocks,
        name,
        focus,
        blocksNeedDocuments(blocks) ? options.documents.names() : [],
        ids,
        readsPictures,
        undefined,
        missingNumberWords(options.interfaceLanguage()),
      ),
    );
    return { mindId, reading, ids, section: reading.section(MIND_TOKEN_LIMIT, question) };
  }

  /** What an Answer records of the Mind it reads; null when none of it fits. */
  const readOf = (mind: MindToRead | null): AnswerRead | null =>
    mind?.section.text
      ? { mindId: mind.mindId, version: mind.reading.version, partial: mind.section.partial }
      : null;

  const changeStatesOf: ChangeStates = (change) => {
    if (options.readableMindName(change.mindId) === null) {
      return { waiting: 0, accepted: 0, rejected: 0, gone: true };
    }
    return options.content.read(change.mindId, (blocks) => ({
      waiting: waitingChanges(blocks, (each) => each.request === change.request),
      ...(blocks.doc ? decisionsOn(blocks.doc, change.request) : { accepted: 0, rejected: 0 }),
    }));
  };

  /**
   * A help button's Search scope (#3005): its Note's, without another call's Transcript, since a
   * press is about the call in progress; `mindId` null (its Note is gone), without any call's. A
   * typed question keeps them, each marked with its call. With the evaluation's `callsUnmarked`,
   * a press reads them as before.
   */
  const pressScope = (scope: string[] | null, mindId: string | null): string[] | null => {
    if (options.callsUnmarked?.()) return scope;
    const others = new Set(options.otherCallTranscripts?.(mindId) ?? []);
    if (others.size === 0) return scope;
    // Every Document, listed now: another call's Transcript whose Passages come later stays out.
    if (scope === null) {
      return options.documents
        .searchableBySize(null)
        .flatMap((each) => (others.has(each.id) ? [] : [each.id]));
    }
    return scope.some((id) => others.has(id)) ? scope.filter((id) => !others.has(id)) : scope;
  };

  /**
   * Writes the Answer of a Question in a conversation, added or emptied in `turn`, from
   * the messages before it, the Mind it reads and its Search scope as it is now.
   */
  function startInConversation(
    turn: Turn,
    ready: { model: ChatModelChoice; consentNeeded: boolean },
    scope: string[] | null,
    scopeEmpty: boolean,
    mind: MindToRead | null,
    help: CallHelpKind | null,
  ): ConversationAskResult {
    const { conversation, question, answer } = turn;
    const callOnly = help !== null && HELP_DOCUMENTS[help] === null;
    const documentIds = pressOf(help) && mind ? pressScope(scope, mind.mindId) : scope;
    // With no Search scope there is no chosen scope to be empty, listed or not.
    const emptyScope =
      documentIds === scope || scope === null
        ? scopeEmpty
        : documentIds !== null && options.documents.searchableCount(documentIds) === 0;
    // Each press of a help button stands alone: an earlier suggestion would only steer this one. A
    // typed question may follow up on one, so it reads the turns before it.
    const wallId = mind ? options.wall.walledFolder(mind.mindId) : wallOfTurn(turn.question);
    // Earlier turns are judged by the wall alone: one outside this turn's Search scope still counts.
    const readable = readableAcrossWalls(mind?.mindId ?? null, wallId);
    const permitted = readable === null ? null : new Set(readable);
    let walled: Set<string> | undefined;
    const otherSide = (documentId: string) => {
      if (wallId !== null) return permitted?.has(documentId) === false;
      walled ??= new Set(options.wall.walledDocuments());
      return walled.has(documentId);
    };
    const otherFolder = (folderId: string) =>
      wallId === null ? options.wall.walledFolderId(folderId) !== null : folderId !== wallId;
    let turnWall: string | null = null;
    const outsideTurns = new Set<string>();
    const withWalls = turn.earlier.map((message) => {
      if (message.kind === "question") {
        turnWall = wallOfTurn(message);
        if (
          message.scope?.folderIds.some(otherFolder) ||
          message.scope?.documentIds.some(otherSide) ||
          message.quotes.some((quote) => otherSide(quote.documentId))
        ) {
          outsideTurns.add(message.id);
        }
      } else if (message.citations.some((citation) => otherSide(citation.documentId))) {
        outsideTurns.add(message.questionId);
      }
      return { message, wall: turnWall };
    });
    const earlier =
      help !== null && help !== "question"
        ? []
        : withWalls
            .filter(
              ({ message, wall }) =>
                wall !== UNKNOWN_WALL &&
                wall === wallId &&
                !outsideTurns.has(message.kind === "question" ? message.id : message.questionId),
            )
            .map((each) => each.message);
    // A long Mind is cut to what the conversation's Questions are about, the earlier ones too: a
    // follow-up keeps the part the first one found, and so the same start for the prompt cache.
    const asking = [
      ...earlier.flatMap((message) => (message.kind === "question" ? [message.text] : [])),
      question.text,
    ].join("\n");
    const section = callOnly
      ? undefined
      : mind && earlier.length > 0
        ? mind.reading.section(MIND_TOKEN_LIMIT, asking)
        : mind?.section;
    const ids = (callOnly ? null : mind?.ids) ?? contextCitationsFor(mind?.mindId ?? null, wallId);
    // A typed question reads the call's earlier Answers as words, their Citations left out: shown
    // with ids, a fact it gives again was kept by id, which Claude Haiku 5.5 marked and didn't
    // record, and the request to cite again that followed was answered instead (#2925). Its facts
    // are cited from what is found for it, as a button's are.
    const read =
      help === "question"
        ? earlier.map((message) =>
            message.kind === "answer" ? { ...message, citations: [] } : message,
          )
        : earlier;
    const contextDocuments = messagesNeedDocuments(read)
      ? options.documents.names().filter((document) => !otherSide(document.id))
      : [];
    const { context, origins } = conversationContextOf(read, question.text, {
      mind: section,
      documents: contextDocuments,
      mindNames: options.readableMindName,
      changeStates: changeStatesOf,
      onScreen: [],
      scopeLine: "",
      ids,
      pictures: [],
    });
    const requestOf = (reading: MindReading, kept: MindCut): RequestMind => ({
      text: kept.text,
      selection: kept.selection,
      ...(kept.pictures?.length && { pictures: kept.pictures }),
      cut: (tokens, withSelection) => reading.section(tokens, asking, withSelection),
      ...(kept.selection &&
        reading.selection !== kept.selection && {
          wholeSelection: reading.selection,
        }),
    });
    start({
      home: conversationHome(conversation.id, answer.id),
      answerId: answer.id,
      questionId: question.id,
      model: ready.model,
      context,
      ids,
      contextReasons: [
        ...(section?.origins ?? []).map((source) => ({ via: "mind" as const, source })),
        ...origins.map((source) => ({ via: "context" as const, source })),
      ],
      ...(mind &&
        section && {
          mind: {
            read: readOf(mind),
            request: requestOf(mind.reading, section),
            share: section.share,
            within: (tokens: number) => {
              if (estimateTokens(section.text) + estimateTokens(section.selection) <= tokens)
                return null;
              const smaller = mind.reading.section(tokens, asking);
              return {
                context: conversationContextOf(read, question.text, {
                  mind: smaller,
                  documents: contextDocuments,
                  mindNames: options.readableMindName,
                  changeStates: changeStatesOf,
                  onScreen: [],
                  scopeLine: "",
                  ids,
                  pictures: [],
                }).context,
                request: requestOf(mind.reading, smaller),
                share: smaller.share,
              };
            },
          },
        }),
      documentIds,
      scoped: question.scope !== null && hasSearchScope(question.scope),
      emptyScope,
      consentNeeded: ready.consentNeeded,
      toolSet: "documents",
      ...(mind && { listening: () => options.liveTranscript(mind.mindId, question.text) }),
      ...(mind && options.noteCall?.(mind.mindId)?.live && { callIn: mind.mindId }),
      ...(help && { help }),
      conversation: { mindId: mind?.mindId ?? null, wallId },
    });
    return {
      asked: true,
      conversation,
      questionId: question.id,
      answerId: answer.id,
    };
  }

  /**
   * The Documents of a Search scope as it is now, and whether it covers none to search. `focusOnly`:
   * `mindId` is the Note in focus, not the Note a Question is written in.
   */
  const scopeNow = (
    scope: SearchScope | null,
    mindId: string | null,
    wallId?: string | null,
    focusOnly = false,
  ) => {
    let documentIds: string[] | null;
    if (wallId === UNKNOWN_WALL) documentIds = [];
    else if (wallId) {
      // A Folder picked inside the wall (the Library's nested one) stays that Folder, not its wall (#2529).
      const inside = scope !== null && options.wall.scopeInsideWall(scope, wallId);
      documentIds = options.wall.resolveScope(inside ? scope : folderScope(wallId), mindId);
    } else {
      const resolved = options.wall.resolveScope(scope ?? NO_SCOPE, mindId);
      const unscoped =
        scope && hasSearchScope(scope)
          ? null
          : (options.unscopedDocuments?.(mindId, focusOnly) ?? null);
      documentIds =
        resolved === null
          ? unscoped
          : unscoped === null
            ? resolved
            : resolved.filter((id) => unscoped.includes(id));
    }
    const emptyScope = documentIds !== null && options.documents.searchableCount(documentIds) === 0;
    return { documentIds, emptyScope };
  };

  return {
    /**
     * Asks a call-help Question in a conversation. Its turn is committed before
     * model readiness is awaited, so a quit can't lose it. A turn whose model
     * can't be asked is discarded without being published.
     */
    async askInConversation(question: QuestionInput): Promise<ConversationAskResult> {
      const scope = options.wall.searchedScope(question.scope, question.mind?.id ?? null);
      const answerModel =
        question.model && options.providerExists(question.model.providerId)
          ? question.model
          : options.defaultModel();
      const mind = mindToRead(
        question.mind?.id ?? null,
        question.focus,
        question.text,
        answerModel,
      );
      // A question typed in the call's panel is no press, whatever its words (#2925).
      const pressed =
        mind && !question.kept
          ? pressOf(options.meetingHelp?.(mind.mindId, { text: question.text }) ?? null)
          : null;
      const added = options.conversations.add(
        { ...question, scope, quotes: [] },
        answerModel,
        readOf(mind),
        false,
        (folderId) => {
          if (mind) return options.mindFolder(mind.mindId) ?? "";
          if (scope === null) return folderId ?? "";
          return scope.folderIds.length === 1 &&
            scope.tagIds.length === 0 &&
            scope.documentIds.length === 0
            ? (scope.folderIds[0] ?? "")
            : "";
        },
        pressed,
      );
      const { turn } = added;
      question.kept?.(turn.question.id);
      // Taken as it is asked: a call that stops while the model gets ready doesn't make it another.
      const asked = mind ? (options.meetingHelp?.(mind.mindId, turn.question) ?? null) : null;
      let published = false;
      try {
        const ready = await readyModel(question.model);
        if ("asked" in ready) {
          options.conversations.discard(added);
          return ready;
        }
        const readyMind = mindToRead(
          question.mind?.id ?? null,
          question.focus,
          question.text,
          ready.model,
        );
        // The Documents can change while readiness waits: search them as they are now.
        const { documentIds, emptyScope } = scopeNow(
          scope,
          question.mind?.id ?? null,
          readyMind ? null : wallOfTurn(added.turn.question),
          true,
        );
        const help = readyMind ? asked : null;
        const readyTurn = options.conversations.restartAnswer(
          turn.answer.id,
          ready.model,
          readOf(readyMind),
          false,
          undefined,
          pressOf(help),
        );
        options.conversations.publish(readyTurn);
        published = true;
        return startInConversation(readyTurn, ready, documentIds, emptyScope, readyMind, help);
      } catch (error) {
        if (!published) options.conversations.discard(added);
        throw error;
      }
    },

    /** Stops an Answer of a conversation being written, keeping what it has. */
    stopInConversation(input: unknown): void {
      if (!isRecord(input))
        throw new InvalidInputError("stopConversationAnswer expects an object.");
      const conversationId = parseId(input.conversationId, "A conversation id");
      const answerId = parseId(input.answerId, "An Answer id");
      const generation = active.get(answerId);
      if (generation?.home.place.conversationId === conversationId) {
        generation.finish({ status: "stopped" });
      }
      if (judgements.get(answerId)?.conversationId === conversationId) endJudgement(answerId);
    },

    /**
     * Judges again the sentences of an ended Answer whose Citations are not checked (#2311): Check
     * again on such a Citation's card. Resolves once each has a result.
     */
    async checkAnswerAgain(input: unknown): Promise<void> {
      const { answerId, question } = options.conversations.questionOf(input);
      const stored = options.conversations.answer(answerId);
      if (!stored || stored.status === "streaming") return;
      const answer = withOtherCalls(question, stored);
      const relabelled = answer.citations.some(
        (citation, index) => citation.checkReason !== stored.citations[index]?.checkReason,
      );
      if (!answer.citations.some(checkedAgain)) {
        if (relabelled)
          options.conversations.writeCitations(answerId, answer.text, answer.citations);
        return;
      }
      const limit = isRecord(input) ? moneyOf(input.limit) : null;
      const documentIds = judgedScope(question, answer);
      // The sentences judged again lose the ✓ an earlier check gave them, on every Citation they
      // cite, until this judgement passes them again (#2847).
      const again = new Set(answer.citations.filter(checkedAgain).map((each) => each.marker));
      const rejudged = new Set(
        citedSentences(answer.text, answer.figures, answer.citations)
          .filter((each) => !each.calculated && each.markers.some((marker) => again.has(marker)))
          .flatMap((each) => each.at),
      );
      const taken = new Map<number, number[]>();
      const waiting = answer.citations.map((citation): MarkedCitation => {
        const { passedAt: earlier, ...rest } = citation;
        const kept = (earlier ?? []).filter((at) => !rejudged.has(at));
        const off = (earlier ?? []).filter((at) => rejudged.has(at));
        if (off.length > 0) taken.set(citation.marker, off);
        return {
          ...rest,
          ...(checkedAgain(citation) && { check: "checking" }),
          ...(kept.length > 0 && { passedAt: kept }),
        };
      });
      if (!options.conversations.writeCitations(answerId, answer.text, waiting)) return;
      await judgeAnswer(
        { ...answer, citations: waiting },
        judgedMind(question),
        documentIds,
        limit ?? undefined,
        taken,
        callOfQuestion(question, answer),
      );
    },

    /**
     * What judging an ended Answer's sentences whose Citations are not checked would cost, as
     * Check the rest asks it (#2311); null when nothing is left to judge. Sends nothing.
     */
    async estimateAnswerCheck(input: unknown): Promise<RunEstimate | null> {
      const { answerId, question } = options.conversations.questionOf(input);
      const stored = options.conversations.answer(answerId);
      if (!stored?.model || stored.status === "streaming") return null;
      const answer = withOtherCalls(question, stored);
      const waiting = new Set(answer.citations.filter(checkedAgain).map((each) => each.marker));
      if (waiting.size === 0) return null;
      const estimate =
        (await options.estimateAnswerCheck?.({
          text: answer.text,
          citations: answer.citations,
          figures: answer.figures,
          waiting,
          mindId: judgedMind(question),
          documentIds: judgedScope(question, answer),
          model: stored.model,
        })) ?? null;
      if (estimate?.billing !== "per-token" || !estimate.upTo?.cost) return estimate;
      const most = estimate.upTo.cost;
      // Up to the next cent: the limit it is checked within is never below a request's sum.
      const amount = Math.ceil(most.amount * 100) / 100;
      return { ...estimate, upTo: { ...estimate.upTo, cost: { ...most, amount } } };
    },

    /**
     * Fills a Meeting's notes in (#142) as a check Run kept nowhere: from the
     * Transcript's `passages`, shown with the Question, its Search scope `documentIds`. Its
     * Citations are checked as any Answer's. The model is ready and allowed already.
     */
    answerMeetingFill(input: {
      context: QuestionContext;
      passages: WindowedPassage[];
      documentIds: string[];
      model: ChatModelChoice;
      signal: AbortSignal;
    }): Promise<CellAnswer> {
      const answerId = randomUUID();
      return new Promise<CellAnswer>((resolve) => {
        start({
          home: {
            place: { mindId: null },
            write(answer, outcome) {
              if (outcome) {
                resolve({
                  status: outcome.status,
                  markdown: answer.markdown,
                  blocks: answer.blocks(),
                  citations: answer.citations(),
                  changedScale: null,
                  error: outcome.status === "failed" ? outcome.error : null,
                });
              }
              return true;
            },
          },
          answerId,
          questionId: answerId,
          model: input.model,
          context: input.context,
          contextReasons: [],
          documentIds: input.documentIds,
          emptyScope: false,
          consentNeeded: false,
          outside: true,
          toolSet: "check",
          outputKind: "meeting-fill",
          thinking: "answer",
          task: true,
          transcript: input.passages,
        });
        const stop = () => active.get(answerId)?.finish({ status: "stopped" });
        if (input.signal.aborted) stop();
        else input.signal.addEventListener("abort", stop, { once: true });
      });
    },

    /** Stops every Answer being written in a conversation, and its sentences' judgements, e.g. before it is deleted. */
    stopConversation(conversationId: string): void {
      for (const generation of [...active.values()]) {
        if (generation.home.place.conversationId === conversationId) {
          generation.finish({ status: "stopped" });
        }
      }
      for (const [answerId, judgement] of [...judgements]) {
        if (judgement.conversationId === conversationId) endJudgement(answerId, true);
      }
    },

    /** Call before a Mind is opened: Answers a quit or crash left "streaming" become "stopped". */
    settleOrphans,

    /**
     * Local mode just turned on: stops every Answer being written by a model that isn't on
     * this computer, keeping what was written. It ends as failed with the "local-mode"
     * reason, so the Answer says why. Such a model's judgements of sentences end: not checked.
     */
    async stopCloud(): Promise<void> {
      for (const [answerId, { model }] of [...judgements]) {
        if (!model) continue;
        const readiness = await options.readiness(model);
        if (!readiness.ready && readiness.reason === "local-mode") endJudgement(answerId);
      }
      for (const generation of [...active.values()]) {
        const readiness = await options.readiness(generation.model);
        if (readiness.ready || readiness.reason !== "local-mode") continue;
        generation.finish({
          status: "failed",
          error: {
            kind: "local-mode",
            message: "Stopped: everything stays on this computer.",
          },
        });
      }
    },

    /**
     * Stops every Answer, keeping what was written, and every judgement, e.g. when the app quits:
     * its waiting Citations are left for the next start, which finds them not checked.
     */
    stopAll(): void {
      for (const generation of [...active.values()]) generation.finish({ status: "stopped" });
      for (const answerId of [...judgements.keys()]) endJudgement(answerId, true);
    },
  };
}
