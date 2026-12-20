import type { OfferedCommand } from "../../shared/commands";
import type { ChatModelChoice, ChatReadiness, SignInRouteProblem } from "./accounts";
import type { AnswerSteps } from "./answerEvents";
import type { AskedQuote } from "./citations";
import type { FigureFinding } from "./claimChecks";
import type { AnswerStatus, CitationSupport, SearchScope, ThirdPartySource } from "./comparison";
import type { AnswerAnalysis, Citation, MarkedFigure } from "./figures";
import type { JudgedWith } from "./mindChecks";
import type { BlockOrigin } from "./minds";
import type { AnswerToolCall, RetainedFigureAnalysis } from "./mindToolCalls";
import type { ProviderErrorKind, TooLongPart } from "./providers";
import type { SkillAvailability } from "./skills";

/** The Mind a Question was asked from, by its name now; `deleted` once it is deleted. */
export interface AskedFrom {
  mindId: string;
  /** Its title, else its first line; "" when it has neither (the UI says "Untitled"). */
  name: string;
  /** Deleted (in Recently deleted, or for good), or not on this computer. */
  deleted: boolean;
}

/**
 * Where the User was in the Mind in focus when they asked (#544): the text
 * they selected, and the Mind's top-level Blocks it is in, by Block id, in
 * order; with nothing selected, the Block the cursor is in.
 */
export interface MindFocus {
  /** The selected text as the editor reads it; "" with nothing selected. */
  selection: string;
  blockIds: string[];
  /**
   * The pictures the User selected in the Note to ask about (#1937), by Block
   * id: only these go to the model, and only with this Question.
   */
  pictures?: string[];
}

/** The Mind an Answer in a conversation read (#544), as it was then: what the Answer is based on. */
export interface MindRead extends AskedFrom {
  /** Its version as read: a fingerprint of its text, as the model read it before any cut. */
  version: string;
  /** It was too long for the model's window, so only part of it was read. */
  partial: boolean;
}

/** A conversation, as History lists it. It exists once it has a Question; it is never a Mind. */
export interface Conversation {
  /** A random UUID generated on this device. */
  id: string;
  /** The title the User typed; "" when they haven't. A name it gives itself never replaces it. */
  title: string;
  /** Its name from what was asked: the first Question, cut (`cutTitle`). */
  autoTitle: string;
  /**
   * The Folder (an in-app one, a `LibraryGroup`) it belongs to, or null: Not in
   * a Folder. It is the Folder of the Mind its first Question was asked from.
   */
  folderId: string | null;
  /** The Minds its Questions were asked from, each once, in the order first asked from. */
  askedFrom: AskedFrom[];
  /** ISO 8601, UTC. */
  createdAt: string;
  /** ISO 8601, UTC: moves when a Question is asked, and when it is renamed, moved or restored. */
  updatedAt: string;
}

/** A Question in a conversation. */
export interface ConversationQuestion {
  kind: "question";
  id: string;
  conversationId: string;
  /** What the User asked. */
  text: string;
  /** The Mind in focus when it was asked; null: none (Home, or no Mind in focus). */
  askedFrom: AskedFrom | null;
  /** Where the User was in that Mind, which its Answer reads first; null: nowhere known. */
  focus: MindFocus | null;
  /** Its Search scope; null: none, every Document. */
  scope: SearchScope | null;
  /**
   * The Folder it was asked in, which its Folder wall is judged by now (#1934): its Note's, else
   * its Search scope's one Folder, else its conversation's; "" for none. Left out: not recorded.
   */
  folderAskedIn?: string;
  /** The model picked for it; null: the default. */
  model: ChatModelChoice | null;
  /** The Skill forced on it, by name; null: none. */
  forcedSkill: string | null;
  /** Asked with "Analyse data…" (#447): its Answer may run an Analysis whatever its Search scope holds. */
  analyse: boolean;
  /** The words the User selected in Documents to ask about, in order; empty: none. */
  quotes: AskedQuote[];
  /** ISO 8601, UTC. */
  createdAt: string;
}

/** A Citation of an Answer in a conversation: where it goes is its marker ("[^2]") in the text. */
export interface MarkedCitation extends Citation {
  marker: number;
  /**
   * When the sentence judgement settled this Citation, a supported one included (ISO 8601):
   * absent when only its quote was checked, so a Note made from the Answer carries the judgement
   * and not the quote check alone (#2313).
   */
  judgedAt?: string;
  /**
   * Where in the text its marker sits in a sentence the judgement passed: its place among the
   * Answer's Citation markers, from 0. Call help draws its ✓ by sentence from these (#2847), so a
   * marker that another sentence reuses keeps the mark where its own sentence passed. Kept with an
   * Answer's Citations, not in a Note.
   */
  passedAt?: number[];
}

/**
 * An Answer in a conversation: the Markdown the model wrote, with a Citation
 * marker ("[^2]") where each Citation goes and a figure marker ("[=1]") where
 * each calculated figure goes, and the Citations and figures by marker
 * (ADR-0017, ADR-0021). A marker with neither is left out when it is shown.
 * It is written as it streams.
 */
export interface ConversationAnswer {
  kind: "answer";
  id: string;
  conversationId: string;
  questionId: string;
  text: string;
  /** In the order of their markers in the text, each once. */
  citations: MarkedCitation[];
  /** Its calculated figures (ADR-0021), in the order of their markers ("[=1]") in the text, each once. */
  figures: MarkedFigure[];
  /** The Analyses it ran (#447), in order: a figure "From Analysis 2" names one by its number. */
  analyses: AnswerAnalysis[];
  /** The model that wrote it; null for one that says its Search scope has no Documents. */
  model: ChatModelChoice | null;
  status: AnswerStatus;
  /** Why it failed, when `status` is "failed". */
  errorKind: ProviderErrorKind | null;
  errorMessage: string | null;
  errorSignInRoute: SignInRouteProblem | null;
  /** A "too-long" failure's part, when it wasn't the Question (`ProviderError.tooLong`). */
  errorTooLong: TooLongPart | null;
  citationSupport: CitationSupport | null;
  /** The Tools it called, in order: its searches, Skills and Connectors' Tools. */
  toolCalls: AnswerToolCall[];
  /**
   * Written in a Run that had read third-party text (#78): where that text
   * came from, so a later Question in the conversation counts as having read
   * it too, and so does a Mind it is added to. Null: none.
   */
  textOrigin: ThirdPartySource | null;
  /**
   * The Mind its Question was asked from, which it read (#544); null when it
   * read none: none was in focus, it had been deleted, nothing of it fitted the
   * model's window, or the Answer was written before.
   */
  read: MindRead | null;
  /** How it was reached; null for an Answer written before #391. */
  steps: AnswerSteps | null;
  /** ISO 8601, UTC. */
  createdAt: string;
  /** ISO 8601, UTC. */
  updatedAt: string;
}

/** A message of a conversation: a Question or an Answer. */
export type ConversationMessage = ConversationQuestion | ConversationAnswer;

/** A conversation and its messages, in order. */
export interface ConversationContent {
  conversation: Conversation;
  messages: ConversationMessage[];
}

/** Which conversations to list: those of one Folder (null: Not in a Folder), or all of them. */
export interface ListConversationsOptions {
  folderId?: string | null;
}

/** Asking a Question in the assistant. */
export interface AskInConversationInput {
  /** The conversation to ask in; none or null starts one, which exists once it has this Question. */
  conversationId?: string | null;
  /** What the User asked. */
  text: string;
  /**
   * The Mind in focus, which the Question records and its Answer reads; none
   * or null: none (Home). A new conversation belongs to its Folder.
   */
  mindId?: string | null;
  /** Where the User is in that Mind; ignored with no Mind. */
  focus?: MindFocus | null;
  /**
   * The Documents open on screen, by id, the focused group's first: what "this document"
   * means (#1334). Read for this Answer only, never kept with the Question; those outside
   * its Search scope are left out.
   */
  onScreen?: string[] | null;
  /**
   * Words the User selected in Documents to ask about, which the Answer cites. Each is
   * checked again where it was selected first: one not found there is neither kept nor
   * sent (`leftOut`).
   */
  quotes?: AskedQuote[] | null;
  /** Its Search scope; none or null: every Document. */
  scope?: SearchScope | null;
  /**
   * The Folder the Library is open on, when the Question comes from the Library with no Note:
   * what "this folder" means there (#2529). Checked against the walls as a Note's Folder is,
   * and not kept with the Question.
   */
  folderInFrontId?: string | null;
  /** The model to answer with; none or null: the default. */
  model?: ChatModelChoice | null;
  /** A Skill to load up front, by name. */
  forcedSkill?: string | null;
  /** "Analyse data…" was chosen (#447): its Answer may run an Analysis whatever its Search scope holds. */
  analyse?: boolean;
  /**
   * The commands of the asking window's list the assistant may run there, as ⌘K offers them now
   * (#1421). None or null, or no `clientId`: only the core's own.
   */
  commands?: OfferedCommand[] | null;
  /** The asking window, which runs those commands: its id for as long as it is open. */
  clientId?: string | null;
}

/** An Answer in a conversation, for regenerating or stopping it. */
export interface ConversationAnswerInput {
  conversationId: string;
  answerId: string;
  /**
   * Regenerating: first clears the Question's Search scope, so the Answer
   * is written from every Document ("Search all Documents", #748).
   */
  clearScope?: boolean;
  /** Regenerating: the Documents open on screen now, as `AskInConversationInput.onScreen`. */
  onScreen?: string[] | null;
  /**
   * Regenerating: the Folder the Library is open on, as `AskInConversationInput.folderInFrontId`,
   * so Try again means the same Folder as the first Answer did (#2529).
   */
  folderInFrontId?: string | null;
  /**
   * Regenerating: write it with this model, and keep the Question on it, as when the model it was
   * asked with failed and the User chose another (#1848). Absent: the Question's own.
   */
  model?: ChatModelChoice;
  /** Regenerating: the window's commands, as `AskInConversationInput.commands`. */
  commands?: OfferedCommand[] | null;
  /** Regenerating: the asking window, as `AskInConversationInput.clientId`. */
  clientId?: string | null;
}

/** What asking in a conversation (or regenerating an Answer there) did. */
export type ConversationAskResult =
  /**
   * The Answer is being written into the conversation, right after its Question.
   * `leftOut`: the Question's quotes not sent, as their Document no longer has them where
   * they were selected, or was deleted; absent: none.
   */
  | {
      asked: true;
      conversation: Conversation;
      questionId: string;
      answerId: string;
      leftOut?: AskedQuote[];
    }
  /** Nothing was kept or sent: Questions can't be asked yet, and `readiness` says why. */
  | { asked: false; reason: "not-ready"; readiness: Extract<ChatReadiness, { ready: false }> }
  /** Nothing was kept or sent: the Question forces a Skill (`skill`) that is off or gone. */
  | { asked: false; reason: "skill-unavailable"; skill: string; state: SkillAvailability };

/** Blocks from an Answer to put into a Mind's note ("Add to note", #201). */
export interface AddToNoteInput {
  mindId: string;
  /**
   * The Blocks, as the editor writes them in JSON: Notes only (`NOTE_BLOCK_TYPES`)
   * at the top level, with whatever they hold, Citations included. Their ids are
   * given anew.
   */
  blocks: unknown[];
  figureRuns?: RetainedFigureAnalysis[];
  /** Their link back to the Answer they came from; null for none. */
  origin: BlockOrigin | null;
  /** The model that wrote the Answer, for the record of AI use; null when unknown. */
  model: ChatModelChoice | null;
  /** They wait as changes to accept or reject, each Block one (a new Mind made from an Answer). */
  proposed?: boolean;
  /**
   * Whether their words are AI's, kept under `GENERATED_MARK`: true unless the caller says
   * these are the User's own Blocks, as Collect's annotations are.
   */
  generated?: boolean;
  /** Whether they are recorded as AI use: true unless these are the User's own Blocks. */
  recordUse?: boolean;
}

/** What "Add to note" put into a Mind: the ids of its new top-level Blocks, in order. */
export interface AddedToNote {
  mindId: string;
  blockIds: string[];
}

/** Takes an "Add to note" back: its Blocks leave the Mind, with their links back. */
export interface UndoAddToNoteInput {
  mindId: string;
  blockIds: string[];
}

/**
 * What taking an "Add to note" back kept: the Blocks whose words the User changed
 * since they went in, which Undo leaves rather than take away their edit (#1962).
 */
export interface UndoAddToNoteResult {
  kept: number;
}

/**
 * A Conversation a note's Blocks came from (#1940), kept while the note is closed: the note it
 * made, and the Conversation, whose own name is its first Question (#2310).
 */
export interface NoteConversation {
  mindId: string;
  conversationId: string;
}

/** Where words of a search are in a piece of text: `start` to `end`, in UTF-16 code units. */
export interface TextRange {
  start: number;
  end: number;
}

/** A message that matches a search: a short excerpt of it as plain text, with the words found. */
export interface MessageMatch {
  messageId: string;
  kind: ConversationMessage["kind"];
  excerpt: string;
  highlights: TextRange[];
}

/**
 * A conversation that matches a search: every word searched for is in its name
 * or its messages. `titleHighlights` marks the words in its name (its title,
 * else its `autoTitle`), and `messages` the messages that match, in order.
 */
export interface ConversationMatch {
  conversation: Conversation;
  titleHighlights: TextRange[];
  messages: MessageMatch[];
}

/** A Mind's first line of text that isn't its name (`CoreApi.listMindSnippets`). */
export interface MindSnippet {
  mindId: string;
  text: string;
}

/** A total's footing as the Note's marks and numbers are now; `waiting` while a cell it counts is still being checked. */
export interface FigureFootingNow {
  id: string;
  footing: FigureFinding["footing"];
  waiting: boolean;
}

/** A figure's place in a table's cell: its paragraph's Block, and where it starts and ends there. */
export interface CellFigurePlace {
  blockId: string;
  from: number;
  to: number;
}

/** A Mind's whole Yjs document, as stored (`CoreApi.readMindContents`), for Home's state line (D266). */
export interface MindContentSnapshot {
  mindId: string;
  state: Uint8Array;
  /** Where its table cells hold figures the one Check reads, so a reader judges them as the editor does (#1459). */
  cellFigures: CellFigurePlace[];
  /** Each total's footing against its table as the Note is now, which its verdict reads (#2998). */
  footing: FigureFootingNow[];
  /**
   * Its results that read otherwise now than what they were judged with, with what each would be
   * judged with now, by id, as `judgedWithNow` gives them (#3986): a result left out reads as
   * stored. Null while it is worked out, which `"mind.reframed"` tells of.
   */
  judged?: Readonly<Record<string, JudgedWith>> | null;
}

/**
 * A Mind whose Blocks hold every word searched for (`CoreApi.searchMinds`): its best Block, one
 * that holds them all if there is one, as a short excerpt with the words found, and the heading
 * it sits under.
 */
export interface MindTextMatch {
  mindId: string;
  blockId: string;
  /** The text of the nearest heading above the Block, "" when there is none. */
  heading: string;
  excerpt: string;
  highlights: TextRange[];
}

/**
 * A Document whose Passages hold every word searched for (`CoreApi.searchDocumentText`), at
 * least one of them in the Passage's text rather than only in the Document's name: its best
 * Passage, as a short excerpt with the words found.
 */
export interface DocumentTextMatch {
  documentId: string;
  passageId: string;
  /** The first Unit the Passage covers, from 1, as in `PassageSearchResult`; null: none. */
  pageFrom: number | null;
  pageTo: number | null;
  excerpt: string;
  highlights: TextRange[];
  /**
   * In a Transcript, when the words found were said: the start of the line they are in, in ms
   * from its start (#2528). Null for every other Document, and where the line isn't found.
   */
  atMs: number | null;
}
