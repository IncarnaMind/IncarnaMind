/**
 * Asking Questions (ADR-0007): the core builds the Question context, has the
 * Answer engine stream an Answer, and writes it as it arrives, right after its
 * Question, so every window sees it grow: its text, its Citations (see
 * ./citations), and the Tools it called (searches, and the Skills it used). An
 * Answer has one of two homes: its Mind's Yjs document, or one of the
 * assistant's conversations (../conversations, ADR-0017), whose rows keep its
 * Markdown and Citations. It also pushes the Answer event stream for UI state
 * and the evaluation.
 *
 * Skills: the instructions list the enabled Skills' names and descriptions,
 * and the model loads one with `use_skill` when it needs it. A Skill the
 * Question forces is loaded up front, and shown as a Tool call too.
 *
 * Connector Tools and Skill scripts (`run_skill_script`, see
 * ../skills/scripts) go through one gate, which the Run engine awaits before
 * each call (see ../runs/engine): approvals decide from the call's Effects
 * whether it asks first (see ../approvals). One that asks pauses the Answer
 * there until the User decides; the call's card records the decision. A
 * denied call isn't made: the model is told so, and the Answer carries on. A
 * script's card also keeps how the run ended and what it wrote. Stopping the
 * Answer stops a running script.
 *
 * A Question in a conversation reads the Mind it was asked from (#544), as
 * it is when the Answer is written, where the User was in it first (./context,
 * `readMind`); the Answer records which Mind it read, and its version.
 *
 * Third-party text (CONTEXT.md, #78): an Answer whose Question context holds
 * text someone else wrote (Blocks, or earlier Answers, with a third-party
 * origin), or whose Run reads a saved web page, asks before a call that writes
 * or sends data, even where the User chose "always"; its approval request
 * says why. The Answer keeps where that text came from (beside a Mind's
 * Blocks, `MIND_TEXT_ORIGINS_FIELD`, or on a conversation's Answer), so a
 * later Question with the Answer in its context counts as having read it too.
 *
 * A Question with a Search scope searches only the Documents it covers,
 * resolved when the Question is asked (or its Answer regenerated), and the
 * instructions name only those. When the scope covers no Document with
 * Passages, the Answer says so, and nothing is searched or sent.
 *
 * Everything here depends on the `AnswerEngine` port, not on the AI SDK.
 */
import { randomUUID } from "node:crypto";
import type * as Y from "yjs";
import { asGenerated } from "../../shared/aiText";
import { withAnalysisPictures } from "../../shared/analysisPictures";
import {
  analysisTablesOf,
  countBoundTables,
  withAnalysisTables,
} from "../../shared/analysisTables";
import {
  hasText,
  markersIn,
  pageBlocks,
  withAnswerChecks,
  withCalculatedFigures,
} from "../../shared/answerBlocks";
import { ANSWER_CHECKING_LIMIT } from "../../shared/answerChecking";
import { runsByDefault } from "../../shared/approvalRules";
import { appliedAsAsked, appliedRequests } from "../../shared/askedChanges";
import { PICTURE_DATA_URL, quoteKey } from "../../shared/askedQuote";
import { citationNode, withCitations } from "../../shared/blockJson";
import { placeCitationsInBlocks } from "../../shared/citationStop";
import { type LiveDocument, shownDocumentName } from "../../shared/citations";
import { type CitedSentence, citedSentences } from "../../shared/citedSentences";
import { sameWords, yoursLine } from "../../shared/commands";
import { FIGURE_MARKER, withFigures, withFigureText } from "../../shared/figureMarkers";
import { figureRunsOfAnswer, installFigureRuns } from "../../shared/figureRuns";
import { readFigures } from "../../shared/figures";
import { helpLayout, helpReplyRead } from "../../shared/helpReplyRead";
import { type MessageKey, type MessageParams, translate } from "../../shared/i18n";
import {
  citationLocation,
  englishLocation,
  englishPlace,
  parseLocation,
} from "../../shared/locations";
import { holdsNothing, madeByAnswer } from "../../shared/madeMind";
import { linkTableSources } from "../../shared/markdownTables";
import { escapeMarkdownText } from "../../shared/markdownText";
import { type CallHelpKind, HELP_SHAPE, type MeetingHelpKind } from "../../shared/meetingHelp";
import {
  MISSING_NUMBER_REFUSED,
  missingNumberWords,
  withMissingNumbers,
} from "../../shared/missingNumbers";
import {
  linkKnownSources,
  type NamedSource,
  namesOneOf,
  sourcesAsText,
} from "../../shared/namedSources";
import { decisionsOn, resolveProposals, waitingChanges } from "../../shared/proposals";
import { moneyOf } from "../../shared/readBudget";
import {
  filingFolder,
  folderScope,
  hasSearchScope,
  NO_SCOPE,
  type ScopeKind,
  searchScopeOf,
} from "../../shared/searchScope";
import { comparableSentence } from "../../shared/sentences";
import { normaliseText } from "../../shared/text";
import { setTextOrigin } from "../../shared/textOrigins";
import { unbackedCommandNotes, unrunToolNotes } from "../../shared/unrunTools";
import type { AnalysisRuntime } from "../adapters";
import {
  chartsPlacedIn,
  figuresLeftOut,
  withAnalysisResults,
  withEveryChartPlaced,
} from "../analysis/markers";
import { createAnalysisRecorder } from "../analysis/recorder";
import { analysisTool } from "../analysis/tool";
import {
  ANSWER_BLOCK,
  type AnalysisCall,
  type AnswerAnalysis,
  type AnswerAttributes,
  type AnswerPhase,
  type AnswerPlace,
  type AnswerSteps,
  type AnswerToolCall,
  type AnswerUsage,
  type ApprovalReadText,
  type AskedFrom,
  type AskedQuote,
  type AskResult,
  BLOCK_ID_ATTRIBUTE,
  type CalculatedFigure,
  type ChatModelChoice,
  type ChatReadiness,
  type Citation,
  type CitationRecheck,
  type CitationSupport,
  type CitedSelection,
  CLAIMED_COMMANDS,
  type ClaimedChange,
  type ClaimedCommand,
  type ClaimedTool,
  type CommandDone,
  type CommandProblem,
  type CommandsFound,
  type ConversationAnswer,
  type ConversationAskResult,
  type ConversationMessage,
  type ConversationQuestion,
  type CoreEventName,
  type CoreEvents,
  type Effect,
  type ExternalService,
  type FigureRetry,
  type MarkedCitation,
  type MarkedFigure,
  MIND_CONTENT_FIELD,
  type MindChange,
  type MindFocus,
  type MindProblem,
  type Money,
  type ProviderError,
  QUESTION_BLOCK,
  type QuoteRetry,
  type RunEstimate,
  type SearchScope,
  type SkillAvailability,
  type SkillScriptRun,
  type ThirdPartyReason,
  type ThirdPartySource,
  type ToolCallApproval,
  type UncalculatedFigure,
  type UncitedCheck,
  type UnreadFile,
  type UserAnswer,
  type UserQuestion,
  type UserQuestionRequest,
  type WebPageCall,
} from "../api";
import type { CallToDecide, ToolCallToApprove } from "../approvals";
import type {
  AddedTurn,
  AnswerRead,
  AnswerWrite,
  QuestionInput,
  RetryOrigin,
  Turn,
} from "../conversations";
import type { WindowedPassage } from "../documents/search";
import { detectLanguage } from "../documents/textLanguage";
import { ChatNotReadyError, InvalidInputError, isRecord, NotFoundError } from "../errors";
import type { createEventHub } from "../events";
import type { ExecAccess } from "../execution";
import { LANGUAGES, type Language } from "../language";
import type { MindContent } from "../mindContent";
import { plainText } from "../mindText";
import type { Changes } from "../proposals/apply";
import { docOf } from "../proposals/merge";
import { proposeBlocks } from "../proposals/write";
import {
  givesStructuredOutput,
  offersAnalysis,
  calculates as offersCalculate,
  offersCode,
  offersWorkbookTools,
  readsImages,
} from "../providers/capabilities";
import type { AnswerFlow } from "../providers/catalog/answerPaths";
import type { ThinkingKind } from "../providers/catalog/types";
import type { PreparedChatModel } from "../providers/chat";
import { type GaveWay, refusedGoesTo } from "../providers/modelRefusal";
import { type ModelCallKind, ownRoom, withRoom } from "../providers/outputLimits";
import { classifyProviderError } from "../providers/providerErrors";
import type { WebResult } from "../providers/webSearch";
import { messageReference } from "../references";
import type { CodeRunner } from "../runCode";
import { runCodeTool } from "../runCode/tool";
import { currentTask } from "../runs/current";
import type { GateDecision, RunStep, TokenUsage } from "../runs/engine";
import type { RepliesOut } from "../runs/replies";
import { pendingWaits, REPLY_WAIT_LIMIT_MS, waitingOnLimits } from "../runs/requestWait";
import type { SkillScript, SkillSession } from "../skills";
import {
  parseScriptArgs,
  type ScriptToRun,
  scriptNotRun,
  scriptResultText,
  toldTheModel,
} from "../skills/scripts";
import { scriptCallInput, skillTools } from "../skills/tools";
import { type PaceTimers, realTimers } from "../sources/pace";
import { inFlow, inStep } from "../timing/flows";
import {
  ANALYSIS_TOOLS,
  ASK_TOOLS,
  COMMAND_TOOLS,
  DOCUMENT_TOOLS,
  MIND_TOOLS,
  SKILL_TOOLS,
  type Tool,
  type ToolCallContext,
  type ToolProvider,
  type ToolProviderKind,
} from "../tools";
import { askTool } from "../tools/asks";
import type { Findable } from "../tools/commands/find";
import type { CommandWindow } from "../tools/commands/offered";
import { proposedText } from "../tools/commands/organize";
import { type CommandRename, renamesIn } from "../tools/commands/policy";
import type { CommandsHost } from "../tools/commands/run";
import type { CommandSteps } from "../tools/commands/steps";
import { proposedTagsText } from "../tools/commands/tagWithAi";
import { commandTools } from "../tools/commands/tools";
import {
  type MindsForTools,
  type MindToolsOptions,
  mindTools,
  partSpan,
} from "../tools/minds/tools";
import { type SavedPage, webTools } from "../tools/web/tools";
import { formulaCells } from "../workbooks/formulaCells";
import { workbookTools } from "../workbooks/tool";
import type { WorkWall } from "../workWall";
import {
  contentHash,
  createElement,
  findBlock,
  isEdited,
  type NodeJSON,
  nodeOf,
  syncContent,
  textAttribute,
  topLevelBlocks,
} from "./blocks";
import { answerLanguage, whole } from "./calculations";
import { type ChangedScale, changedScale, changedScaleNote } from "./changedScale";
import {
  type AnswerCheckInput,
  type JudgementCut,
  type JudgementStop,
  judgedMarkers,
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
  askAgainNote,
  unbackedClaims as claimsNoCallMade,
  unmadeFixesNote,
} from "./claimedChanges";
import { unmadeFixesIn } from "./claimedFixes";
import { unrunToolClaims, unrunToolsNote } from "./claimedTools";
import { holdBack } from "./claimStream";
import {
  type AskedPicture,
  askedText,
  conversationContext,
  conversationContextOf,
  estimateTokens,
  MIND_TOKEN_LIMIT,
  type MindCut,
  type MindReading,
  type MindSection,
  QUESTION_CONTEXT_TOKEN_BUDGET,
  type QuestionContext,
  questionContextOf,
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
  coverageNudge,
  coverageOf,
  documentsAsked,
  namedCoverageOf,
  type SizedDocument,
} from "./coverage";
import {
  documentSkimBlock,
  documentTextBlock,
  givenUpFront,
  OPENING_TOKEN_LIMIT,
  openingWithin,
  SMALL_SCOPE_DOCUMENTS,
  skimTokens,
  skimWithin,
  upFrontTokens,
  withoutOverlap,
} from "./documentText";
import type {
  AnswerEngine,
  AnswerSearchOptions,
  AnswerTools,
  CitationRecordInput,
  CiteOptions,
  DocumentLanguage,
  GatedCall,
  ToolSet,
} from "./engine";
import { type FoundForSentence, withFoundCitations } from "./foundCitations";
import { helpAskedLines } from "./helpCitations";
import { countingJudges } from "./judge";
import {
  type LiveTranscript,
  listenedTokens,
  newestWithin,
  unconfirmedText,
  withBeforeQuestion,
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
  languageSaid,
  meetingHelpInstructions,
  newestSaid,
  withFound,
  withHelp,
} from "./meetingHelp";
import { createPlainCalculator } from "./plainCalculator";
import { createPrintedNumbers } from "./printedNumbers";
import {
  analysisInstructions,
  answerInstructions,
  CALL_SCOPE_NOTE,
  CALL_TAGS,
  codeInstructions,
  commandInstructions,
  connectorInstructions,
  documentInstructions,
  emptyMindNote,
  exampleNote,
  LISTED_DOCUMENTS,
  LISTED_MINDS,
  type LibraryDocuments,
  type ListedDocuments,
  languageInstruction,
  loadedSkillText,
  meetingInstructions,
  mindInstructions,
  mindsLine,
  onScreenLine,
  selectedTextBlock,
  signInNeededInstructions,
  skillInstructions,
  skillLanguageNote,
  skillSetsLanguage,
  sourcesInstructions,
  stillReadingNote,
  THIS_DOCUMENT_RULE,
  unplacedWorkbookFiguresNote,
  unrecordedMarkersNote,
  webInstructions,
  withPassageNotes,
  workbookInstructions,
  workingCopyNote,
} from "./prompt";
import { quotedWordsIn, withoutQuotationMarks } from "./quotedWords";
import { readKinds } from "./readKinds";
import { nameScope, type ScopeSource, SEARCH_SCOPE_RULE, scopeLines } from "./scopeLine";
import { withSharedScreenPicture } from "./sharedScreenPicture";
import { setAsideMarksInWords } from "./sheetRows";
import type { ChangeStates } from "./toolRecord";
import type { TurnCheck } from "./turnChecks";

export type { AnswerDocuments } from "./citations";
export { createAiSdkAnswerEngine } from "./engine";

/**
 * How often a streaming Answer is written into its Mind: often enough to look
 * live, seldom enough not to store one Yjs update per token.
 */
const ANSWER_WRITE_INTERVAL_MS = 50;

/** The commands that only propose, whose reply the app writes (#1569, #2339). */
const PROPOSES: ReadonlySet<string> = new Set(["documents.organize", "documents.tagWithAi"]);

/** The Tools an Answer calls to work a figure out: once it calls one, its later steps think harder (#3462). */
const WORKING_TOOLS: ReadonlySet<string> = new Set([
  DOCUMENT_TOOLS.calculate,
  ANALYSIS_TOOLS.run,
  ANALYSIS_TOOLS.code,
]);

type Outcome = { status: "done" | "stopped" } | { status: "failed"; error: ProviderError };

interface Generation {
  home: AnswerHome;
  /** The model writing it. */
  model: ChatModelChoice;
  /** Writes what has arrived with the final status, now. Later calls do nothing. */
  finish(outcome: Outcome): void;
  /** A Task's work (a comparison table's cell): its Task, not the Answer, holds background work back. */
  task: boolean;
}

/**
 * Where an Answer is written as it streams: into its Mind's Yjs document, or into
 * a conversation's rows (ADR-0017). `place` is what its events and approval
 * requests say.
 */
interface AnswerHome {
  place: AnswerPlace;
  /** Writes the Answer as it stands; false when it is gone (or its Mind or conversation is). */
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
  /** Each Document its model was given anything of, by id: what its text may say, cited or not. */
  documentsRead(): string[];
  /** Its calculated figures, in the order of their markers in the text, each once. */
  figures(): MarkedFigure[];
  /** The Analyses it ran, in order (#447). */
  analyses: AnswerAnalysis[];
  /** An amount it writes at another scale than its Citations give it (see ./changedScale). */
  changedScale(): ChangedScale | null;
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

/** The Mind a Question in a conversation reads, as read when it was asked (or its Answer regenerated). */
interface MindToRead {
  mindId: string;
  reading: MindReading;
  /** The ids its Citations read with, which the Answer's `cite` takes (#1800). */
  ids: ContextCitations;
  /** What of it the Question context holds, before the model is known: at most `MIND_TOKEN_LIMIT` tokens. */
  section: MindSection;
}

/**
 * How much of a Mind a Question in the assistant reads whole (#564): a
 * quarter of a cloud model's window, at most `MIND_TOKEN_LIMIT` tokens; for a
 * model in Ollama, as much as its own window holds once the rest of the
 * request is in (see ./window); the old Question context budget when the
 * model's window isn't known.
 */
function mindLimit(prepared: PreparedChatModel): number {
  if (!prepared.window) return QUESTION_CONTEXT_TOKEN_BUDGET;
  if (prepared.provider.kind === "ollama") return MIND_TOKEN_LIMIT;
  return Math.min(MIND_TOKEN_LIMIT, Math.floor(prepared.window.tokens / 4));
}

/** What Answers need of the assistant's conversations (see ../conversations). */
export interface AnswerConversations {
  /** Writes an ended Answer's Tool calls again, one updated since; false if it is gone. */
  writeToolCalls(answerId: string, toolCalls: readonly AnswerToolCall[]): boolean;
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
    input: Omit<QuestionInput, "onScreen" | "commands">,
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
  /** The Question of an Answer, and the Tool calls it made, to write the Answer again; what is on screen now. */
  questionOf(input: unknown): {
    answerId: string;
    question: ConversationQuestion;
    toolCalls: AnswerToolCall[];
    onScreen: string[];
    commands: CommandWindow | null;
    /** The model the caller chose to write it with instead of the Question's own (#1848). */
    model: ChatModelChoice | null;
  };
  /** Keeps a Question on the model its Answer is written with now, so Regenerate goes on with it. */
  setQuestionModel(questionId: string, model: ChatModelChoice): ConversationQuestion | null;
  /** Takes the Search scope off a Question: its Answers search every Document (#748). */
  clearScope(questionId: string): ConversationQuestion | null;
  /**
   * Empties an Answer, where it is, to write it again, reading `read`; with `origin`, records it
   * on the Question in the same transaction, so an interrupted Try again keeps both as they were.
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
type NotAsked = Extract<AskResult, { reason: "not-ready" | "skill-unavailable" }>;

/**
 * An Answer written for an outside agent (see `answerOutside`): its Markdown
 * with Citation markers and its Citations, each checked; or why it wasn't
 * asked: the default chat model isn't ready, Local mode keeps the Question
 * from a model off this computer, or the User has yet to allow the model.
 */
export type OutsideAnswer =
  | { asked: false; reason: "not-ready" | "consent-needed" | "local-mode" }
  | {
      asked: true;
      status: "done" | "stopped" | "failed";
      /** With its calculated figures written in as their shown text. */
      markdown: string;
      citations: MarkedCitation[];
      /** Each Document its model was given anything of, by id, cited or not. */
      read: string[];
      error: ProviderError | null;
      /** Where the Question went: the chat model's service; null for a model on this computer. */
      service: ExternalService | null;
    };

/** A comparison table's cell as written (see `answerCell`). */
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

/**
 * The smallest window offered Find sources' and web search's Tools (#3462): at 8,192 tokens they
 * would cut what an Answer can write by about 30%. The Library's Find sources stays.
 */
const OUTSIDE_TOOLS_WINDOW = 16_384;

// With nothing to search, a model wrote what a Document says, uncited, into the User's Mind and
// blamed its Tools (#1359).
const NOTHING_TO_CITE =
  "That is why no Tool searches or cites Documents in this Answer; none failed, so never say a Tool is unavailable. Answer from the Note you read, the conversation and the request itself. When the request needs what a Document says (to quote, cite, summarise or compare it), write nothing into a Note and never state what a Document says: answer in one sentence, in the User's language, giving that reason.";

/** Tells the model its Question's Search scope holds no Documents, so it answers from what it has (#748). */
const EMPTY_SCOPE_NOTE = `The User limited this Question to a Search scope (Folders, Tags or Documents) that holds no Documents, so there is nothing to search. ${NOTHING_TO_CITE} The line under your Answer offers to search all their Documents instead.`;

// Told only this, models took a Mind the User named for a Document and wrote nothing (#1790).
const MINDS_ARE_NOT_DOCUMENTS = "Their Notes aren't Documents: read_mind reads one they name.";

const noDocumentsNote = (examples: boolean, library: number) =>
  `None of the User's own Documents can be searched yet${examples ? " (the examples IncarnaMind made aren't theirs)" : ""}, so there is nothing to search.${library > 0 ? ` The User's Library holds ${library} Document${library === 1 ? "" : "s"} in all: never say it holds fewer than ${library}.` : ""} ${NOTHING_TO_CITE} They can add Documents to the Library.`;

const changesAMind = (change: MindChange) =>
  change.created || change.revised === true || change.proposals > 0;

const touchedIn = (messages: readonly ConversationMessage[]): string[] =>
  messages.flatMap((message) =>
    message.kind === "answer"
      ? message.toolCalls.flatMap((call) =>
          call.mindChange && changesAMind(call.mindChange) ? [call.mindChange.mindId] : [],
        )
      : [],
  );

function lastAnswerOf(
  conversationId: string,
  earlier: readonly ConversationMessage[],
  filedIn: (scope: SearchScope | null, askedFrom: AskedFrom | null) => string | null,
  language: Language,
): MindToolsOptions["lastAnswer"] {
  const at = earlier.findLastIndex((message) => message.kind === "answer");
  const answer = earlier[at];
  if (answer?.kind !== "answer") return null;
  const question = earlier.slice(0, at).findLast((message) => message.kind === "question");
  // Put into a Note as it is, a claim of a Tool that didn't run keeps its line (#1796), and so
  // does one of something in the app that wasn't done (#2407).
  const said = (key: MessageKey, params?: MessageParams) => translate(language, key, params);
  const blocks = [
    ...withAnswerChecks(pageBlocks(answer), answer, question?.scope ?? null),
    ...unrunToolNotes(said, answer.steps),
    ...unbackedCommandNotes(said, answer.steps),
  ];
  if (!hasText(blocks)) return null;
  return {
    blocks,
    origin: { from: messageReference(conversationId, answer.id), question: question?.text ?? "" },
    folderId: question?.kind === "question" ? filedIn(question.scope, question.askedFrom) : null,
    answer: { id: answer.id, analyses: answer.analyses },
  };
}

export interface AnswersOptions {
  content: MindContent;
  /** The one way a change reaches a Mind (../proposals/apply). */
  changes: Changes;
  events: ReturnType<typeof createEventHub>;
  engine: AnswerEngine;
  /** Throws `NotFoundError` unless the Mind exists; returns its id. */
  requireMind(mindId: unknown): string;
  mindExists(mindId: string): boolean;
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
   * An Answer's sentences with Citations, checked against what they cite before it ends (#2311):
   * each checked marker's result; null when none could be checked.
   */
  checkAnswer?(input: AnswerCheckInput): Promise<Map<number, SupportResult> | null>;
  /** What judging an Answer's sentences would cost, sending nothing; null when nothing is left. */
  estimateAnswerCheck?(input: Omit<AnswerCheckInput, "signal">): Promise<RunEstimate | null>;
  /** The default model, before its readiness is checked. */
  defaultModel(): ChatModelChoice | null;
  /** Whether this model reads pictures: one that can't is sent none, even one the User selected (#1937). */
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
  /** Whether an Answer on this model, in this flow, searches its Question before the first call (#1633). */
  retrievesFirst?(prepared: PreparedChatModel, flow: AnswerFlow): boolean;
  /** Whether a call-help press on this model is answered in one reply, its records first (#3354). */
  answersInOneReply?(prepared: PreparedChatModel, flow: AnswerFlow): boolean;
  /** Searching the User's Documents, and what Citations point to. */
  documents: DocumentsForAnswers;
  /** Runs Analyses (#447, ADR-0023); absent: no Answer is offered `run_analysis`. */
  analysisRuntime?: AnalysisRuntime;
  /**
   * Runs code in the OS sandbox on copies of Documents (ADR-0025), with where a Document's file
   * is; absent, or at a level below "os": no Answer is offered `run_code`.
   */
  code?: {
    runner: CodeRunner;
    /** Its file, and whether the User had its hidden sheets read: then read_table gives them too. */
    file(documentId: string): Promise<{ path: string; readHiddenSheets: boolean }>;
  };
  /** What an Answer is written in when its Question has no language of its own. */
  interfaceLanguage(): Language;
  /**
   * With no Search scope, what an Answer asked from `mindId` searches: the examples until the User
   * has a Document of their own, then theirs and the examples `mindId` cites (#1942, #3083); an
   * example's Mind searches every Document, unless it is only the assistant's Note in focus
   * (`focusOnly`, #3487). Null: every Document.
   */
  unscopedDocuments?(mindId: string | null, focusOnly?: boolean): string[] | null;
  mindFolder(mindId: string): string | null;
  /** The name of a Folder, Tag or Document a Search scope names, as its chip shows it now; null once gone. */
  scopeItemName(kind: ScopeKind, id: string): string | null;
  /** The live Folders of the Library, with whether each keeps its work inside it. */
  libraryFolders(): readonly { id: string; name: string; keepInside: boolean }[];
  wall: Pick<
    WorkWall,
    | "resolveScope"
    | "scopeInsideWall"
    | "searchedScope"
    | "walledFolder"
    | "walledFolderId"
    | "walledDocuments"
    | "filedWithin"
  >;
  /** The Document a Mind imported from Word was also added as (#720); null for none. */
  workingCopyOf?(mindId: string): string | null;
  /** An example Mind's own Documents, by id; null for a Mind that isn't an example's. */
  exampleDocuments?(mindId: string): string[] | null;
  /** What an Answer says when its Question's Search scope has no Documents to search. */
  emptyScopeAnswer(): string;
  /**
   * The line a help button's Answer starts with while its Meeting's live text is behind (#1366),
   * in the User's language: that none of the call is written yet, or, with `lines`, that it rests
   * on the lines so far. With no line there is nothing to answer from, so it is the whole Answer
   * and the model isn't asked.
   */
  liveTextBehind(lines: boolean): string;
  /** The User's Skills. */
  skills: AnswerSkills;
  /** The assistant's conversations, which Answers are written into too. */
  conversations: AnswerConversations;
  /**
   * The Tool providers the core registers beside the Documents and the
   * Skills: the User's Connectors, offering the Tools of every Connector that
   * is on and ready. Their Tools are offered to every Answer.
   */
  toolProviders: readonly ToolProvider[];
  /** The Connectors that are on but wait for the User to sign in: their Tools are skipped. */
  connectorsNeedingSignIn?(): { id: string; name: string }[];
  /** Searching the web and saving its pages (#128); absent: no web search. */
  web?: AnswerWeb;
  /**
   * The Minds an Answer in the assistant reads, changes and makes, as
   * Proposals (#202, ../tools/minds); absent: it changes none.
   */
  minds?: MindsForTools;
  /**
   * The app's commands an Answer in the assistant runs for the User (#1110, ../tools/commands):
   * what they act on, and the Undo of each Run's changes; absent: it runs none.
   */
  commands?: {
    host: CommandsHost;
    findable(mindId: string | null, wallId?: string | null): Promise<Findable>;
    steps: CommandSteps;
  };
  /**
   * Takes back the changes an Answer proposed in Minds, before it is written
   * again (#202): those still waiting are rejected, and a Mind it made goes
   * once nothing else is in it.
   */
  withdrawChanges?(changes: readonly MindChange[]): void;
  /** Asking the User before a Connector Tool or a Skill script runs. */
  approvals: AnswerApprovals;
  /** The assistant's questions to the User, in the tray (#1374). Without it, an Answer never asks. */
  questions?: {
    ask(request: Omit<UserQuestionRequest, "requestId">, signal: AbortSignal): Promise<UserAnswer>;
  };
  /** Running Skill scripts. */
  scripts: AnswerScripts;
  /**
   * Hears whether any Answer is being written, each time that changes: from
   * when the first one starts until none is left. Background model work and
   * Tasks give way to Answers (see ../backgroundQueue, ../runs/tasks); a
   * Task's own cells don't count.
   */
  onWritingChange?(writing: boolean): void;
  reportError(error: unknown): void;
}

/** What Answers need of approvals (see ../approvals). */
export interface AnswerApprovals {
  /** Whether a call runs or asks the User first: from its Effects and the User's policy for it. */
  decide(call: CallToDecide): "run" | "ask";
  /** Asks and waits: true if allowed, false if denied. Rejects if `signal` aborts first, withdrawing the request. */
  request(call: ToolCallToApprove, signal: AbortSignal): Promise<boolean>;
}

/** What Answers need of web search (#128, see ../tools/web/tools). */
export interface AnswerWeb {
  /**
   * Where an Answer asked with this model searches the web: its provider's
   * service, when the User has web search on, Local mode is off and the
   * provider has a web search of its own. Null otherwise: no web search.
   */
  service(model: ChatModelChoice): Promise<ExternalService | null>;
  /** Searches with the model's provider, asking the User to allow it first. */
  search(model: ChatModelChoice, query: string, signal: AbortSignal): Promise<WebResult[]>;
  /**
   * Saves a page into the Folder `filedWithin` gives the turn's wall `wallId` for the place the
   * Question was asked in, or not at all when it gives none; resolves once it can be searched.
   */
  save(
    address: string,
    place: AnswerPlace,
    signal: AbortSignal,
    wallId: string | null,
  ): Promise<SavedPage>;
}

/** What Answers need to run Skill scripts (see ../skills/scripts). */
export interface AnswerScripts {
  /** Whether Skill scripts may run: the User's switch in Settings. */
  enabled(): boolean;
  /** How long a script may run now, in seconds. */
  timeoutSeconds(): number;
  /** Throws, saying why, for a script that can't run here (its kind), before the User is asked. */
  check(script: string): void;
  /** What a run of a script of the Skill in `skillDir` can reach: from the Executor's sandbox level. */
  access(skillDir: string): ExecAccess;
  /** Runs it; rejects, saying why, when it can't start (e.g. its interpreter isn't installed). */
  run(request: ScriptToRun): Promise<SkillScriptRun>;
}

/** What Answers need of Skills (see ../skills). */
export interface AnswerSkills {
  /** Whether the Skill named `name` can be forced now. */
  availability(name: string): SkillAvailability;
  /** The Skills one Answer may use, with the forced one loaded. Throws if it can't be used. */
  openSession(forced: string | null): Promise<SkillSession>;
}

/** The Tool call that shows a forced Skill: loaded by the core, up front. */
const FORCED_SKILL_CALL = "forced-skill";

/** The one Tool call that sums up an Answer's `calculate` calls: the figures it shows, and those it couldn't. */
const calculatedCall = (): AnswerToolCall => ({
  id: "calculated-figures",
  tool: DOCUMENT_TOOLS.calculate,
  source: "documents",
  input: {},
  status: "running",
  resultCount: 0,
});

/** What the model is told when the User denies a call: a Tool result, so the Answer carries on. */
const deniedResult = (call: ToolCallToApprove) =>
  "script" in call
    ? `The User denied running ${call.script} of the Skill "${call.skill.name}", so it didn't run. Carry on without it, don't run it again, and say what wasn't done.`
    : "ask" in call
      ? `The User didn't allow ${call.subject.command}, so it didn't run and nothing changed. Carry on without it, don't run it again, and say what wasn't done.`
      : `The User denied this call of ${call.tool} (from the Connector "${call.connector.name}"), so it wasn't made and nothing was sent. Carry on without it, don't call it again, and say what wasn't done.`;

/**
 * What the model reads for a call of a Tool whose side effect nothing can
 * approve yet: a later provider's (a Files Tool, say), before it can ask.
 */
const UNAPPROVED =
  "This call wasn't made: IncarnaMind can't ask the User about it yet, so nothing was changed or sent. Carry on without it and say what wasn't done.";

/** Why a call's Run counts as having read third-party text, for its approval request: absent when it doesn't. */
const readReasons = (
  thirdParty: readonly ThirdPartyReason[],
): { thirdParty?: ThirdPartyReason[] } =>
  thirdParty.length > 0 ? { thirdParty: [...thirdParty] } : {};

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

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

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
  /**
   * Whether a Document to search is a workbook or a CSV file: what an Analysis reads (#447);
   * with `workbooksOnly`, a workbook, whose formulas its Tools read (#2347).
   */
  searchableHasSheets(documentIds: readonly string[] | null, workbooksOnly?: boolean): boolean;
  /** Whether a Document to search has a table of figures in a PDF, Word file or deck (#448). */
  searchableHasTables(documentIds: readonly string[] | null): boolean;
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
  /** Words the User selected to ask about, checked where they were selected (`recheckWhereSelected`). */
  recheckWhereSelected(quote: AskedQuote): CitedSelection;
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
  /** A saved web page's address, as it was read; null for a file, or a Document unknown here. */
  webAddress(documentId: string): string | null;
  wholeFile?: import("../analysis/tool").AnalysisToolOptions["wholeFile"];
  unreadParts?: import("../analysis/tool").AnalysisToolOptions["unreadParts"];
}

interface Quoted {
  quote: AskedQuote;
  passages: WindowedPassage[];
}

/**
 * A Citation Check again judges: one not checked, except a call help press's Citation of another
 * call, which is never checked (#3005).
 */
const checkedAgain = (citation: MarkedCitation) =>
  citation.check === "not-checked" && citation.checkReason !== "other-call";

const holdsUnitsOf = (passage: WindowedPassage, cited: CitationRecheck) =>
  cited.pageFrom === null || cited.pageTo === null
    ? passage.passageId === cited.passageId
    : passage.pageFrom !== null &&
      passage.pageTo !== null &&
      passage.pageFrom <= cited.pageTo &&
      passage.pageTo >= cited.pageFrom;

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

/** The Answer to a Question, wherever it is in the Mind. */
function answerFor(blocks: Y.XmlFragment, questionId: string): Y.XmlElement | null {
  return (
    topLevelBlocks(blocks).find(
      (block) => block.nodeName === ANSWER_BLOCK && block.getAttribute("questionId") === questionId,
    ) ?? null
  );
}

/** The model picked on a Question, if any. */
function pickedModel(question: Y.XmlElement): ChatModelChoice | null {
  const providerId = textAttribute(question, "providerId");
  const modelId = textAttribute(question, "modelId");
  return providerId && modelId ? { providerId, modelId } : null;
}

/** The Skill forced on a Question, if any. */
const forcedSkillOf = (question: Y.XmlElement): string | null =>
  textAttribute(question, "forcedSkill") || null;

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
  /**
   * By Answer: the turn that wrote it last. Retry and regenerate write it again under its id, while
   * an older turn's check of what it wrote may still end, which mustn't write that turn's calls.
   */
  const turns = new Map<string, symbol>();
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

  /** An Answer's Search scope as it had it, resolved as regenerating it does, for its judgement. */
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
   * `quietly`, for an Answer written again or going away, it writes nothing more.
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
    /** The ids the Citations in `context` read with; absent: it shows none. */
    ids?: ContextCitations;
    /** The line naming the User's Minds, for a pass that offers the Minds' Tools (see `AnswerRequest`). */
    mindsLine?: { line: string; asked: string };
    /** The line naming the Documents on screen (see `AnswerRequest`). */
    onScreenLine?: string;
    /** The Documents of the Question's Search scope; null with no Search scope (every Document). */
    documentIds: string[] | null;
    /** The User limited the Question to some Documents. Absent: `documentIds` names some. */
    scoped?: boolean;
    /**
     * The Search scope has no Documents to search. An outside agent's or a task's Answer says so
     * and nothing is sent; the assistant's Question goes on to the model, which is told, and
     * answers from the Mind it reads and the conversation (#748).
     */
    emptyScope: boolean;
    /** The Skill the Question forces, loaded up front; null if none. */
    forcedSkill: string | null;
    /** The User has yet to allow the chat flow to the model's service: they are asked first. */
    consentNeeded: boolean;
    /** Why its Question context counts as third-party text (#78), from where it came; empty: none. */
    contextReasons: readonly ThirdPartyReason[];
    /**
     * The Mind a Question in a conversation reads (#544): what the Answer records of it,
     * what its request holds of it and what share of it that is, and the same Question
     * with no more of it than `tokens` tokens (null when it already holds no more), for
     * a model that reads less of it (`mindLimit`). Absent: none.
     */
    mind?: {
      read: AnswerRead | null;
      request: RequestMind;
      share: number;
      within(
        tokens: number,
      ): { context: QuestionContext; request: RequestMind; share: number } | null;
    } | null;
    /**
     * An Answer for an outside agent (#351), or a comparison table's cell
     * (#98): no window hears of it (it is in no Mind or conversation), and it
     * uses the Documents and Skills only: no Connector, and no Skill script,
     * so nothing it does waits for the User.
     */
    outside?: boolean;
    /** Which Tools its Run is offered (see `ToolSet`); absent: every Tool. */
    toolSet?: ToolSet;
    /** The output limit of its replies, when it writes more than an Answer (see `AnswerRequest`). */
    outputKind?: ModelCallKind;
    /**
     * How much it thinks first, when not as its kind does. A Meeting's notes think as an Answer
     * does: at the provider's default effort, the thinking alone filled their replies' limits
     * (#2306).
     */
    thinking?: "answer" | "summary";
    /** A comparison table's cell (#1798): an amount it writes at another scale than its Citations give is asked about once. */
    checkScales?: boolean;
    /**
     * Asked from a Mind whose Meeting may be recording (#144): its live Transcript, indexed up
     * to now, and its shared screens, to go with the Question. Absent: none.
     */
    listening?: () => Promise<LiveTranscript | null>;
    /**
     * The Note whose call records or is paused as the Question is asked (#3005): its Meeting's
     * Transcript is this call's, and every other call's an earlier one's. Absent: asked during none.
     */
    callIn?: string;
    /**
     * A Meeting's saved Transcript to fill its notes in from (#142): shown with the Question as
     * `listening` is; tagged facts require the whole part, other requests keep half the window.
     */
    transcript?: WindowedPassage[];
    /** Words the User selected in Documents to ask about (#101), right before the Question. */
    quoted?: readonly Quoted[];
    /** Pictures the User picked on pages to ask about (#118): their images go with the Question. */
    pictured?: readonly AskedQuote[];
    /**
     * One-click help during the call: the button pressed, or "question", one the User typed in the
     * panel (#2925). Its Answer is laid out as the panel reads it, and is offered the Documents'
     * Tools only.
     */
    help?: CallHelpKind;
    /** Written for a Task (#126), which gives way to Answers itself (see ../runs/tasks). */
    task?: boolean;
    /** Offers web search's Tools whatever the Question says: a Research Task's Web source (#130). */
    web?: boolean;
    /** "Analyse data…" was chosen (#447): `run_analysis` is offered whatever the Search scope holds. */
    analyse?: boolean;
    /** Hears each Tool call as it starts and as it ends, a call the Answer's end cut short too. */
    onCall?(call: AnswerToolCall): void;
    /**
     * An Answer in the assistant (#202): the Mind it was asked from and the
     * Blocks the User selected there, where a Mind it makes goes, and what
     * Blocks it adds link back to. It is offered the Minds' Tools. Absent: none.
     */
    assistant?: Pick<
      MindToolsOptions,
      "focused" | "folderId" | "origin" | "lastAnswer" | "remake" | "touched" | "everyDocument"
    > & {
      /** What the commands of the Conversation's earlier Answers renamed, oldest first. */
      renames: readonly CommandRename[];
      /** The asking window and its commands, which it runs for the Answer (#1421). */
      commands?: CommandWindow | null;
      /** The calls of the Conversation's earlier Answers, oldest first: a follow-up may be answered from their searches (#1796). */
      earlierCalls?: readonly AnswerToolCall[];
      /** The Folder wall of this Conversation when no Note is open; null for ordinary scope. */
      wallId?: string | null;
    };
  }): void {
    const { home, answerId, model, context, forcedSkill, help } = input;
    const helpDocuments = help ? HELP_DOCUMENTS[help] : undefined;
    const callDocuments: string[] | null = helpDocuments === null ? [] : null;
    const scoped = callDocuments !== null || (input.scoped ?? input.documentIds !== null);
    const outside = input.outside === true;
    // Only an Answer the User reads is told the Library's whole count (#1333): a cell's or an agent's is its scope's alone.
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
    // Worked out now, shown only once the Answer has written into a Mind from new text.
    const writtenFrom =
      !outside && options.minds && input.assistant
        ? someOfTheDocuments(input.documentIds, input.assistant.focused?.mindId ?? null, true)
        : null;
    const { place } = home;
    const announce = <E extends CoreEventName>(event: E, payload: CoreEvents[E]) => {
      if (!outside) events.emit(event, payload);
    };
    const controller = new AbortController();
    /** What the model wrote: Markdown, with Citation markers. */
    let markdown = "";
    /**
     * Why its Run counts as having read third-party text, from its start: its
     * Question context holds some. The Run adds what its Tools read (see the
     * gate's `thirdParty`).
     */
    const contextReasons: ThirdPartyReason[] = [...input.contextReasons];
    /**
     * Where the third-party text the Run had read came from: what its Question
     * context holds, else what it read first. Kept with the Answer, so a later
     * Question that has the Answer in its context counts as having read it too.
     * None for the Answer that says the Search scope is empty: no model wrote it.
     */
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
    /** The Documents whose whole text went with the Question; null until the assistant's request is built. */
    let sentDocuments: Set<string> | null = null;
    /** The Documents the live transcript came from: the "listened" step names them. */
    const transcripts = new Set<string>();
    /** The call's speech went with the Question: its lines, or only the words not yet final. */
    const heardTheCall = () =>
      transcripts.size > 0 ||
      contextReasons.some((each) => each.via === "read" && each.source === "transcript");
    // An Answer inside another flow (a comparison's cell, a check's sentence) is that flow's step.
    const flow: AnswerFlow = help
      ? "call-help"
      : input.toolSet === "check"
        ? "check"
        : input.task
          ? "task-answer"
          : outside
            ? "outside-agent"
            : "question";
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
    let unbackedClaims: ClaimedChange[] = [];
    let unbackedCommands: readonly ClaimedCommand[] = [];
    let unrunTools: readonly ClaimedTool[] = [];
    let askedAgainFor: readonly ClaimedTool[] = [];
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
    // Its last Answer put in as it is ("make it a document") holds what that Answer covered.
    const wroteNewText = () =>
      toolCalls.some(
        (call) =>
          call.source === "minds" &&
          call.tool !== MIND_TOOLS.edit &&
          call.input.answer !== true &&
          call.mindChange !== undefined &&
          changesAMind(call.mindChange),
      );
    /** When the Question went to the model, and when the Answer ended, in ms since the epoch. */
    let sentAt: number | null = null;
    const waitsForUser: [from: number, to: number][] = [];
    let finishedAt: number | null = null;
    const phases: AnswerSteps["phases"] = [];
    /** The model's reasoning summary, kept only from a provider that summarizes it. */
    let reasoning = "";
    let reasoningStartedAt: number | null = null;
    let lastReasoningAt: number | null = null;
    /** When the text the Answer keeps began: a preamble taken back doesn't count. */
    let firstTextAt: number | null = null;
    let firstMindWordAt: number | null = null;
    /** The Answer called for working (a calculation or an Analysis), so its later steps think harder (#3462). */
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
        const read = session.documentsRead();
        // What it wrote into a Note cites what it used as much as its reply does (#2768); the last
        // Answer written in as it was cites what that Answer used.
        const written = toolCalls.flatMap((call) =>
          call.input.answer === true ? [] : (call.mindChange?.citations ?? []),
        );
        const cited = [
          ...new Set([...read.cited, ...written.map((citation) => citation.documentId)]),
        ];
        const { passages, searched } = read;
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
    const steps = (): AnswerSteps => {
      const summary = reasoning.trim();
      const reading = stillReading();
      const shownCoverage = covered();
      const thoughtUntil =
        firstTextAt !== null && reasoningStartedAt !== null && firstTextAt > reasoningStartedAt
          ? firstTextAt
          : (lastReasoningAt ?? Date.now());
      const firstWordAt = Math.min(firstTextAt ?? Infinity, firstMindWordAt ?? Infinity);
      const wordAfter = (from: number, to: number) =>
        Math.max(
          0,
          to -
            from -
            waitsForUser.reduce(
              (sum, [began, ended]) =>
                sum + Math.max(0, Math.min(ended, to) - Math.max(began, from)),
              0,
            ),
        );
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
          firstWordAt !== Infinity && { firstWordMs: wordAfter(sentAt, firstWordAt) }),
        ...(careful && { careful: true as const }),
        ...(unbackedClaims.length > 0 && { unbackedClaims: [...unbackedClaims] }),
        ...(unbackedCommands.length > 0 && { unbackedCommands: [...unbackedCommands] }),
        ...(unrunTools.length > 0 && {
          unrunTools: [...unrunTools],
          ...(!calculating && unrunTools.includes("calculate") && { calculateUnavailable: true }),
        }),
        ...(askedAgainFor.length > 0 && { askedAgainFor: [...askedAgainFor] }),
        ...(shownCoverage && { coverage: shownCoverage }),
        ...(writtenFrom && wroteNewText() && { writtenFrom }),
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
        ...(finishedAt !== null && inAssistant && readPassages()),
      };
    };
    /** What the Answer's judgement reads a sentence its model left uncited against (#3410). */
    const readPassages = (): Pick<AnswerSteps, "readPassages"> => {
      const ids = [...new Set(session.shownPassages().map((each) => each.passageId))];
      return ids.length > 0 ? { readPassages: ids } : {};
    };
    let skills: SkillSession | null = null;
    const searched = inScope(options.documents, documentIds);
    const inAssistant = !outside && input.assistant !== undefined;
    const mindIn = input.assistant?.focused?.mindId ?? null;
    const turnWall = input.assistant?.wallId ?? options.wall.walledFolder(mindIn ?? place.mindId);
    const filing = (asked: string | null) => options.wall.filedWithin(turnWall, asked);
    /** Why a Tool refused across the Folder wall, said after the model's reply. */
    const wallRefusals = new Set<
      | "folder.wall.refusal"
      | "folder.wall.notFiled"
      | "folder.wall.pageNotFiled"
      | "folder.wall.pageNotFiledGone"
    >();
    const originalId =
      inAssistant && mindIn !== null ? (options.workingCopyOf?.(mindIn) ?? null) : null;
    const [original = null] =
      originalId !== null && (documentIds === null || documentIds.includes(originalId))
        ? options.documents.searchableBySize([originalId])
        : [];
    const exampleIds =
      inAssistant && mindIn !== null ? (options.exampleDocuments?.(mindIn) ?? null) : null;
    const exampleNames = exampleIds
      ? options.documents.searchableBySize(exampleIds).map((each) => each.name)
      : null;
    const passagesOf = (documentId: string) =>
      options.documents.passagesBetween(documentId, 0, Number.MAX_SAFE_INTEGER);
    const ids = input.ids ?? contextCitationsFor(mindIn, input.assistant?.wallId);
    const notKept = translate(answerLanguage(context.question), "answer.sourceNotKept");
    const setAsideWords = {
      struck: translate(answerLanguage(context.question), "answer.setAsideStruck"),
      hidden: translate(answerLanguage(context.question), "answer.setAsideHidden"),
    };
    /** Whether the Answer offers a workbook's formula Tools, decided with its Tools. */
    let workbookToolsOffered = false;
    /** The other calls' Transcripts a press reads none of (#3005), listed once it cites. */
    let otherCalls: ReadonlySet<string> | null = null;
    const session = createCitationSession(
      searched,
      {
        onRecord: (marker, citation) =>
          announce("answer.citationAdded", { ...place, answerId, marker, citation }),
        marksFormulas: () => workbookToolsOffered,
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
      original
        ? {
            documentId: original.id,
            name: original.name,
            passages: () => openingWithin(passagesOf(original.id), OPENING_TOKEN_LIMIT),
          }
        : undefined,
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
    const analyses: AnswerAnalysis[] = [];
    const inFormulas = formulaCells((documentId, contentHash) =>
      searched.pageTexts(documentId, contentHash, null, null),
    );
    const figures = createPlainCalculator({
      documents: searched,
      quotes: session.quotes,
      language: answerLanguage(context.question),
      partOfFormulas: (citation, sheet, ref) =>
        workbookToolsOffered && inFormulas(citation.documentId, citation.contentHash, sheet, ref),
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
    const markPrinted = createPrintedNumbers({
      language: answerLanguage(context.question),
      record: (figure, above) => figures.record(figure, [], above),
    });
    const withPrintedFigures = (text: string): string =>
      markPrinted(text, {
        analyses,
        quoteOf: (marker) => session.quotes.recorded(marker)?.citation.quote ?? null,
        figureOf: (marker) => figures.figure(marker),
      });
    const scaleChangeIn = (text: string): ChangedScale | null =>
      changedScale(
        text,
        [...new Set(markersIn(text))].flatMap((marker) => session.quotes.recorded(marker) ?? []),
        answerLanguage(context.question),
      );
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
    /** The markers a workbook's Tools gave their figures, which the model never chose itself. */
    const workbookMarkers: number[] = [];
    /**
     * A workbook's figure, cited as an input quoted directly is (#2347): to its cell, or a
     * what-if to the input it changed, never to the cell whose number it isn't.
     */
    const recordWorkbookFigure = (figure: CalculatedFigure): number => {
      const [change] = figure.workbook?.changes ?? [];
      const cell = change
        ? figure.inputs.find((input) => input.name === change.input)?.citation
        : (figure.workbook?.text?.citation ?? figure.workbook?.cell.input?.citation);
      const location = cell ? citationLocation(cell) : null;
      const marker = figures.record(
        figure,
        cell
          ? [
              {
                passage: cell.passageId,
                location: location ? englishLocation(location) : null,
                quote: cell.quote,
              },
            ]
          : [],
      );
      recordInputQuotes(marker);
      workbookMarkers.push(marker);
      return marker;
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
      const text = withAnalysisResults(
        withoutFootnoteDefinitions(
          final ? withEveryChartPlaced(markdown, analyses) : withoutWrittenIds(markdown, ids),
        ),
        analyses,
        answerLanguage(context.question),
      );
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
              const blocks = withCitations(
                markdownToBlocks(text, { streaming: !final }),
                final
                  ? (marker) => session.finalNode(marker)
                  : (marker) => session.streamingNode(marker),
              );
              const drawn = withAnalysisTables(
                withAnalysisPictures(blocks, analyses),
                analyses.map((analysis) => ({ answerId, analysis })),
              );
              // Once it has ended, a marker with no figure is the mark that says so (#2577).
              const figured = calculating
                ? withCalculatedFigures(
                    drawn,
                    (marker) => figures.figure(marker),
                    { id: answerId, analyses },
                    final ? () => undefined : undefined,
                  )
                : drawn;
              return asGenerated(
                placeCitationsInBlocks(final ? withMissingNumbers(figured) : figured).blocks,
              );
            },
            citations: () => {
              const found: MarkedCitation[] = [];
              // The markers the Blocks would show, so none in code is taken for one.
              withCitations(markdownToBlocks(text, { streaming: !final }), (marker) => {
                const citation = citationOf(marker);
                if (citation && !found.some((each) => each.marker === marker)) {
                  found.push({ marker, ...withSupport(marker, citation) });
                }
                return null;
              });
              return found;
            },
            documentsRead: () => {
              const { cited, passages } = session.documentsRead();
              return [
                ...new Set([
                  ...session.passagesRead().map((passage) => passage.documentId),
                  ...passages,
                  ...cited,
                ]),
              ];
            },
            figures: () => placedFigures(text, final).figures,
            analyses,
            changedScale: () => scaleChangeIn(text),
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
      if (calculating) markdown = withPrintedFigures(markdown);
    };

    /**
     * The Citations whose sentences an Answer in the assistant has judged once it ends (#2311), by
     * marker: they wait as checking, never found, so no green check shows before its sentence earns
     * it. Call help's reply is never judged as it ends (#2847).
     */
    let waiting: ReadonlySet<number> = new Set();
    /** Checking while its sentence is judged; not checked when the Answer stopped before that. */
    let waitingAs: "checking" | "not-checked" = "checking";
    const withSupport = (marker: number, citation: Citation): Citation =>
      waiting.has(marker) ? { ...citation, check: waitingAs, checkReason: null } : citation;
    /**
     * The User reads an Answer in the assistant by its Citations' checks (#2311). Call help's reply
     * is never judged: its panel shows each Citation's quote, ✓ only where the quote was found
     * (#2847). An Answer read elsewhere is checked where it lands: in a Note, by its checks; by an
     * outside agent or a Task, as they do.
     */
    const judgesItsSentences = () =>
      options.checkAnswer !== undefined &&
      place.conversationId !== undefined &&
      flow === "question";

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
      skills?.release();
      // A Tool call still running when the Answer stopped didn't finish; one still waiting for
      // the User never ran (aborting above withdrew its request).
      for (const call of toolCalls) {
        const cut = call.status === "running";
        if (cut) call.status = "failed";
        if (call.approval === "waiting") call.approval = "denied";
        // What a call was given is kept with the conversation, where no id may be stored (#1800).
        call.input = Object.fromEntries(
          Object.entries(call.input).map(([key, value]) => [
            key,
            typeof value === "string" ? withoutWrittenIds(value, ids) : value,
          ]),
        );
        if (cut) input.onCall?.({ ...call });
      }
      settle(outcome.status);
      const judging = judgesItsSentences() && outcome.status !== "failed";
      if (judging) {
        // A stopped Answer's sentences aren't judged: they wait for the User's Check again.
        waitingAs = outcome.status === "done" ? "checking" : "not-checked";
        const text = withoutFootnoteDefinitions(markdown);
        waiting = judgedMarkers({
          text,
          citations: [...new Set(markersIn(text))].flatMap((marker) => {
            const citation = session.finalCitation(marker);
            return citation ? [{ marker, ...citation }] : [];
          }),
          figures: placedFigures(text, true).figures,
        });
      }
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
          analyses,
          uncalculated: placed.missing.length,
          figureRetry,
          usage,
        });
      }
      const stored = judging && written ? options.conversations.answer(answerId) : null;
      // A sentence its model left uncited is judged too, against the Passages the Answer read (#3410).
      const uncited =
        stored !== null &&
        (stored.steps?.readPassages?.length ?? 0) > 0 &&
        uncitedSentences(stored.text).length > 0;
      if (waitingAs === "checking" && (waiting.size > 0 || uncited)) {
        if (stored) {
          void judgeAnswer(
            stored,
            place.mindId,
            input.documentIds,
            undefined,
            undefined,
            unmarked ? null : (input.callIn ?? null),
          );
        }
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
    const ownTurn = Symbol(answerId);
    turns.set(answerId, ownTurn);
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
      // A call that asks the User first may already be there (see `ask`), and one whose input
      // streams in is there from its start (#202): it now has all of its input.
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
      input.onCall?.({ ...call });
      writeSoon();
    };
    const callFinished = (
      id: string,
      ok: boolean,
      resultCount: number | null,
      found: Pick<
        AnswerToolCall,
        | "passages"
        | "error"
        | "webPage"
        | "mindChange"
        | "mindProblem"
        | "found"
        | "command"
        | "commandProblem"
        | "asked"
        | "analysis"
      > = {},
    ) => {
      const call = toolCalls.find((each) => each.id === id);
      if (!call) return;
      // A denied call returned the model a result, but never ran; a script that didn't exit with 0 failed.
      const ran = call.script === undefined || call.script.exitCode === 0;
      call.status = ok && call.approval !== "denied" && ran ? "done" : "failed";
      call.resultCount = resultCount;
      if (found.passages) call.passages = found.passages;
      if (found.error) call.error = found.error;
      if (found.webPage) call.webPage = found.webPage;
      if (found.mindChange) call.mindChange = found.mindChange;
      if (found.mindProblem) call.mindProblem = found.mindProblem;
      if (found.analysis) call.analysis = found.analysis;
      if (found.found) call.found = found.found;
      if (found.command) call.command = found.command;
      if (found.commandProblem) call.commandProblem = found.commandProblem;
      if (found.asked) call.asked = found.asked;
      announce("answer.toolCallFinished", { ...place, answerId, call: { ...call } });
      input.onCall?.({ ...call });
      writeSoon();
    };
    const setApproval = (id: string, approval: ToolCallApproval) => {
      const call = toolCalls.find((each) => each.id === id);
      if (finished || !call) return;
      call.approval = approval;
      writeSoon();
    };
    /** What each call of `read_web_page` came to, by call, for its card when it finishes. */
    const webPages = new Map<string, WebPageCall>();
    /** What each call of a Minds' Tool changed, by call, for its card when it finishes (#202). */
    const mindChanges = new Map<string, MindChange>();
    const mindProblems = new Map<string, MindProblem>();
    /** What each call of `run_analysis` ran, by call, for its card when it finishes (#447). */
    const analysisCalls = new Map<string, AnalysisCall>();
    const commandsFound = new Map<string, CommandsFound>();
    const commandsDone = new Map<string, CommandDone>();
    /** What else the User asked for beside an Organize or a Tag with AI that ran, as its call named it. */
    const organizedAndAsked = () =>
      [...commandsDone.values()].find((done) => PROPOSES.has(done.command) && done.alsoAsked)
        ?.alsoAsked ?? null;
    const commandProblems = new Map<string, CommandProblem>();
    /** A command's approval as it first asked, for asking again when its files changed (#2514). */
    const commandApprovals = new Map<string, Extract<ToolCallToApprove, { tool: "run_command" }>>();
    /** The questions `ask_user` asked, by call, as they stand: for its card while it waits, and once it ends. */
    const userQuestions = new Map<string, UserQuestion>();
    /** Keeps how a script's run went on its card. */
    const setScriptRun = (id: string, run: SkillScriptRun) => {
      const call = toolCalls.find((each) => each.id === id);
      if (finished || !call) return;
      call.script = run;
      writeSoon();
    };

    /**
     * Asks the User about a call that may need it: approvals decide from the
     * call's Effects and the User's policy (see ../approvals). The wait races
     * the Answer's own signal: stopping the Answer ends it at once. The
     * model's call reaches here before the engine reports it, so its `card`
     * is recorded here, waiting, if it isn't already; the engine's report of
     * it then changes nothing. Resolves with null when the call may go ahead,
     * or with what the model reads when the User denied it.
     */
    const ask = async (call: ToolCallToApprove, card: AnswerToolCall): Promise<string | null> => {
      if (options.approvals.decide(call) === "run") return null;
      callStarted({ ...card, approval: "waiting" });
      // Already reported by the engine, after all: it waits too.
      setApproval(call.toolCallId, "waiting");
      const asked = Date.now();
      const allowed = await options.approvals.request(call, controller.signal);
      waitsForUser.push([asked, Date.now()]);
      setApproval(call.toolCallId, allowed ? "allowed" : "denied");
      return allowed ? null : deniedResult(call);
    };

    /** A Skill script that can't run: its card and the model say why. */
    const cantRun = (toolCallId: string, error: unknown): never => {
      const message = messageOf(error);
      setScriptRun(toolCallId, scriptNotRun(message));
      throw new Error(toldTheModel(error) ?? message);
    };

    /** Skill scripts the gate checked and let through, by call: their call runs what was checked. */
    const allowedScripts = new Map<string, { script: SkillScript; args: string[] }>();
    let commandsOffered: ReturnType<typeof commandTools> | null = null;

    /**
     * `run_skill_script` at the gate: records its card, which shows the Skill,
     * the script and the arguments; checks the script (a script file of a
     * Skill this Answer may use, of a kind that can run here), so one that
     * can't run is refused without asking; then asks about the call's
     * `effects`, unless the Skill's scripts always run.
     */
    const scriptGate = async (
      session: SkillSession,
      { id: toolCallId, input, tainted, thirdParty }: GatedCall,
      effects: Effect[],
    ): Promise<string | null> => {
      const shown = scriptCallInput(input);
      const card: AnswerToolCall = {
        id: toolCallId,
        tool: SKILL_TOOLS.runScript,
        source: "skill",
        input: shown,
        status: "running",
        resultCount: null,
      };
      callStarted(card);
      let script: SkillScript;
      let args: string[];
      try {
        args = parseScriptArgs(input.args);
        script = await session.script(shown.skill, shown.script);
        options.scripts.check(script.path);
      } catch (error) {
        return cantRun(toolCallId, error);
      }
      const denied = await ask(
        {
          ...place,
          answerId,
          toolCallId,
          subject: { kind: "skill-script", skillId: script.skillId },
          skill: { id: script.skillId, name: script.skillName },
          tool: SKILL_TOOLS.runScript,
          script: script.path,
          args,
          effects,
          tainted,
          ...readReasons(thirdParty),
        },
        card,
      );
      if (denied === null) allowedScripts.set(toolCallId, { script, args });
      return denied;
    };

    /**
     * Commands are checked one at a time, each after the User answered the one before, so a call
     * that would take the Answer past its limit is counted after those before it.
     */
    /** A command's call says what it did once it no longer can through the engine: after its call. */
    const laterCall = (
      toolCallId: string,
      end: { done: CommandDone } | { problem: CommandProblem },
    ) => {
      const call = toolCalls.find((each) => each.id === toolCallId);
      if (!call) return;
      if ("done" in end) {
        call.status = "done";
        call.command = end.done;
        delete call.commandProblem;
        commandsDone.set(toolCallId, end.done);
      } else {
        call.status = "failed";
        delete call.command;
        call.commandProblem = end.problem;
        commandsDone.delete(toolCallId);
      }
      if (!finished) {
        announce("answer.toolCallFinished", { ...place, answerId, call: { ...call } });
        writeSoon();
        return;
      }
      options.conversations.writeToolCalls(answerId, toolCalls);
    };
    let commandTurn: Promise<unknown> = Promise.resolve();
    /**
     * What the Answer read that the User didn't write, by the kinds the card names (#2240). A web
     * page is never named by its title here: a page writes its own title, so an injected one could
     * pass for the User's file on this card; its host is the part it can't write. `titlesRead`: the
     * saved pages whose titles reached the Run, by id, named by their hosts as a read page is.
     */
    const readText = (
      thirdParty: readonly ThirdPartyReason[],
      titlesRead: readonly string[],
    ): { readText?: ApprovalReadText } => {
      const kinds = readKinds({
        reads: session.passagesRead(),
        transcripts,
        calls: toolCalls,
        reasons: thirdParty,
        titlesRead,
        webAddress: (documentId) => options.documents.webAddress(documentId),
      });
      const read =
        kinds.documents.length > 0 ||
        kinds.webPages.length > 0 ||
        kinds.webPageTitles.length > 0 ||
        kinds.webSearchResults ||
        kinds.connectors.length > 0 ||
        kinds.scriptOutput ||
        kinds.transcript ||
        kinds.otherText;
      return read ? { readText: kinds } : {};
    };
    // Whether it asks is the commands' policy's (../tools/commands/policy, #1110).
    const commandGate = (
      commands: ReturnType<typeof commandTools>,
      { id: toolCallId, input, tainted, thirdParty }: GatedCall,
    ): Promise<string | null> => {
      const card: AnswerToolCall = {
        id: toolCallId,
        tool: COMMAND_TOOLS.run,
        source: "commands",
        input,
        status: "running",
        resultCount: null,
      };
      callStarted(card);
      const gated = async (): Promise<string | null> => {
        const {
          checked,
          ask: asked,
          readTitles,
        } = await commands.check(toolCallId, input, tainted || heardTheCall());
        if (!asked) return null;
        const approval: Extract<ToolCallToApprove, { tool: "run_command" }> = {
          ...place,
          answerId,
          toolCallId,
          subject: { kind: "command", command: checked.command },
          tool: COMMAND_TOOLS.run,
          ask: asked,
          effects: checked.effects,
          tainted: tainted || readTitles.length > 0,
          ...readReasons(thirdParty),
          ...readText(thirdParty, readTitles),
        };
        commandApprovals.set(toolCallId, approval);
        const denied = await ask(approval, card);
        if (denied === null) commands.allowed(toolCallId);
        else commands.drop(toolCallId);
        return denied;
      };
      const next = commandTurn.then(gated, gated);
      commandTurn = next.catch(() => undefined);
      return next;
    };

    /**
     * The gate the engine awaits before each Tool call (see `RunRequest.gate`):
     * a Connector's Tool asks first unless the User or its Effects say it
     * needn't; a Skill script is checked, then asks unless the Skill's scripts
     * always run (see `scriptGate`). Whether the Answer had read untrusted
     * content first (`tainted`), and third-party text (`thirdParty`), goes to
     * approvals with the call. Every other Tool runs if each of its Effects
     * runs without asking; a side effect of a provider whose calls nothing can
     * approve yet is refused (see `UNAPPROVED`).
     */
    const gate = async (tool: Tool, call: GatedCall): Promise<GateDecision> => {
      const { id, input, tainted, thirdParty } = call;
      let denied: string | null = null;
      if (tool.provider.kind === "connector") {
        const connector = { id: tool.provider.id, name: tool.provider.name };
        const name = tool.providerTool;
        const effects = tool.effects(input);
        denied = await ask(
          {
            ...place,
            answerId,
            toolCallId: id,
            subject: { kind: "tool", connectorId: connector.id, tool: name },
            connector,
            tool: name,
            title: tool.title ?? null,
            input,
            // Its Connector marks it read-only: it changes nothing.
            readOnly: effects.every((effect) => effect.action !== "write"),
            effects,
            tainted,
            ...readReasons(thirdParty),
          },
          {
            id,
            tool: name,
            source: "connector",
            connector,
            input,
            status: "running",
            resultCount: null,
          },
        );
      } else if (tool.name === SKILL_TOOLS.runScript && skills) {
        denied = await scriptGate(skills, call, tool.effects(input));
      } else if (tool.name === COMMAND_TOOLS.run && commandsOffered) {
        denied = await commandGate(commandsOffered, call);
      } else if (!tool.effects(input).every(runsByDefault)) {
        // New side-effecting Tools ask unless a scope grant covers them (ADR-0013): until their
        // provider can ask, their side effects never run.
        options.reportError(
          new Error(`${tool.name} (${tool.provider.kind}) has a side effect nothing can approve.`),
        );
        denied = UNAPPROVED;
      }
      return denied === null ? { run: true } : { run: false, result: denied };
    };

    /**
     * Whether a Tool may act on a call's input as it comes, before the gate
     * (#202): only when the gate lets every call of it through. A Connector's
     * Tool and a Skill's scripts never do: the User's "ask" and "off" are
     * theirs, and they ask by default. Any other Tool does when each of its
     * Effects runs without asking, whatever the input: the Minds' Tools, whose
     * only write is a Proposal.
     */
    const streamsInput = (tool: Tool): boolean =>
      tool.provider.kind !== "connector" &&
      tool.name !== SKILL_TOOLS.runScript &&
      tool.effects({}).every(runsByDefault);

    /**
     * `run_skill_script`'s call, once the gate let it through: runs the script
     * it checked, stopping it if the Answer stops. Its card keeps how the run
     * went, or why it couldn't run. A script the gate didn't let through never runs.
     */
    const runScript = async ({ toolCallId, signal }: ToolCallContext): Promise<string> => {
      const allowed = allowedScripts.get(toolCallId);
      allowedScripts.delete(toolCallId);
      if (!allowed) return cantRun(toolCallId, "The script wasn't allowed to run.");
      const { script, args } = allowed;
      // Turned off since the Answer started.
      if (!options.scripts.enabled()) {
        return cantRun(
          toolCallId,
          "Skill scripts are turned off in Settings, so the script didn't run.",
        );
      }
      const timeoutSeconds = options.scripts.timeoutSeconds();
      let run: SkillScriptRun;
      try {
        run = await options.scripts.run({
          skillDir: script.skillDir,
          script: script.path,
          args,
          timeoutMs: timeoutSeconds * 1000,
          signal: AbortSignal.any([signal, controller.signal]),
          language: options.interfaceLanguage(),
        });
      } catch (error) {
        return cantRun(toolCallId, error);
      }
      setScriptRun(toolCallId, run);
      return scriptResultText(script.path, run, timeoutSeconds);
    };

    /** Opens the Answer's Skills, loading the forced one, shown as its Tool call; false if it failed. */
    const openSkills = async (): Promise<boolean> => {
      if (forcedSkill) {
        callStarted({
          id: FORCED_SKILL_CALL,
          tool: SKILL_TOOLS.use,
          source: "skill",
          input: { name: forcedSkill },
          status: "running",
          resultCount: null,
          forced: true,
        });
      }
      try {
        const session = await options.skills.openSession(forcedSkill);
        if (finished) {
          session.release();
          return false;
        }
        skills = session;
      } catch (error) {
        if (forcedSkill) callFinished(FORCED_SKILL_CALL, false, null);
        finish({
          status: "failed",
          error: {
            kind: "unknown",
            message: error instanceof Error ? error.message : String(error),
          },
        });
        return false;
      }
      if (forcedSkill) callFinished(FORCED_SKILL_CALL, true, null);
      return true;
    };

    let settleMinds = async (_failed: boolean): Promise<void> => undefined;
    const run = async () => {
      // An outside agent's Question, or a table's cell, whose scope has no Documents has nothing to
      // answer from: it says so without asking the model.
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
      // The phase the meta line shows: waiting for the User to allow the Question to go to the
      // model's service, searching, the model loading (a local model, until Ollama has it
      // loaded or it starts to answer), writing, or checking quotes (asking a local model once
      // more for the quotes the check didn't find).
      let consenting = input.consentNeeded;
      let activity: Extract<
        AnswerPhase,
        | "listening"
        | "searching"
        | "writing"
        | "checking-quotes"
        | "checking-figures"
        | "checking-claims"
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
      workbookToolsOffered =
        offersWorkbookTools(prepared.capabilities) &&
        input.toolSet === undefined &&
        !help &&
        options.documents.searchableHasSheets(documentIds, true);
      const within = input.mind?.within(mindLimit(prepared));
      if (within) {
        ({ messages } = within.context);
        mindRequest = within.request;
        readShare = within.share;
        if (read) read = within.request.text ? { ...read, partial: true } : null;
      }
      if (
        (input.quoted && input.quoted.length > 0) ||
        (input.pictured && input.pictured.length > 0)
      ) {
        const quoted = input.quoted ?? [];
        const pictured = input.pictured ?? [];
        const seen = new Set(quoted.map(({ quote }) => quoteKey(quote)));
        const picturedKeys = new Set(pictured.map(quoteKey));
        // A picture is said to be attached only when the model reads pictures and the request carries it.
        const pictureState = (quote: AskedQuote): "sent" | "withheld" | undefined =>
          !picturedKeys.has(quoteKey(quote))
            ? undefined
            : options.readsImages?.(model) !== false && pickedPicture(quote) !== null
              ? "sent"
              : "withheld";
        // A quote from a Transcript is placed by its Speaker's name as the User gave it (#138).
        const speakersOfQuote = (quote: AskedQuote) =>
          quote.location?.kind === "time"
            ? (options.documents.speakers?.(quote.documentId) ?? null)
            : null;
        messages = withBeforeQuestion(
          messages,
          selectedTextBlock([
            ...quoted.map(({ quote, passages }) => ({
              ...quote,
              place: englishPlace(quote.location, speakersOfQuote(quote)),
              shown: session.show(passages),
              ...(pictureState(quote) && { pictureState: pictureState(quote) }),
            })),
            ...pictured
              .filter((quote) => !seen.has(quoteKey(quote)))
              .map((quote) => ({
                ...quote,
                place: englishPlace(quote.location, speakersOfQuote(quote)),
                shown: "",
                ...(pictureState(quote) && { pictureState: pictureState(quote) }),
              })),
          ]),
        );
        // Someone else wrote a saved web page: quoted, it is read as a search reads it (#78).
        if (quoted.some(({ passages }) => passages.some((each) => each.documentKind === "web"))) {
          contextReasons.push({ via: "read", source: "web-page" });
          textOrigin ??= "web-page";
        }
      }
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
        const kept = newestWithin(heard?.passages ?? [], listenedTokens(prepared.window));
        // Known before they are shown, so this call's lines are marked as this call's (#3005).
        for (const passage of kept) transcripts.add(passage.documentId);
        if (heard) {
          const screens = (heard.screen?.readings ?? []).map((screen) => ({
            ...screen,
            library: screen.library.filter(
              ({ documentId }) => documentIds === null || documentIds.includes(documentId),
            ),
          }));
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
          const unconfirmed = unconfirmedText(heard.unconfirmed);
          // The words still being transcribed are the others' speech as much as a confirmed line.
          if (kept.length || unconfirmed) {
            contextReasons.push({ via: "read", source: "transcript" });
            textOrigin ??= "transcript";
          }
          messages = withTranscript(
            messages,
            session.show(kept),
            session.showScreens(screens),
            unconfirmed,
          );
        }
        const hasEarlierTurns = messages.length > 1;
        if (heard && hasEarlierTurns) {
          messages = withLineBefore(messages, CALL_SCOPE_NOTE, context.question, context.question);
        }
        if (help && heard?.behind) {
          textBehind = true;
          const text = options.liveTextBehind(kept.length > 0);
          if (kept.length === 0) {
            markdown = text;
            announce("answer.delta", { ...place, answerId, text });
            finish({ status: "done" });
            return;
          }
          markdown = `${text}\n\n`;
          announce("answer.delta", { ...place, answerId, text: markdown });
        }
        if (kept.length > 0) {
          callDocuments?.push(...transcripts);
          if (help) callLanguage = languageSaid(kept);
        }
        // A typed question is searched for itself, said yet or not; a button for the newest lines.
        const ahead =
          help === "question" ? context.question : kept.length > 0 ? newestSaid(kept) : null;
        if (help && helpDocuments !== null && ahead !== null) {
          const transcript = new Set(kept.map((passage) => passage.documentId));
          try {
            const found = await session.find(ahead, controller.signal, {
              rerank: false,
            });
            const fitting = foundWithin(
              found.filter((passage) => !transcript.has(passage.documentId)),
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
      if (inAssistant) {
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
            ? options.documents.searchableBySize(documentIds)
            : [];
        const given = givenUpFront(
          [original ? [original] : [], scope],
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
      if (!(await openSkills()) || !skills) return;
      const sharedWindow = heard?.screen;
      if (finished) return;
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
      const { listed, forced } = skills;
      const opened: SkillSession = skills;
      // The Tools of the providers the core registered (the Connectors that are on), next to
      // the Documents' and the Skills'. A Connector's Tool asks the User first unless it needn't
      // (see `gate`).
      const provided: Tool[] = [];
      // The Question's language stays the Answer's while the Skill it follows names none; a help
      // button and a check have their own rules for it (#1273).
      const keepsQuestionsLanguage = !help && input.toolSet !== "check";
      let skillNamesNoLanguage = false;
      const followed = <T extends { instructions: string }>(skill: T): T => {
        skillNamesNoLanguage = !skillSetsLanguage(skill.instructions);
        return skill;
      };
      if (forced) followed(forced);
      let readable: { ids: string[] | null } | undefined;
      const turn = {
        readable: (documentId: string) => {
          readable ??= { ids: readableAcrossWalls(mindIn ?? place.mindId, turnWall) };
          return readable.ids === null || readable.ids.includes(documentId);
        },
      };
      const roomForOutside = !prepared.window || prepared.window.tokens >= OUTSIDE_TOOLS_WINDOW;
      for (const provider of outside ? [] : options.toolProviders) {
        if (provider.kind === "sources" && !roomForOutside) continue;
        try {
          provided.push(...(await provider.tools(controller.signal, turn)));
        } catch (error) {
          if (finished) return;
          options.reportError(error);
        }
      }
      if (finished) return;
      const fromConnectors = provided.filter((tool) => tool.provider.kind === "connector");
      // Connectors waiting for a sign-in offer nothing. The Answer shows a card for each, which
      // didn't run, and the model is told, so the Answer can say why.
      const signInNeeded = outside ? [] : (options.connectorsNeedingSignIn?.() ?? []);
      for (const connector of signInNeeded) {
        const id = `sign-in:${connector.id}`;
        callStarted({
          id,
          tool: "sign_in",
          source: "connector",
          connector,
          input: {},
          status: "running",
          resultCount: null,
          signInRequired: true,
        });
        callFinished(id, false, null);
      }
      // Web search's Tools, with a model whose provider searches it, while the User has it on (#128).
      const web = outside && !input.web ? undefined : options.web;
      let webService: ExternalService | null = null;
      if (web && (input.web || roomForOutside)) {
        try {
          webService = await web.service(model);
        } catch (error) {
          if (finished) return;
          options.reportError(error);
        }
      }
      if (finished) return;
      const fromWeb: Tool[] =
        web && webService
          ? webTools({
              service: webService,
              question: context.question,
              search: (query, signal) => web.search(model, query, signal),
              save: (address, signal) => web.save(address, place, signal, turnWall),
              passages: (documentId, query, signal) =>
                session.searchDocument(documentId, query, signal),
              read: (toolCallId, call) => webPages.set(toolCallId, call),
              notFiled: (reason) => {
                wallRefusals.add(
                  reason === "walled" ? "folder.wall.pageNotFiled" : "folder.wall.pageNotFiledGone",
                );
              },
            })
          : [];
      const questions = outside ? undefined : options.questions;
      const asksUser =
        questions && input.assistant
          ? {
              ask: (toolCallId: string, question: UserQuestion, signal: AbortSignal) =>
                questions.ask({ ...place, answerId, toolCallId, question }, signal),
              started: (toolCallId: string) => {
                if (finished || toolCalls.some((each) => each.id === toolCallId)) return;
                // The question reaches the User before the Run's card of its call can: the
                // Answer keeps it, so it is still there when the Answer stops at the question.
                callStarted({
                  id: toolCallId,
                  tool: ASK_TOOLS.ask,
                  source: "asks",
                  input: {},
                  status: "running",
                  resultCount: null,
                });
              },
              recorded: (toolCallId: string, question: UserQuestion) => {
                userQuestions.set(toolCallId, question);
                const call = toolCalls.find((each) => each.id === toolCallId);
                if (finished || !call) return;
                call.asked = question;
                writeSoon();
              },
            }
          : null;
      // The question and the User's answer stay in the thread on the call that asked.
      const askInTray =
        asksUser &&
        (async (toolCallId: string, question: UserQuestion, signal: AbortSignal) => {
          asksUser.recorded(toolCallId, question);
          const answer = await asksUser.ask(toolCallId, question, signal);
          asksUser.recorded(toolCallId, { ...question, answer });
          return answer;
        });
      // The Minds' Tools, for an Answer in the assistant (#202). A calculated figure it writes
      // into a Note brings the Analysis run it was worked out by, as Add to note does (#439):
      // this Answer's, or the last Answer's that `answer: true` writes.
      const given = outside ? undefined : options.minds;
      const answersWithRuns = [
        { id: answerId, analyses },
        ...(input.assistant?.lastAnswer ? [input.assistant.lastAnswer.answer] : []),
      ];
      const focusedId = input.assistant?.focused?.mindId ?? null;
      const wallId = turnWall;
      const allMinds = given;
      // Read again in the turn that made them, its changes that the window applies at once read as
      // applied: the window may not have taken them in yet (#2321).
      const appliedRequestsIn = (mindId: string): ReadonlySet<string> =>
        allMinds?.read(mindId, (blocks) => {
          const doc = blocks.doc;
          return doc === null ? new Set<string>() : appliedRequests(doc, mindId, toolCalls);
        }) ?? new Set<string>();
      const minds: MindsForTools | undefined = given && {
        ...given,
        list: () =>
          given
            .list()
            .filter((mind) =>
              wallId ? mind.folderId === wallId : options.wall.walledFolder(mind.id) === null,
            ),
        edit: (mindId, change) =>
          given.edit(mindId, (blocks) => {
            const result = change(blocks);
            if (blocks.doc) {
              const nodes = topLevelBlocks(blocks).map(nodeOf);
              const runs = answersWithRuns.flatMap((each) => figureRunsOfAnswer(each, nodes));
              if (runs.length > 0) installFigureRuns(blocks.doc, runs);
            }
            return result;
          }),
        text: (mindId, name, tokens, ids) =>
          given.text(mindId, name, tokens, ids, appliedRequestsIn(mindId)),
      };
      // A new piece fills the empty Mind the User is in rather than making another (#1109).
      const focusedEmpty =
        minds !== undefined && focusedId !== null && minds.read(focusedId, holdsNothing);
      let documentNames: string[] | undefined;
      let rewriting: Promise<PreparedChatModel> | undefined;
      const mindsTools =
        minds && input.assistant
          ? mindTools({
              minds,
              ids,
              prepared,
              rewriting: () => {
                rewriting ??= options
                  .prepareModel(model, "off", preparation)
                  .catch((error: unknown) => {
                    console.warn(
                      `edit_mind's rewrite couldn't be asked of ${prepared.provider.kind}/${prepared.modelId} without thinking, so it thinks:`,
                      error,
                    );
                    return prepared;
                  });
                return rewriting;
              },
              ...input.assistant,
              ...(askInTray && { ask: askInTray }),
              language: answerLanguage(context.question),
              requestLanguage: detectLanguage(context.question),
              filing,
              notFiled: () => {
                wallRefusals.add("folder.wall.notFiled");
              },
              missingNumberRefused: MISSING_NUMBER_REFUSED[options.interfaceLanguage()],
              ...(wallId && {
                wallMessage: translate(options.interfaceLanguage(), "folder.wall.refusal"),
                wallRefused: () => {
                  wallRefusals.add("folder.wall.refusal");
                },
                outsideMind: (name) =>
                  (allMinds?.list() ?? []).some(
                    (mind) =>
                      mind.folderId !== wallId &&
                      (mind.id === name ||
                        mind.name.toLocaleLowerCase() === name.toLocaleLowerCase()),
                  ),
              }),
              searchedPassages: () =>
                toolCalls.some(
                  (call) =>
                    call.status === "done" &&
                    ((call.tool === DOCUMENT_TOOLS.search && (call.resultCount ?? 0) > 0) ||
                      (call.webPage !== undefined && "documentId" in call.webPage)),
                ),
              figure: (marker) => (calculating ? figures.figure(marker) : null),
              blocksOf: (text) => {
                const citationCounts = new Map<string, number>();
                const bumpCitation = (check: unknown, delta: number) => {
                  const state = typeof check === "string" ? check : "other";
                  citationCounts.set(state, Math.max(0, (citationCounts.get(state) ?? 0) + delta));
                };
                let unrecorded = 0;
                let firstUnrecorded = -1;
                const written = session.citeWrittenIds(
                  withoutFootnoteDefinitions(setAsideMarksInWords(text, setAsideWords)),
                  notKept,
                );
                // A marker is the Analysis's own table, not text typed again. This Answer's
                // Analyses name their markers first; the last Answer's stand for the rest, as
                // its markers can be written into a Note in a later turn.
                const markerAnalyses = [
                  ...analyses,
                  ...(input.assistant?.lastAnswer?.answer.analyses ?? []),
                ];
                const last = input.assistant?.lastAnswer?.answer;
                const markerRuns = [
                  ...analyses.map((analysis) => ({ answerId, analysis })),
                  ...(last?.analyses ?? []).map((analysis) => ({
                    answerId: last?.id ?? "",
                    analysis,
                  })),
                ];
                const markdown = withAnalysisResults(
                  calculating ? withPrintedFigures(citeFigures(written)) : written,
                  markerAnalyses,
                  answerLanguage(context.question),
                );
                const link = (source: NamedSource) => {
                  const marker = session.markerFor(source);
                  return marker === null ? null : `[^${marker}]`;
                };
                documentNames ??= options.documents
                  .searchableBySize(input.documentIds)
                  .map((each) => each.name);
                const names = documentNames;
                const known = (source: NamedSource) =>
                  namesOneOf(source.name, names) || link({ ...source, location: null }) !== null;
                const asText = sourcesAsText(markdown, known);
                const sourced = linkKnownSources(markdown, known, link);
                const tables = linkTableSources(sourced.text, link);
                const checked = session.checkedNodes(quotedWordsIn(tables.markdown));
                const drawn = withAnalysisPictures(
                  markdownToBlocks(
                    checked.translated.length > 0
                      ? withoutQuotationMarks(tables.markdown, new Set(checked.translated))
                      : tables.markdown,
                  ),
                  markerAnalyses,
                );
                const cited = drawn.flatMap((block, index) =>
                  withCitations([block], (marker) => {
                    const node = checked.node(marker);
                    if (!node) {
                      unrecorded++;
                      if (firstUnrecorded < 0) firstUnrecorded = index;
                    } else {
                      bumpCitation(node.attrs?.check, 1);
                    }
                    return node;
                  }),
                );
                // A marker no figure was recorded for is the mark that says so, and the change says
                // which; the mark's words read from a Note are the mark again (#2577).
                const unwritten = new Set<number>();
                const uncited = withMissingNumbers(
                  calculating
                    ? withCalculatedFigures(
                        cited,
                        (marker) => figures.figure(marker),
                        { id: answerId, analyses },
                        (marker) => unwritten.add(marker),
                      )
                    : cited,
                );
                // An Analysis's own table names the rows and files it read, so content that gives one isn't uncited.
                const bound = withAnalysisTables(uncited, markerRuns);
                const placed = placeCitationsInBlocks(bound);
                for (const dropped of placed.dropped) {
                  bumpCitation(dropped.attrs?.check, -1);
                }
                let remaining = 0;
                for (const count of citationCounts.values()) remaining += count;
                const notFound = citationCounts.get("not-found") ?? 0;
                const blocks = asGenerated(placed.blocks);
                return {
                  blocks,
                  cited: remaining + countBoundTables(bound),
                  notFound,
                  unrecorded,
                  firstUnrecorded,
                  sourcesAsText: asText,
                  droppedSources: sourced.dropped,
                  unlinkedSources: tables.unlinked,
                  extraCells: tables.extraCells,
                  figuresLeftOut:
                    unwritten.size > 0 ? figuresLeftOut(unwritten.size, analyses) : undefined,
                  analysisTables: analysisTablesOf(markerRuns),
                  chartsPlaced: chartsPlacedIn(written, markerAnalyses),
                };
              },
              changed: (toolCallId, change) => {
                firstMindWordAt ??= Date.now();
                mindChanges.set(toolCallId, change);
                // On its card at once: a Mind changes while the call is still being written.
                const call = toolCalls.find((each) => each.id === toolCallId);
                if (call && !finished) {
                  call.mindChange = change;
                  writeSoon();
                }
              },
              checkRecorded: (toolCallId, change) => {
                if (mindChanges.has(toolCallId)) mindChanges.set(toolCallId, change);
                const call = toolCalls.find((each) => each.id === toolCallId);
                // A call whose change was taken back has no card to say it on.
                if (!call?.mindChange) return;
                call.mindChange = change;
                if (!finished) writeSoon();
                else if (turns.get(answerId) === ownTurn)
                  options.conversations.writeToolCalls(answerId, toolCalls);
              },
              failed: (toolCallId, problem) => {
                if (problem) mindProblems.set(toolCallId, problem);
                // Whatever it wrote as its input came in was taken back: nothing of it counts.
                mindChanges.delete(toolCallId);
                const call = toolCalls.find((each) => each.id === toolCallId);
                if (call?.mindChange) {
                  delete call.mindChange;
                  writeSoon();
                }
              },
              signal: controller.signal,
              now: () => new Date(),
            })
          : null;
      if (mindsTools) settleMinds = (failed) => mindsTools.settle(failed);
      const commands = outside ? undefined : options.commands;
      commandsOffered =
        commands && input.assistant
          ? commandTools({
              host: commands.host,
              findable: (mindId, wall) => commands.findable(mindId, wall),
              focusedMindId: focusedId,
              wallId,
              filing,
              titledPages: options.documents.searchableNames(documentIds, LISTED_DOCUMENTS)
                .webPages,
              renames: input.assistant.renames,
              answerId,
              runId: randomUUID(),
              offered: input.assistant.commands?.offered ?? [],
              clientId: input.assistant.commands?.clientId ?? null,
              language: answerLanguage(context.question),
              steps: commands.steps,
              ...(askInTray && { ask: askInTray }),
              reask: async (toolCallId, changed) => {
                const first = commandApprovals.get(toolCallId);
                if (!first) return false;
                return options.approvals.request({ ...first, ask: changed }, controller.signal);
              },
              found: (toolCallId, found) => commandsFound.set(toolCallId, found),
              ran: (toolCallId, done) => {
                commandsDone.set(toolCallId, done);
                // Stopped while its window's command started, the call returns after the Answer.
                if (finished) laterCall(toolCallId, { done });
              },
              failed: (toolCallId, problem) => commandProblems.set(toolCallId, problem),
              // A window's command that went on, a Check for one, ends after its call: its card
              // says so then, while the Answer is written or after it.
              ended: laterCall,
              signal: controller.signal,
            })
          : null;
      const asking = asksUser ? askTool(asksUser) : null;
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
        wroteIntoMind: () =>
          [...mindChanges.values()].some((change) => change.proposals > 0 || change.revised),
        setAsideInWords: (text) => setAsideMarksInWords(text, setAsideWords),
        ...(calculating && {
          calculate: calculateFigures,
          figureProblems: () => figures.problems(),
          citeFigures,
        }),
      };
      const runtime = outside ? undefined : options.analysisRuntime;
      /** A Passage the model was given, by its short id, and its version's Units: what a sheet's Tools read. */
      const shownPassage = (id: string) => {
        const named = id.trim().toLowerCase();
        const shown = session.shownPassages().find((each) => each.id.toLowerCase() === named);
        const source = shown ? searched.citationSource(shown.passageId) : null;
        if (!source || source.documentDeleted) return null;
        return {
          source,
          units: searched.pageTexts(source.documentId, source.contentHash, null, null),
        };
      };
      // A workbook's own formulas, traced and worked out again (#2347): offered with calculate.
      const fromWorkbooks: Tool[] = workbookToolsOffered
        ? workbookTools({
            passage: shownPassage,
            passageOf: (documentId, page) =>
              options.documents.passagesCovering(documentId, page, page, true)[0]?.passageId ??
              null,
            figure: recordWorkbookFigure,
            language: answerLanguage(context.question),
          })
        : [];
      const analysing =
        offersAnalysis(prepared.capabilities) && input.toolSet === undefined && !help;
      const recorder = createAnalysisRecorder({
        figure: (figure) => figures.record(figure),
        language: answerLanguage(context.question),
      });
      // Once run_code couldn't get Python in this Answer, a cut range has nowhere else to go.
      let pythonMissed = false;
      const ranAnalysis = (toolCallId: string, analysis: AnswerAnalysis) => {
        if (analysis.end.kind === "unavailable" && analysis.end.reason === "python") {
          pythonMissed = true;
        }
        analyses.push(analysis);
        analysisCalls.set(toolCallId, {
          number: analysis.number,
          title: analysis.title,
          documents: [
            ...new Set([
              ...(analysis.files ?? []).map((each) => each.documentName),
              ...analysis.inputs.map((each) =>
                each.kind === "range"
                  ? each.citation.documentName
                  : each.input.citation.documentName,
              ),
            ]),
          ],
          end: analysis.end.kind,
          ...(analysis.end.kind === "unavailable" && { reason: analysis.end.reason }),
          ...(analysis.end.kind === "unavailable" &&
            analysis.end.python && { python: analysis.end.python }),
          ...(analysis.end.kind === "timed-out" && { limitMs: analysis.end.limitMs }),
        });
        writeSoon();
      };
      // Code in the OS sandbox on whole files (ADR-0025): never from outside, never unsandboxed.
      const code = !outside && options.code?.runner.level === "os" ? options.code : undefined;
      const codeOffered =
        code !== undefined &&
        analysing &&
        offersCode(prepared.capabilities) &&
        (input.analyse === true || options.documents.searchableBySize(documentIds).length > 0);
      const fromAnalysis: Tool[] =
        runtime?.languages.some((each) => each.language === "python") &&
        analysing &&
        (input.analyse === true ||
          options.documents.searchableHasSheets(documentIds) ||
          options.documents.searchableHasTables(documentIds))
          ? [
              analysisTool({
                recorder,
                runtime,
                passage: shownPassage,
                number: (given) => figures.number(given),
                figure: (figure) => figures.record(figure),
                language: answerLanguage(context.question),
                now: () => new Date(),
                ran: ranAnalysis,
                ...(options.documents.wholeFile && { wholeFile: options.documents.wholeFile }),
                ...(options.documents.unreadParts && {
                  unreadParts: options.documents.unreadParts,
                }),
                // Asked at each call: Python can fail to download partway through the Answer.
                codeOffered: () =>
                  codeOffered && code?.runner.pythonUsable() === true && !pythonMissed,
              }),
            ]
          : [];
      const fromCode: Tool[] =
        code && codeOffered
          ? [
              runCodeTool({
                runner: code.runner,
                document: async (id) => {
                  const shown = shownPassage(id);
                  if (!shown) return null;
                  const file = await code.file(shown.source.documentId).catch((error: unknown) => {
                    options.reportError(
                      new Error(
                        `run_code couldn't have the file of Document ${shown.source.documentId}.`,
                        { cause: error },
                      ),
                    );
                    return null;
                  });
                  return file === null
                    ? { missing: shown.source }
                    : {
                        source: shown.source,
                        path: file.path,
                        readHiddenSheets: file.readHiddenSheets,
                      };
                },
                recorder,
                language: answerLanguage(context.question),
                now: () => new Date(),
                ran: ranAnalysis,
                analysisOffered: fromAnalysis.length > 0,
              }),
            ]
          : [];
      // Scripts can run when a Skill has some, unless the User turned them off.
      const scripts = !outside && opened.hasScripts && options.scripts.enabled();
      const fromSkills: Tool[] =
        listed.length > 0 || (forced && forced.files.length > 1)
          ? skillTools({
              loadable: listed.length > 0,
              useSkill: async (name) =>
                loadedSkillText(followed(await opened.load(name)), { withFiles: true, scripts }),
              skill: (name) => opened.skill(name),
              readSkillFile: (skill, path) => opened.readFile(skill, path),
              ...(scripts && {
                scripts: {
                  access: (skillDir) => options.scripts.access(skillDir),
                  run: (_input, call) => runScript(call),
                },
              }),
            })
          : [];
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
      let mindsNow: { id: string; name: string }[] | null = null;
      const mindsListed = () => {
        mindsNow ??= minds?.list() ?? [];
        return mindsNow;
      };
      const changedAMind = () => [...mindChanges.values()].some(changesAMind);
      const missingMindNames = () => [
        ...new Set(
          [...mindProblems.values()].flatMap((problem) =>
            problem.kind === "not-found" && problem.name !== "" ? [problem.name] : [],
          ),
        ),
      ];
      const endedAfterRefusal = () => !changedAMind() && missingMindNames().length > 0;
      /** What the turn asked for that is the User's alone, each once (#2252). */
      const refusedCommands = () => [
        ...new Map(
          [...commandsDone.values()].flatMap(({ yours, folder }) =>
            yours ? [[`${yours} ${folder?.id ?? ""}`, { yours, folder }] as const] : [],
          ),
        ).values(),
      ];
      /**
       * The lines the reply ends with, each in any language: why work stayed out of a Folder,
       * worded by the wall as it is now, since one lifted meanwhile is no wall (#2250), and each
       * command asked for that is the User's alone, in the card's own words (#2252).
       */
      const refusalLines = (): ((language: Language) => string)[] => {
        const lifted = turnWall !== null && options.wall.walledFolderId(turnWall) === null;
        return [
          ...[...wallRefusals]
            .map((key) => (key === "folder.wall.refusal" && lifted ? "folder.wall.changed" : key))
            .map((key) => (each: Language) => translate(each, key)),
          ...refusedCommands().map(
            ({ yours, folder }) =>
              (each: Language) =>
                yoursLine(each, yours, folder),
          ),
        ];
      };
      /**
       * `text` with every copy of each refusal line cut where it stands (#2407): a copy with
       * straight quotes is found after `sameWords`, and the words around it stay as they were
       * written, so the judge reads the model's own text (#2252). `sameWords` swaps each quote for
       * one character, so an offset found in the compared text is the same offset in the original.
       */
      const withoutRefusals = (text: string) =>
        refusalLines()
          .flatMap((line) => LANGUAGES.map(line))
          .reduce((cut, line) => {
            const words = sameWords(line);
            for (let at = sameWords(cut).indexOf(words); at >= 0; ) {
              cut = cut.slice(0, at) + cut.slice(at + line.length);
              at = sameWords(cut).indexOf(words, at);
            }
            return cut;
          }, text);
      // Call help is offered no Tool that changes a Note or runs a command, and its reply is lines
      // for the User to say: a claim of a change can't be the app's, so it isn't checked (#2526).
      const checksChanges = Boolean(mindsTools || commandsOffered) && !help;
      const heldBack = holdBack(() => mindsListed().map((mind) => mind.name));
      // After a command that was refused, failed or not allowed, the reply shows only once it is
      // checked: what it says of that command could be untrue, and a Stop meanwhile would leave it
      // unchecked (#2407). A sentence that may claim a change waits only for a check that runs.
      const shownUpTo = (text: string) =>
        toolCalls.some(
          (call) =>
            call.tool === COMMAND_TOOLS.run &&
            (call.status === "failed" || call.command?.yours !== undefined),
        )
          ? 0
          : checksChanges
            ? heldBack(text)
            : text.length;
      // Asked again inside the turn, the model reads what applied as applied: the window may not
      // have taken it in yet, and told it waits, the model tells the User so.
      const appliedInTurn: ChangeStates = (change) =>
        minds?.read(change.mindId, (blocks) => {
          const doc = blocks.doc;
          return doc !== null && appliedAsAsked(doc, change, toolCalls)
            ? { waiting: 0, accepted: 0, rejected: 0, applied: true }
            : null;
        }) ?? null;
      const claimedTools: TurnCheck = {
        name: "claimed-tool",
        check: (text) => {
          const tools = unrunToolClaims(text, toolCalls, input.assistant?.earlierCalls ?? []);
          return tools.length > 0
            ? {
                claims: [],
                tools,
                note: unrunToolsNote(
                  tools,
                  toolCalls,
                  options.readableMindName,
                  calculating,
                  appliedInTurn,
                ),
              }
            : null;
        },
      };
      // An Answer the User reads holds its claims of Tools to its calls; a check's, a cell's or a
      // call's help is read by its own flow, which offers no calculate to call.
      const readByUser = !outside && !help && !input.task && input.toolSet !== "check";
      const turnChecks: TurnCheck[] = [
        ...(checksChanges
          ? [
              {
                name: "claimed-change",
                check: async (text: string) => {
                  // A refusal's own line says what wasn't done: never read as a claim (#2407),
                  // also copied with straight quotes (#2252).
                  const reply = withoutRefusals(text);
                  if (reply.trim() === "") return null;
                  activity = "checking-claims";
                  showPhase();
                  try {
                    let judgeModel = prepared.model;
                    if (prepareQuick) {
                      try {
                        judgeModel = await prepareQuick(model, prepared, false, preparation);
                      } catch (error) {
                        console.error(
                          `The quick-tasks model couldn't be used for the change-claim check: ${messageOf(error)}`,
                        );
                      }
                    }
                    mindsNow = null;
                    const checked = await inStep("change-claim-check", () =>
                      claimsNoCallMade(reply, toolCalls, mindsListed(), focusedId, {
                        model: judgeModel,
                        request: context.question,
                        names: options.readableMindName,
                        states: appliedInTurn,
                        parts: (mindId, part) =>
                          minds?.read(mindId, (blocks) => partSpan(blocks, part)) ?? null,
                        signal: controller.signal,
                      }),
                    );
                    // Any claim that stands, and a check that couldn't run, name what the turn
                    // refused as the User's alone, whatever the judge took a claim to be about, so
                    // none of it reads as done (#2407). Only a verdict asks again.
                    const refused = new Set<string>(refusedCommands().map(({ yours }) => yours));
                    const claimed =
                      checked.claims.length > 0 ||
                      checked.commands.length > 0 ||
                      checked.unfinished === true;
                    const commands =
                      claimed || checked.failed
                        ? CLAIMED_COMMANDS.filter(
                            (each) => checked.commands.includes(each) || refused.has(each),
                          )
                        : [];
                    if (!claimed)
                      return commands.length > 0 ? { claims: [], commands, note: "" } : null;
                    return {
                      // A request said done and left undone is a change claimed, for the line
                      // under the reply (#2878).
                      claims:
                        checked.unfinished && checked.claims.length === 0
                          ? (["changed"] satisfies ClaimedChange[])
                          : checked.claims,
                      commands,
                      note: askAgainNote(
                        checked,
                        toolCalls,
                        options.readableMindName,
                        appliedInTurn,
                      ),
                    };
                  } finally {
                    activity = "writing";
                    showPhase();
                  }
                },
              },
            ]
          : []),
        {
          name: "refused-no-reply",
          check: (text) => {
            if (text.trim() !== "" || !endedAfterRefusal()) return null;
            const missing = missingMindNames();
            const named =
              missing.length === 1
                ? `there is no note called “${missing[0]}”`
                : `there are no notes called ${missing.map((name) => `“${name}”`).join(", ")}`;
            return {
              claims: [],
              writeOnly: true,
              note: `Your reply is empty. Say in the User's language that ${named}, and that the change wasn't made. Don't say that you changed anything.`,
            };
          },
        },
        {
          // The Organize call said the User asked for more: an empty reply is asked once for it.
          name: "organize-rest",
          check: (text) => {
            const asked = organizedAndAsked();
            if (text.trim() !== "" || asked === null) return null;
            return {
              claims: [],
              note: `Your reply is empty. The User also asked, as the call put it: “${asked}”. Answer that now, in the User's language, leaving organizing and tagging out.`,
            };
          },
        },
        {
          name: "claimed-fixes",
          check: (text) => {
            const unmade = minds
              ? unmadeFixesIn(
                  text,
                  toolCalls,
                  minds,
                  mindsListed().map((mind) => mind.name),
                )
              : null;
            return unmade
              ? {
                  claims: ["changed"],
                  note: unmadeFixesNote(unmade, toolCalls, options.readableMindName, appliedInTurn),
                }
              : null;
          },
        },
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
        {
          name: "unplaced-workbook-figures",
          check: (text) => {
            const written = new Set(
              [...text.matchAll(FIGURE_MARKER)].map((each) => Number(each[1])),
            );
            if (text.trim() === "" || workbookMarkers.some((marker) => written.has(marker)))
              return null;
            const recorded = workbookMarkers.flatMap((marker) => {
              const figure = figures.figure(marker);
              return figure ? [{ marker, shown: figure.shown, label: figure.label }] : [];
            });
            return recorded.length > 0
              ? { claims: [], writeOnly: true, note: unplacedWorkbookFiguresNote(recorded) }
              : null;
          },
        },
        ...(readByUser ? [claimedTools] : []),
        ...(readByUser && coverage?.kind === "largest"
          ? [
              {
                name: "coverage-left",
                check: (text: string) => {
                  const note = coverageNudge(coverage, coverageSized, text);
                  return note ? { claims: [], writeOnly: true, note } : null;
                },
              },
            ]
          : []),
      ];
      // The search made first takes the User's words as the query before the model has read them,
      // which is right only for a Question about the Documents. So it is made only on a turn that is
      // one by construction, offered no Tool that writes a Mind (a Question asked in a Mind, or an
      // outside agent's), in a flow the list admits the model to. A request in the assistant may be
      // a write, a follow-up or anything else, and keeps the loop. Call help already searches
      // first; a check or a Task's Run keeps its loop.
      const writesMinds = mindsTools?.tools.some((tool) => tool.name !== MIND_TOOLS.read) ?? false;
      const retrieveFirst =
        !help &&
        !input.task &&
        (input.toolSet ?? "answer") === "answer" &&
        !writesMinds &&
        (options.retrievesFirst?.(prepared, flow) ?? false);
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
        instructions: (
          mode,
          {
            passages,
            oneReply = false,
            skillTools: withSkillTools = false,
            connectorTools = false,
            sourceTools = false,
            webTools: withWebTools = false,
            mindTools: withMindTools = false,
            analysisTools: withAnalysisTools = false,
            codeTools: withCodeTools = false,
            workbookTools: withWorkbookTools = false,
            commandTools: withCommandTools = false,
          } = {},
        ) =>
          [
            base,
            mode === "no-documents"
              ? [
                  scoped && input.emptyScope
                    ? EMPTY_SCOPE_NOTE
                    : noDocumentsNote(input.emptyScope, library?.total ?? 0),
                  ...(withMindTools ? [MINDS_ARE_NOT_DOCUMENTS] : []),
                ].join(" ")
              : documentInstructions(
                  mode,
                  options.documents.searchableNames(documentIds, LISTED_DOCUMENTS),
                  passages,
                  scoped,
                  calculating,
                  withMindTools || ids.size() > 0,
                  {
                    writeFirst,
                    minds: withMindTools,
                    library,
                    given: context.given === true,
                    oneReply,
                  },
                ),
            inAssistant && !help ? SEARCH_SCOPE_RULE : "",
            stillReadingNote(options.documents.reading(documentIds)),
            coverageInstructions(coverage, asked.each, coverageSized),
            skillInstructions(listed, forced, withSkillTools, scripts),
            connectorTools ? connectorInstructions(fromConnectors, mode === "no-documents") : "",
            sourcesInstructions(sourceTools),
            webInstructions(withWebTools),
            workingCopyNote(original?.name ?? null),
            exampleNote(exampleNames),
            mindInstructions(withMindTools, {
              inAssistant: mindsTools !== null && !help,
              lastAnswer: input.assistant?.lastAnswer != null,
              commands: withCommandTools,
            }),
            commandInstructions(withCommandTools),
            input.assistant && !help ? THIS_DOCUMENT_RULE : "",
            emptyMindNote(withMindTools, focusedEmpty),
            analysisInstructions(withAnalysisTools),
            codeInstructions(withCodeTools, withAnalysisTools),
            workbookInstructions(withWorkbookTools),
            meetingInstructions(heard !== null, unmarked, Boolean(heard?.screen?.readings.length)),
            signInNeededInstructions(signInNeeded.map((connector) => connector.name)),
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
        ...(input.mindsLine && { mindsLine: input.mindsLine }),
        ...(input.onScreenLine && { onScreenLine: input.onScreenLine }),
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
        tools: [
          ...provided,
          ...fromSkills,
          ...fromWeb,
          ...(mindsTools?.tools ?? []),
          ...fromAnalysis,
          ...fromCode,
          ...fromWorkbooks,
          ...(commandsOffered?.tools ?? []),
          ...(asking ? [asking] : []),
        ],
        gate,
        streamsInput,
        toolSet: input.toolSet ?? (help ? "documents" : undefined),
        ...(help &&
          !options.helpFormJudged?.() && { ownLines: (text: string) => helpOwnLines(help, text) }),
        ...(help === "question" && { askedLines: helpAskedLines }),
        ...(asksAnew && { asksAnew }),
        ...(input.outputKind && { outputKind: input.outputKind }),
        ...(keepsQuestionsLanguage && {
          languageNote: () => (skillNamesNoLanguage ? skillLanguageNote(language) : null),
        }),
        thirdParty: contextReasons,
        support: startingSupport(prepared.support, supportByModel.get(learntKey)),
        writeThenCite: writeFirst,
        retrieveFirst,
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
        ...(input.assistant
          ? {
              turnChecks,
              shownUpTo,
              // A command that only acted on the window, or that is the User's alone, ends the
              // turn: its card is the reply (#1421), and a refusal's line follows it
              // (`appSuffix`).
              mayEndBlank: () =>
                changedAMind() ||
                [...commandsDone.values()].some((done) => done.window !== undefined || done.yours),
              blankReply: () => {
                if (!endedAfterRefusal()) return null;
                const language = answerLanguage(context.question);
                const missing = missingMindNames();
                const [only] = missing;
                if (missing.length === 1 && only !== undefined) {
                  return translate(language, "answer.refused.noSuchMind", { name: only });
                }
                const quoted = missing.map((name) => `“${name}”`);
                return translate(language, "answer.refused.noSuchMind.many", {
                  names:
                    language === "zh-CN"
                      ? quoted.join("、")
                      : `${quoted.slice(0, -1).join(", ")} and ${quoted.at(-1) ?? ""}`,
                });
              },
            }
          : input.checkScales
            ? {
                turnChecks: [
                  {
                    name: "changed-scale",
                    check: (text: string) => {
                      const found = scaleChangeIn(text);
                      return found
                        ? { note: changedScaleNote(found, calculating), claims: [] }
                        : null;
                    },
                  },
                ],
              }
            : readByUser && { turnChecks: [claimedTools] }),
        // Every Answer, in the assistant or a Note, ends with its refusal lines after the model's
        // reply, after none, and after a reply asked again that then failed, so the reply and the
        // card never disagree and the card keeps only its button (#2252).
        appSuffix: (reply) => {
          const language = answerLanguage(context.question);
          // Whether the reply says `text` or names it: a letter, mark or digit right before it is
          // another number or word, so "13 Documents couldn't be sorted." doesn't say
          // "3 Documents couldn't be sorted."; a name also takes none right after it, so
          // "Rental" doesn't name "Rent" (#2252). Quotes may be straight where the app writes
          // them typographic.
          const words = sameWords(reply);
          const holds = (text: string, ends: boolean) => {
            if (text === "") return false;
            const escaped = sameWords(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const after = ends ? "(?![\\p{L}\\p{M}\\p{N}])" : "";
            return new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escaped}${after}`, "u").test(words);
          };
          const says = (line: string) => holds(line, false);
          const saysName = (name: string) => holds(name, true);
          // What a command did, in the app's own words, so the reply and the card agree
          // (#2252): the Folders Organize proposed for the Documents, which the app alone says
          // (#1569), and the Tags merged.
          const resultLines: ((each: Language) => string)[] = [];
          for (const done of commandsDone.values()) {
            const folders = done.folders;
            if (done.command === "documents.organize" && folders && folders.length > 0)
              resultLines.push((each) => proposedText(each, folders));
            const tags = done.tags;
            const tagged = done.items.length;
            if (done.command === "documents.tagWithAi" && tags && tags.length > 0)
              resultLines.push((each) => proposedTagsText(each, tagged, tags));
            if (done.command === "documents.organize" && done.untouched) {
              const count = done.untouched;
              resultLines.push((each) =>
                translate(
                  each,
                  count === 1 ? "answer.commands.untouched.one" : "answer.commands.untouched",
                  { count },
                ),
              );
            }
            if (done.command === "documents.organize" && done.unsorted) {
              const count = done.unsorted;
              resultLines.push((each) =>
                translate(
                  each,
                  count === 1 ? "answer.commands.unsorted.one" : "answer.commands.unsorted",
                  { count },
                ),
              );
            }
            // Asked again and still nothing: the reply says what wasn't done, never nothing.
            if (PROPOSES.has(done.command) && done.alsoAsked && reply.trim() === "") {
              const asked = done.alsoAsked;
              resultLines.push((each) =>
                translate(each, "answer.commands.notDone", { asked: escapeMarkdownText(asked) }),
              );
            }
            const merges = done.merges;
            if (
              done.command === "tag.merge" &&
              merges &&
              merges.length > 0 &&
              !merges.every((pair) => saysName(pair.from) && saysName(pair.into))
            ) {
              resultLines.push((each) =>
                translate(each, "answer.commands.merged", {
                  parts: merges
                    .map((pair) =>
                      translate(each, "answer.commands.mergePart", {
                        from: pair.from,
                        into: pair.into,
                      }),
                    )
                    .join(translate(each, "library.review.separator")),
                }),
              );
            }
          }
          // Said in either language, a line is said: a reply can copy an earlier Answer's, with
          // straight quotes too (#2252).
          const lines = [...resultLines, ...refusalLines()].filter(
            (line) => !LANGUAGES.some((each) => says(line(each))),
          );
          return lines.length === 0
            ? null
            : lines.map((line) => line(language)).join(language === "zh-CN" ? "" : " ");
        },
        signal: controller.signal,
      });
      // A judge's call counts here as it is made, the claimed-change check's too (./judge).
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
            activity = event.phase;
            showPhase();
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
          case "claims-unbacked":
            unbackedClaims = event.claims;
            unbackedCommands = event.commands ?? [];
            unrunTools = event.tools ?? [];
            writeSoon();
            break;
          case "asked-again":
            askedAgainFor = event.tools;
            writeSoon();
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
            // The card says where the Tool comes from, from its provider, as Minds store it.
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
          case "tool-call-finished": {
            const webPage = webPages.get(event.id);
            const mindChange = mindChanges.get(event.id);
            const mindProblem = mindProblems.get(event.id);
            const analysis = analysisCalls.get(event.id);
            const found = commandsFound.get(event.id);
            const command = commandsDone.get(event.id);
            const commandProblem = commandProblems.get(event.id);
            const question = userQuestions.get(event.id);
            callFinished(event.id, event.ok, event.resultCount, {
              ...(analysis && { analysis }),
              ...(event.passages && { passages: [...event.passages] }),
              ...(event.error && { error: event.error }),
              ...(webPage && { webPage }),
              ...(mindChange && { mindChange }),
              ...(mindProblem && { mindProblem }),
              ...(found && { found }),
              ...(command && { command }),
              ...(commandProblem && { commandProblem }),
              ...(question && { asked: question }),
            });
            break;
          }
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
      await settleMinds(outcome.status === "failed");
      finish(outcome);
    };
    inFlow(flow, run).catch(async (error: unknown) => {
      options.reportError(error);
      await settleMinds(true).catch(options.reportError);
      finish({ status: "failed", error: classifyProviderError(error) });
    });
  }

  /** An Answer in its Mind: a Block right after its Question in the Mind's Yjs document. */
  const mindHome = (mindId: string, answerId: string): AnswerHome => ({
    place: { mindId },
    write(answer, outcome) {
      if (!options.mindExists(mindId)) return false;
      return content.edit(mindId, (blocks) => {
        const found = findBlock(blocks, ANSWER_BLOCK, answerId);
        if (!found) return false;
        const { element } = found;
        const nodes = answer.blocks();
        if (blocks.doc)
          installFigureRuns(
            blocks.doc,
            figureRunsOfAnswer({ id: answerId, analyses: answer.analyses }, nodes),
          );
        syncContent(element, nodes);
        const calls = answer.toolCalls.length > 0 ? JSON.stringify(answer.toolCalls) : null;
        if (textAttribute(element, "toolCalls") !== calls)
          setAttributes(element, { toolCalls: calls });
        if (answer.support && textAttribute(element, "citationSupport") !== answer.support) {
          setAttributes(element, { citationSupport: answer.support });
        }
        // Beside the Blocks, by the Answer's id: a later Question above which it stands reads it.
        if (blocks.doc) setTextOrigin(blocks.doc, [answerId], answer.textOrigin);
        if (outcome) {
          setAttributes(element, {
            status: outcome.status,
            errorKind: outcome.status === "failed" ? outcome.error.kind : null,
            errorMessage: outcome.status === "failed" ? outcome.error.message : null,
            errorResetsAt: (outcome.status === "failed" && outcome.error.resetsAt) || null,
            errorSignInRoute: (outcome.status === "failed" && outcome.error.signInRoute) || null,
            generatedHash: contentHash(element),
          });
        }
        return true;
      });
    },
  });

  /**
   * An Answer the User edited, written again (#94): nothing is written while
   * it streams, and once it is finished it goes over the User's version as
   * Proposals of one request (../proposals/write, `proposeBlocks`), replacing
   * any still waiting in it. Its model, searches and how it cited are the new
   * Answer's; it counts as unedited again once every change is accepted.
   * Stopped, it writes nothing; failed, the Answer says why, as it is.
   */
  const changesHome = (mindId: string, answerId: string, model: ChatModelChoice): AnswerHome => ({
    place: { mindId },
    write(answer, outcome) {
      if (!options.mindExists(mindId)) return false;
      const there = content.read(mindId, (blocks) => !!findBlock(blocks, ANSWER_BLOCK, answerId));
      if (!there || !outcome || outcome.status === "stopped") return there;
      if (outcome.status === "failed") {
        return content.edit(mindId, (blocks) => {
          const found = findBlock(blocks, ANSWER_BLOCK, answerId);
          if (found) {
            setAttributes(found.element, {
              status: "failed",
              errorKind: outcome.error.kind,
              errorMessage: outcome.error.message,
              errorSignInRoute: outcome.error.signInRoute ?? null,
            });
          }
          return !!found;
        });
      }
      const request = randomUUID();
      // Its changes wait for the User: accepting them saves the Checkpoint.
      const change = options.changes.start({
        mindId,
        request,
        made: { source: "answer", providerId: model.providerId, modelId: model.modelId, answerId },
      });
      const wrote = change.write((blocks) => {
        const found = findBlock(blocks, ANSWER_BLOCK, answerId);
        if (!found) return { changed: false, value: null };
        const { element } = found;
        resolveProposals(element, () => true, "reject");
        const nodes = answer.blocks();
        if (blocks.doc)
          installFigureRuns(
            blocks.doc,
            figureRunsOfAnswer({ id: answerId, analyses: answer.analyses }, nodes),
          );
        proposeBlocks(element, nodes, request, randomUUID);
        setAttributes(element, {
          status: "done",
          errorKind: null,
          errorMessage: null,
          errorSignInRoute: null,
          providerId: model.providerId,
          modelId: model.modelId,
          toolCalls: answer.toolCalls.length > 0 ? JSON.stringify(answer.toolCalls) : null,
          citationSupport: answer.support,
        });
        return { changed: true, value: null };
      });
      if (wrote.kind !== "written") return false;
      // What it holds once every change is accepted is what the model wrote.
      const generated = docOf(content.state(mindId));
      try {
        const blocks = generated.getXmlFragment(MIND_CONTENT_FIELD);
        generated.transact(() => {
          resolveProposals(blocks, (ref) => ref.request === request, "accept");
        });
        const found = findBlock(blocks, ANSWER_BLOCK, answerId);
        const generatedHash = found ? contentHash(found.element) : null;
        content.edit(mindId, (live) => {
          const element = findBlock(live, ANSWER_BLOCK, answerId)?.element;
          if (element) setAttributes(element, { generatedHash });
        });
      } finally {
        generated.destroy();
      }
      return true;
    },
  });

  /** An Answer in one of the assistant's conversations: its row, with its Markdown and Citations. */
  const conversationHome = (conversationId: string, answerId: string): AnswerHome => ({
    place: { mindId: null, conversationId },
    write: (answer, outcome) =>
      options.conversations.writeAnswer(answerId, {
        text: answer.markdown,
        citations: answer.citations(),
        figures: answer.figures(),
        analyses: answer.analyses,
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
   * data flow; or why it can't be asked now: Questions can't be asked yet, or the Skill
   * it forces is off or gone. A model picked on a provider since removed falls back to
   * the default.
   */
  async function readyModel(
    picked: ChatModelChoice | null,
    forcedSkill: string | null,
  ): Promise<{ model: ChatModelChoice; consentNeeded: boolean } | NotAsked> {
    const choice = picked && options.providerExists(picked.providerId) ? picked : undefined;
    const readiness = await options.readiness(choice);
    if (!readiness.ready) return { asked: false, reason: "not-ready", readiness };
    // A forced Skill that is off or gone: say so rather than answer without it.
    const skillState = forcedSkill ? options.skills.availability(forcedSkill) : "enabled";
    if (forcedSkill && skillState !== "enabled") {
      return { asked: false, reason: "skill-unavailable", skill: forcedSkill, state: skillState };
    }
    return {
      model: { providerId: readiness.provider.id, modelId: readiness.modelId },
      consentNeeded: readiness.consent === "needed",
    };
  }

  /**
   * The Mind a Question in a conversation reads (#544): the one it was asked from, as it
   * is now, where the User was in it first; null when there is none it can read.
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
    onScreen: readonly string[],
    {
      quoted,
      pictured,
      leftOut,
    }: { quoted: Quoted[]; pictured: AskedQuote[]; leftOut: AskedQuote[] },
    commands: CommandWindow | null,
    folderInFront: string | null,
    remake: string | null = null,
    namedScope: SearchScope | null = null,
    everyDocument = false,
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
    // With no Note, the Folder in front (the Library's) is the turn's Folder: its wall is the one read.
    const wallId = mind
      ? options.wall.walledFolder(mind.mindId)
      : folderInFront !== null
        ? options.wall.walledFolderId(folderInFront)
        : wallOfTurn(turn.question);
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
    const shown = callOnly ? [] : namesOnScreen(onScreen, documentIds);
    const ids = (callOnly ? null : mind?.ids) ?? contextCitationsFor(mind?.mindId ?? null, wallId);
    const named = help ? [] : namedMinds(mind?.mindId ?? null, wallId);
    const scopeText =
      callOnly || help || wallId === UNKNOWN_WALL
        ? ""
        : scopeLines(
            nameScope(
              {
                scope: namedScope ?? question.scope,
                mindId: mind?.mindId ?? null,
                wallId,
                documentIds,
                folderInFront,
              },
              {
                itemName: options.scopeItemName,
                folders: options.libraryFolders,
                walledFolderId: options.wall.walledFolderId,
                resolveScope: options.wall.resolveScope,
                searchableCount: options.documents.searchableCount,
                searchableNames: (ids, limit) =>
                  options.documents.searchableNames(ids, limit).names,
                mindFolder: options.mindFolder,
              } satisfies ScopeSource,
            ),
          );
    // A model that can't read pictures is sent none, even a figure the User picked (#118).
    const pictures =
      options.readsImages?.(ready.model) === false
        ? []
        : pictured.flatMap((quote) => {
            const picture = pickedPicture(quote);
            return picture ? [picture] : [];
          });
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
      onScreen: shown,
      scopeLine: scopeText,
      ids,
      pictures,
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
      ...(scopeText && { scopeLine: scopeText }),
      ...(shown.length > 0 && { onScreenLine: onScreenLine(shown) }),
      ...(named.length > 0 && {
        mindsLine: {
          line: mindsLine(named),
          asked: askedText(shown, section?.selection ?? "", question.text, scopeText),
        },
      }),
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
                  onScreen: shown,
                  scopeLine: scopeText,
                  ids,
                  pictures,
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
      forcedSkill: question.forcedSkill,
      analyse: question.analyse,
      consentNeeded: ready.consentNeeded,
      ...(mind && { listening: () => options.liveTranscript(mind.mindId, question.text) }),
      ...(mind && options.noteCall?.(mind.mindId)?.live && { callIn: mind.mindId }),
      ...(help && { help }),
      quoted: callOnly ? [] : quoted,
      pictured: callOnly ? [] : pictured,
      assistant: {
        focused: mind && {
          mindId: mind.mindId,
          // Where the cursor is counts only as a selection when text is selected.
          blockIds: question.focus?.selection ? question.focus.blockIds : [],
        },
        folderId: filedIn(question.scope, question.askedFrom),
        origin: { from: messageReference(conversation.id, answer.id), question: question.text },
        wallId,
        lastAnswer: lastAnswerOf(conversation.id, earlier, filedIn, options.interfaceLanguage()),
        remake,
        ...(everyDocument && { everyDocument }),
        renames: renamesIn(earlier),
        commands,
        touched: touchedIn(earlier),
        earlierCalls: earlier.flatMap((message) =>
          message.kind === "answer" ? message.toolCalls : [],
        ),
      },
    });
    return {
      asked: true,
      conversation,
      questionId: question.id,
      answerId: answer.id,
      ...(leftOut.length > 0 && { leftOut }),
    };
  }

  /** An area's picture as a model takes it (#118), or null when it holds no picture a model reads. */
  function pickedPicture(quote: AskedQuote): AskedPicture | null {
    const match = PICTURE_DATA_URL.exec(quote.picture?.src ?? "");
    if (!match?.[1] || !match[2]) return null;
    return {
      data: new Uint8Array(Buffer.from(match[2], "base64")),
      mediaType: match[1] as AskedPicture["mediaType"],
      alt: quote.quote || englishPlace(quote.location) || "",
    };
  }

  // Only the Document's own name and words are kept and sent: what the caller gave is only looked for.
  function checkQuotes(
    quotes: readonly AskedQuote[],
    mindId: string | null,
    wallId?: string | null,
  ): { quoted: Quoted[]; pictured: AskedQuote[]; leftOut: AskedQuote[] } {
    if (quotes.length === 0) return { quoted: [], pictured: [], leftOut: [] };
    const quoted: Quoted[] = [];
    const pictured: AskedQuote[] = [];
    const leftOut: AskedQuote[] = [];
    const allowed = readableAcrossWalls(mindId, wallId);
    const documents = options.documents.names();
    for (const asked of quotes) {
      if (allowed !== null && !allowed.includes(asked.documentId)) {
        leftOut.push(asked);
        continue;
      }
      const now = options.documents.recheckWhereSelected(asked);
      const name = shownDocumentName({ documentId: asked.documentId }, documents);
      const passages =
        now.check === "found" && name !== null
          ? withoutOverlap(
              options.documents
                .passagesBetween(asked.documentId, 0, Number.MAX_SAFE_INTEGER)
                .filter(
                  (passage) =>
                    passage.contentHash === now.contentHash && holdsUnitsOf(passage, now),
                ),
            )
          : [];
      // An area over a picture has no words to find, by design (#118): its Citation is kept as
      // the picture's, and its image still goes with the Question.
      const picture = asked.picture;
      const noWords = picture !== undefined && asked.quote.trim() === "";
      const removed = now.checkReason === "document-removed";
      const area = parseLocation(asked.location)?.area;
      const place =
        now.location && area ? { ...now.location, area } : (now.location ?? asked.location);
      const quote: AskedQuote = {
        documentId: asked.documentId,
        documentName: name ?? asked.documentName,
        quote: noWords ? "" : now.quote,
        pageFrom: now.pageFrom,
        pageTo: now.pageTo,
        location: place,
        ...(asked.pick && { pick: asked.pick }),
        ...(asked.table && { table: asked.table }),
        ...(picture && { picture }),
        ...((picture !== undefined || asked.pick !== undefined) && {
          // The core words a figure's check itself: nothing the caller sends can make a picture "found".
          check: noWords ? (removed ? now.check : "cant-check") : now.check,
          checkReason: noWords ? (removed ? now.checkReason : "picture") : now.checkReason,
        }),
      };
      if (picture) pictured.push(quote);
      if (name === null || passages.length === 0) {
        if (!picture) leftOut.push(asked);
        continue;
      }
      const same = (each: Quoted) =>
        each.quote.documentId === quote.documentId &&
        each.quote.quote === quote.quote &&
        JSON.stringify(each.quote.location) === JSON.stringify(quote.location);
      if (!quoted.some(same)) quoted.push({ quote, passages });
    }
    return { quoted, pictured, leftOut };
  }

  /** The picks kept with the Question: the words that were found, and every figure, each once. */
  function storedQuotes({
    quoted,
    pictured,
  }: {
    quoted: readonly Quoted[];
    pictured: readonly AskedQuote[];
  }): AskedQuote[] {
    const all = [...quoted.map((each) => each.quote), ...pictured];
    const seen = new Set<string>();
    return all.filter((quote) => {
      const at = quoteKey(quote);
      if (seen.has(at)) return false;
      seen.add(at);
      return true;
    });
  }

  // Peeked, so Minds not open aren't loaded; and only so many, so a big Library doesn't slow a Question.
  const namedMinds = (
    mindId: string | null,
    conversationWall?: string | null,
  ): { name: string; fromAnswer: boolean }[] => {
    const wallId = conversationWall ?? options.wall.walledFolder(mindId);
    const names: { name: string; fromAnswer: boolean }[] = [];
    for (const mind of options.minds?.list() ?? []) {
      if (wallId ? mind.folderId !== wallId : options.wall.walledFolder(mind.id) !== null) continue;
      if (names.length >= LISTED_MINDS) break;
      if (names.some((each) => each.name === mind.name)) continue;
      names.push({ name: mind.name, fromAnswer: options.content.peek(mind.id, madeByAnswer) });
    }
    return names;
  };

  // One outside the Search scope can't be searched: naming it would point the model at nothing.
  const namesOnScreen = (onScreen: readonly string[], documentIds: readonly string[] | null) =>
    onScreen.flatMap((id) =>
      documentIds === null || documentIds.includes(id)
        ? options.documents.searchableNames([id], 1).names
        : [],
    );

  const filedIn = (scope: SearchScope | null, askedFrom: AskedFrom | null) =>
    filingFolder(
      scope,
      askedFrom && !askedFrom.deleted ? options.mindFolder(askedFrom.mindId) : null,
    );

  const someOfTheDocuments = (
    documentIds: string[] | null,
    mindId: string | null,
    focusOnly = false,
  ) => {
    if (documentIds === null) return null;
    const total = options.documents.searchableCount(
      options.unscopedDocuments?.(mindId, focusOnly) ?? null,
    );
    const documents = options.documents.searchableCount(documentIds);
    return documents > 0 && documents < total ? { documents, total } : null;
  };

  /**
   * The Documents of a Search scope as it is now, and whether it covers none to search. `focusOnly`:
   * `mindId` is the Note in focus of a Question in the assistant, not the Note it is written in.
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

  /**
   * What an Answer to `question` is written from: its context, and its Search
   * scope as it is now, resolved to the Documents it covers now. With no
   * scope it follows the one rule (#1942): the examples until the User has a
   * Document of their own, then theirs and the examples the Note cites (#3083);
   * an example's own Note searches every Document.
   */
  const askedWith = (context: QuestionContext, question: Y.XmlElement, mindId: string) => {
    const chosen = searchScopeOf(question.getAttributes());
    const { documentIds, emptyScope } = scopeNow(chosen, mindId);
    return { context, documentIds, emptyScope, scoped: hasSearchScope(chosen) };
  };

  async function ask(
    mindIdInput: unknown,
    questionIdInput: unknown,
    beforeWriting?: (mindId: string) => void,
  ): Promise<AskResult> {
    const mindId = options.requireMind(mindIdInput);
    const questionId = parseId(questionIdInput, "A Question id");

    const { picked, forcedSkill } = content.read(mindId, (blocks) => {
      const found = findBlock(blocks, QUESTION_BLOCK, questionId);
      if (!found) throw new NotFoundError({ key: "error.question.notInMind" });
      if (plainText(found.element).trim() === "") {
        throw new InvalidInputError({ key: "error.question.empty" });
      }
      return { picked: pickedModel(found.element), forcedSkill: forcedSkillOf(found.element) };
    });
    const ready = await readyModel(picked, forcedSkill);
    if ("asked" in ready) return ready;
    const { model } = ready;

    // From here on nothing awaits, so the Mind can't change underneath.
    const current = content.read(mindId, (blocks) => answerFor(blocks, questionId));
    const currentId = current && textAttribute(current, BLOCK_ID_ATTRIBUTE);
    if (currentId) active.get(currentId)?.finish({ status: "stopped" });
    // Over the User's edits it comes as changes that wait: none is saved until they are accepted.
    if (!(current && isEdited(current))) beforeWriting?.(mindId);

    /** What the Answer is written from: its Question context and Search scope, as they are now. */
    type Asked = {
      context: QuestionContext;
      contextReasons: ThirdPartyReason[];
      documentIds: string[] | null;
      emptyScope: boolean;
    };
    const ids = contextCitationsFor(mindId);
    const written = content.edit(
      mindId,
      (blocks): { answerId: string; edited: boolean } & Asked => {
        const question = findBlock(blocks, QUESTION_BLOCK, questionId);
        if (!question) throw new NotFoundError({ key: "error.question.notInMind" });
        const { context, origins } = questionContextOf(
          blocks,
          question.index,
          QUESTION_CONTEXT_TOKEN_BUDGET,
          options.documents.names(),
          ids,
          missingNumberWords(options.interfaceLanguage()),
        );
        const asked = {
          ...askedWith(context, question.element, mindId),
          contextReasons: origins.map((source) => ({ via: "context" as const, source })),
        };
        const attributes: Partial<AnswerAttributes> = {
          questionId,
          providerId: model.providerId,
          modelId: model.modelId,
          status: "streaming",
          errorKind: null,
          errorMessage: null,
          errorResetsAt: null,
          errorSignInRoute: null,
          generatedHash: null,
          generatedMarks: true,
          citationSupport: null,
          toolCalls: null,
        };

        const answer = answerFor(blocks, questionId);
        const answerId = answer && textAttribute(answer, BLOCK_ID_ATTRIBUTE);
        if (answer && answerId) {
          // The User's edits stay: the new Answer comes, once written, as changes over them.
          if (isEdited(answer)) return { answerId, edited: true, ...asked };
          // Regenerating: the same Block, where it is, with new content.
          setAttributes(answer, attributes);
          syncContent(answer, [{ type: "paragraph" }]);
          return { answerId, edited: false, ...asked };
        }

        const id = randomUUID();
        const element = createElement({
          type: ANSWER_BLOCK,
          attrs: { [BLOCK_ID_ATTRIBUTE]: id, ...attributes },
          content: [{ type: "paragraph" }],
        });
        const at = question.index + 1;
        blocks.insert(at, [element]);
        // Somewhere to go on writing, or to ask the next Question.
        if (at + 1 === blocks.length) blocks.insert(at + 1, [createElement({ type: "paragraph" })]);
        return { answerId: id, edited: false, ...asked };
      },
    );

    const { consentNeeded } = ready;
    start({
      home: written.edited
        ? changesHome(mindId, written.answerId, model)
        : mindHome(mindId, written.answerId),
      questionId,
      model,
      ...written,
      ids,
      forcedSkill,
      consentNeeded,
    });
    return { asked: true, answerId: written.answerId };
  }

  return {
    ask(input: unknown): Promise<AskResult> {
      if (!isRecord(input)) throw new InvalidInputError("askQuestion expects an object.");
      return ask(input.mindId, input.questionId);
    },

    /** `beforeWriting` runs once the Answer can be written again, just before it is. */
    regenerate(input: unknown, beforeWriting?: (mindId: string) => void): Promise<AskResult> {
      if (!isRecord(input)) throw new InvalidInputError("regenerateAnswer expects an object.");
      const mindId = options.requireMind(input.mindId);
      const answerId = parseId(input.answerId, "An Answer id");
      const questionId = content.read(mindId, (blocks) => {
        const found = findBlock(blocks, ANSWER_BLOCK, answerId);
        if (!found) throw new NotFoundError("That Answer isn't in this Note.");
        const id = textAttribute(found.element, "questionId");
        if (!id || !findBlock(blocks, QUESTION_BLOCK, id)) {
          throw new NotFoundError({ key: "error.answer.questionGone" });
        }
        return id;
      });
      return ask(mindId, questionId, beforeWriting);
    },

    stop(input: unknown): void {
      if (!isRecord(input)) throw new InvalidInputError("stopAnswer expects an object.");
      const mindId = options.requireMind(input.mindId);
      const answerId = parseId(input.answerId, "An Answer id");
      const generation = active.get(answerId);
      if (generation?.home.place.mindId === mindId) generation.finish({ status: "stopped" });
      else settleOrphans(mindId);
    },

    /**
     * Asks a Question in a conversation (see `CoreApi.askInConversation`). Its turn is
     * committed before model readiness is awaited, so a quit can't lose it. A turn whose
     * model or Skill can't be asked is discarded without being published.
     */
    async askInConversation(question: QuestionInput): Promise<ConversationAskResult> {
      // A walled Folder the Library is open on, with no Note, is that Folder alone: the scope
      // the chip shows, read inside its wall (#2529).
      const frontWall =
        question.mind === null && question.folderInFront !== null
          ? options.wall.walledFolderId(question.folderInFront)
          : null;
      const scope =
        frontWall !== null && question.folderInFront !== null
          ? folderScope(question.folderInFront)
          : options.wall.searchedScope(question.scope, question.mind?.id ?? null);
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
      const quotes = checkQuotes(question.quotes, question.mind?.id ?? null);
      // A question typed in the call's panel is no press, whatever its words (#2925).
      const pressed =
        mind && !question.kept
          ? pressOf(options.meetingHelp?.(mind.mindId, { text: question.text }) ?? null)
          : null;
      const added = options.conversations.add(
        { ...question, scope, quotes: storedQuotes(quotes) },
        answerModel,
        readOf(mind),
        false,
        (folderId) => {
          if (mind) return options.mindFolder(mind.mindId) ?? "";
          if (frontWall !== null) return question.folderInFront ?? "";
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
        const ready = await readyModel(question.model, question.forcedSkill);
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
        // The Documents can change while readiness waits: search and quote them as they are now.
        const { documentIds, emptyScope } = scopeNow(
          scope,
          question.mind?.id ?? null,
          readyMind ? null : wallOfTurn(added.turn.question),
          true,
        );
        const checked = checkQuotes(
          question.quotes,
          question.mind?.id ?? null,
          readyMind ? null : wallOfTurn(added.turn.question),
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
        return startInConversation(
          readyTurn,
          ready,
          documentIds,
          emptyScope,
          readyMind,
          help,
          question.onScreen,
          checked,
          question.commands,
          question.folderInFront,
          undefined,
          scope,
        );
      } catch (error) {
        if (!published) options.conversations.discard(added);
        throw error;
      }
    },

    /** Writes an Answer of a conversation again, in place (see `CoreApi.regenerateConversationAnswer`). */
    async regenerateInConversation(input: unknown): Promise<ConversationAskResult> {
      const folderInFrontId = isRecord(input) ? input.folderInFrontId : undefined;
      if (
        folderInFrontId !== undefined &&
        folderInFrontId !== null &&
        (typeof folderInFrontId !== "string" || folderInFrontId === "")
      ) {
        throw new InvalidInputError({ key: "error.question.folderInFront" });
      }
      const asked = options.conversations.questionOf(input);
      const everyDocument = isRecord(input) && input.clearScope === true;
      if (everyDocument) options.conversations.clearScope(asked.question.id);
      const { answerId, question, toolCalls, onScreen, commands, model } =
        options.conversations.questionOf(input);
      const ready = await readyModel(model ?? question.model, question.forcedSkill);
      if ("asked" in ready) return ready;
      if (model) options.conversations.setQuestionModel(question.id, model);
      active.get(answerId)?.finish({ status: "stopped" });
      endJudgement(answerId, true);
      const changes = toolCalls.flatMap((call) => call.mindChange ?? []);
      // Written again, it proposes its changes again: those still waiting from before go.
      options.withdrawChanges?.(changes);
      // From every Document, the Mind it wrote keeps that text's place and takes the new text (#1149).
      const made = everyDocument
        ? (changes.find((change) => change.created) ?? changes[0])
        : undefined;
      const remake = made && options.readableMindName(made.mindId) !== null ? made.mindId : null;
      const from = question.askedFrom;
      const mind =
        !from || from.deleted
          ? null
          : mindToRead(from.mindId, question.focus, question.text, ready.model);
      // The retry's origin: the Note it still reads, with that Note's Folder and wall, else the
      // Folder in front. One decision drives the search, the context, the Tools and what is kept.
      const mindId = mind?.mindId ?? null;
      const front = mindId === null && typeof folderInFrontId === "string" ? folderInFrontId : null;
      // The retry's origin is what it actually reads: a Note at the Folder it is in now, else the
      // Folder in front. It is written with the Answer's reset, so a crash keeps the old origin
      // with the Answer that held its text, never one without the other.
      let origin: RetryOrigin | undefined;
      if (mindId !== null) {
        const own = options.mindFolder(mindId) ?? "";
        if ((question.folderAskedIn ?? "") !== own) origin = { folderId: own };
      } else if (front !== null) {
        origin = { folderId: front, scope: folderScope(front) };
      }
      const help = mind ? (options.meetingHelp?.(mind.mindId, question) ?? null) : null;
      const turn = options.conversations.restartAnswer(
        answerId,
        ready.model,
        readOf(mind),
        true,
        origin,
        pressOf(help),
      );
      const wall =
        mindId !== null
          ? null
          : front !== null
            ? options.wall.walledFolderId(front)
            : wallOfTurn(question);
      const scoped = front !== null ? folderScope(front) : question.scope;
      const { documentIds, emptyScope } = scopeNow(scoped, mindId, wall, true);
      return startInConversation(
        turn,
        ready,
        documentIds,
        emptyScope,
        mind,
        help,
        onScreen,
        checkQuotes(question.quotes, mindId, wall),
        commands,
        front,
        remake,
        scoped,
        everyDocument,
      );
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
     * Answers a Question for an outside agent (#351) from these Documents, on
     * the default chat model, as the assistant would but kept nowhere: the
     * Answer comes back once written, its Citations checked. Asks nothing of
     * the User: if the chat model isn't ready, or its data flow not allowed
     * yet, it says so instead. `signal` stops it, keeping what was written.
     */
    async answerOutside(
      question: string,
      documentIds: string[],
      signal: AbortSignal,
    ): Promise<OutsideAnswer> {
      const readiness = await options.readiness(undefined);
      if (!readiness.ready) {
        return {
          asked: false,
          reason: readiness.reason === "local-mode" ? "local-mode" : "not-ready",
        };
      }
      if (readiness.consent === "needed") return { asked: false, reason: "consent-needed" };
      const model = { providerId: readiness.provider.id, modelId: readiness.modelId };
      const { service } = readiness.provider;
      const answerId = randomUUID();
      return new Promise<OutsideAnswer>((resolve) => {
        start({
          home: {
            place: { mindId: null },
            write(answer, outcome) {
              if (outcome) {
                const shown = new Map(answer.figures().map((figure) => [figure.marker, figure]));
                resolve({
                  asked: true,
                  status: outcome.status,
                  markdown: withFigureText(answer.markdown, (marker) => shown.get(marker) ?? null),
                  citations: answer.citations(),
                  read: answer.documentsRead(),
                  error: outcome.status === "failed" ? outcome.error : null,
                  service,
                });
              }
              return true;
            },
          },
          answerId,
          questionId: answerId,
          model,
          context: conversationContext([], question),
          // The agent's Question is untrusted too, but nothing here can write or send (ADR-0013).
          contextReasons: [],
          documentIds,
          emptyScope: options.documents.searchableCount(documentIds) === 0,
          forcedSkill: null,
          consentNeeded: false,
          outside: true,
        });
        const stop = () => active.get(answerId)?.finish({ status: "stopped" });
        if (signal.aborted) stop();
        else signal.addEventListener("abort", stop, { once: true });
      });
    },

    /**
     * Writes one cell of a comparison table (#98) from `documentIds` alone
     * (its row's Document: a one-Document Search scope), as a check Run,
     * offered the Documents' search and `cite` only, and kept nowhere: it
     * comes back once written, its Citations checked, as the Blocks a Mind
     * holds. The model is ready and allowed already. `signal` stops it.
     * `onText` hears the words as they stream, before the Citations are checked.
     */
    answerCell(input: {
      context: QuestionContext;
      documentIds: string[];
      model: ChatModelChoice;
      signal: AbortSignal;
      onText?(streamed: Pick<CellAnswer, "markdown" | "blocks">): void;
      /** How much it thinks first, when not as a comparison cell does. */
      thinking?: "summary";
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
                  changedScale: outcome.status === "done" ? answer.changedScale() : null,
                  error: outcome.status === "failed" ? outcome.error : null,
                });
              } else if (answer.markdown !== "") {
                input.onText?.({ markdown: answer.markdown, blocks: answer.blocks() });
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
          emptyScope: options.documents.searchableCount(input.documentIds) === 0,
          forcedSkill: null,
          consentNeeded: false,
          outside: true,
          toolSet: "check",
          checkScales: true,
          task: true,
          ...(input.thinking && { thinking: input.thinking }),
        });
        const stop = () => active.get(answerId)?.finish({ status: "stopped" });
        if (input.signal.aborted) stop();
        else input.signal.addEventListener("abort", stop, { once: true });
      });
    },

    /**
     * Fills a Meeting's notes in (#142) as a check Run kept nowhere, as a cell is: from the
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
          forcedSkill: null,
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

    /**
     * Does one step of a Research Task (#130) as an Answer kept nowhere, as a
     * cell is: from the Documents of `documentIds` (null: every Document)
     * and, with `web`, the web, whatever the step's words; a page it reads is
     * saved into the Folder of `mindId`. It uses no Connector and no Skill
     * script, so nothing it does waits for the User. The model is ready and
     * allowed already. `onCall` hears each Tool call as it starts and as it ends.
     */
    answerResearch(input: {
      mindId: string;
      context: QuestionContext;
      documentIds: string[] | null;
      web: boolean;
      model: ChatModelChoice;
      signal: AbortSignal;
      onCall(call: AnswerToolCall): void;
    }): Promise<CellAnswer> {
      const answerId = randomUUID();
      return new Promise<CellAnswer>((resolve) => {
        start({
          home: {
            place: { mindId: input.mindId },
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
          emptyScope:
            !input.web &&
            input.documentIds !== null &&
            options.documents.searchableCount(input.documentIds) === 0,
          forcedSkill: null,
          consentNeeded: false,
          outside: true,
          task: true,
          // A Research step keeps its provider's default effort: no quality set measures it yet (#1631).
          thinking: "summary",
          web: input.web,
          onCall: input.onCall,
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
