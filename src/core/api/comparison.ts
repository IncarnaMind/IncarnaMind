import type { CommandId, CommandTarget, Yours } from "../../shared/commands";
import type { ErrorWording } from "../errors";
import type { SignInRouteProblem } from "./accounts";
import type { MarkAiTextChoice, SavedFile } from "./exports";
import type { LinkedFolder } from "./linkedFolders";
import type {
  BoundFolderChange,
  Checkpoint,
  ComparedChange,
  MergedFolder,
  Mind,
  MindAccess,
} from "./minds";
import type { ProviderErrorKind } from "./providers";
import type { CitedWork } from "./references";
import type { WordRefusalReason } from "./wordImport";

/**
 * How an import went: the new Mind, which goes on filling in with the
 * file's content (`WordImportProgress`), or why the file was refused, with
 * no Mind made.
 */
export type ImportWordFileResult =
  | {
      ok: true;
      mind: Mind;
      /**
       * With `addOriginal`: whether the original became a Document. False when the Library
       * couldn't take it, which the User is told, with a way to try again (`addWordOriginal`).
       */
      originalAdded?: boolean;
    }
  | { ok: false; refusal: WordRefusalReason };

/** What `compareWordVersions` opened (#1259): the redline Note and whether an existing one was reopened. */
export interface CompareWordVersionsResult {
  mind: Mind;
  reused: boolean;
}

/** A Linked folder just linked, with the batch of the Documents its first scan adds. */
export interface AddedLinkedFolder extends LinkedFolder {
  batchId: string;
  /** The Folder linking made, bound to it, and what it filed then; null for a folder linked already. */
  bound: BoundFolderChange | null;
  /** The Folders of the Linked folders it merged, bound inside it now. */
  merged: MergedFolder[];
}

/** A Mind opened for editing. */
export interface OpenedMind {
  mind: Mind;
  /** How to show it. Anything but "edit" must not be written to; the core refuses. */
  access: MindAccess;
  /**
   * The Mind's whole Yjs document, encoded as one update: apply it to an empty
   * `Y.Doc`. Empty when `access` is "update-required".
   */
  state: Uint8Array;
}

/**
 * A part of a Block as History compares it: words, a Citation (named by its
 * Document and Location), or a footnote the User wrote (its text). Marks such
 * as bold aren't compared.
 */
export type ComparedPart =
  | { kind: "text"; text: string; change: ComparedChange }
  | { kind: "citation"; work: CitedWork; change: ComparedChange }
  | { kind: "footnote"; text: string; change: ComparedChange };

/**
 * A Block of one version, as History shows it. An Answer is its Blocks; a list
 * is its items; a table or a chart is its text, row by row (a line each, its
 * cells split by " · "). Empty paragraphs aren't compared.
 */
export interface ComparedBlock {
  kind:
    | "paragraph"
    | "heading"
    | "question"
    | "item"
    | "quote"
    | "code"
    | "math"
    | "rule"
    | "table"
    | "chart"
    | "image";
  /** A heading's level, from 1; a list item's depth, from 1; else 0. */
  level: number;
  /** A list item's bullet ("•") or number ("3."); "" for anything else, a later paragraph of an item too. */
  marker: string;
  parts: ComparedPart[];
}

/**
 * One row of a comparison: a Block of the earlier version beside its
 * counterpart in the later one. A Block only one version has leaves the other
 * side null. `changed` rows are those whose sides differ.
 */
export interface ComparisonRow {
  left: ComparedBlock | null;
  right: ComparedBlock | null;
  changed: boolean;
}

/** Two versions of a Mind side by side, in the order of their Blocks. */
export interface MindComparison {
  rows: ComparisonRow[];
  /** How many rows changed: none when the two versions read the same. */
  changes: number;
}

/** What restoring a Checkpoint did: it saved the Mind as it was, which restoring takes the restore back. */
export interface RestoredCheckpoint {
  before: Checkpoint;
  /** How many Citations the User checked the restored text doesn't hold (#1933). */
  checkedLeftOut: number;
}

/**
 * The node types of a Note: any top-level Block that isn't a Question or an
 * Answer. Answers hold the same types, nested.
 */
export const NOTE_BLOCK_TYPES = [
  "paragraph",
  "heading",
  "codeBlock",
  "blockMath",
  "bulletList",
  "orderedList",
  "blockquote",
  "taskList",
  "horizontalRule",
  "table",
  "chart",
  "tableOfContents",
  "picture",
  "wordBlock",
] as const;

/** A table of contents (#1935): a Block drawn from the Note's headings, and Word's own in a .docx. */
export const TABLE_OF_CONTENTS_NODE = "tableOfContents";

/**
 * Where a tab of a Note starts (#3414): a top-level Block holding the tab's title
 * (`NOTE_TAB_TITLE_ATTRIBUTE`), never its text. The Blocks after it, up to the next, are the tab;
 * those before the first are a tab with no title of its own. A Note without one is one tab.
 */
export const NOTE_TAB_NODE = "noteTab";

export const NOTE_TAB_TITLE_ATTRIBUTE = "title";

/** The node type of a Question Block. Its content is the User's text (inline). */
export const QUESTION_BLOCK = "question";

/** The node type of an Answer Block. Its content is rich text (Note node types), which the User can edit. */
export const ANSWER_BLOCK = "answer";

/**
 * A comparison table (CONTEXT.md, #98): a top-level Block holding one row per
 * Document and, in each row, one cell per Question (`ComparisonTableAttributes`).
 */
export const COMPARISON_TABLE_NODE = "comparisonTable";

/** A comparison table's row: one Document (`ComparisonRowAttributes`), its cells in the columns' order. */
export const COMPARISON_ROW_NODE = "comparisonRow";

/**
 * A comparison table's cell: the Answer to its column's Question from its
 * row's Document alone, Citations and all (Note node types), or why there is
 * none (`ComparisonCellAttributes`).
 */
export const COMPARISON_CELL_NODE = "comparisonCell";

/** A comparison table's column: its Question, and its own heading when it has one. */
export interface ComparisonQuestion {
  /** A random UUID: what each row's cell for this column names. */
  id: string;
  text: string;
  /** Its heading, which starts as its Question shortened; absent: the Question shortened. */
  label?: string;
  /** Its width in the table, in pixels; absent: the table's own. */
  width?: number;
  /** Whether the table draws it; absent: it does. */
  hidden?: boolean;
}

/** Attributes of a comparison table's Block, as stored in the Mind's Yjs document. */
export interface ComparisonTableAttributes {
  id: string | null;
  /** Its own name, kept with the Mind and naming the Excel file and sheet; absent: "Comparison table". */
  title?: string | null;
  /** Its columns, in order. */
  questions: ComparisonQuestion[];
  /** The model its cells are written with; both null: the default model. */
  providerId: string | null;
  modelId: string | null;
  /** What else the User asked the table to show, for every cell; null for nothing. */
  instruction: string | null;
}

/**
 * Where a cell is: waiting for its turn, being written, written (its content
 * is its Answer), or without an Answer (`problem` says why). A cell left
 * "waiting" or "writing" by a fill that ended (a quit, or the table rejected
 * and brought back) is stopped: filling the table again writes it.
 */
export type ComparisonCellStatus = "waiting" | "writing" | "done" | "failed";

/**
 * Why a cell has no Answer: its Document doesn't answer the Question
 * ("not-found"), has no text to search, was deleted, is a file
 * IncarnaMind wrote, which checks leave out (#80), or is one the User keeps as
 * their own workings, which Answers never cite; its Answer gave an amount at
 * another scale than its Citation's Document ("scale-changed", #1798; `message`
 * is the amount as the Document gives it); or why its model didn't write one
 * (a `ProviderErrorKind`). "cost-cap" and "plan-limit" stopped the fill
 * (`RunStop`): the cell wasn't checked.
 */
export type ComparisonProblem =
  | "not-found"
  | "scale-changed"
  | "nothing-to-search"
  | "source-removed"
  | "left-out"
  | "not-cited"
  | ProviderErrorKind;

/** Attributes of a comparison table's cell. */
export interface ComparisonCellAttributes {
  questionId: string;
  status: ComparisonCellStatus;
  /** The User changed this Answer by hand; absent: written by the model. */
  edited?: boolean | null;
  /** Derived from the Note's cell sign-off records; never stored on the cell. */
  reviewed?: boolean | null;
  /** The refill pass allowed to write this cell; absent: the ordinary initial fill. */
  fillId?: string;
  problem: ComparisonProblem | null;
  /** The provider's own message for a failure, or what the model said when the Document doesn't answer. */
  message: string | null;
  /** "plan-limit": when the plan's limit resets (ISO 8601), when the provider says. */
  resetsAt: string | null;
}

/**
 * A Note's "include in Question context" flag. Absent (or null) means on, the
 * default; `false` means the User switched the Note off, so Questions don't see it.
 */
export const INCLUDE_IN_CONTEXT_ATTRIBUTE = "includeInContext";

/**
 * Where text someone other than the User wrote came from (third-party text,
 * CONTEXT.md; ADR-0013, #78):
 * - "imported": imported from a file someone else wrote, such as a .docx
 *   carrying their tracked changes (#104);
 * - "web-page": a saved web page (#261): Passages a search found in one, or a
 *   quote added from one (#101);
 * - "checked-document": the document a check reads to check it (#97, #110);
 * - "outside-agent": text an outside agent proposed for a Note (#352), or a Note it wrote
 *   whole (#3306).
 */
export type ThirdPartySource =
  | "imported"
  | "web-page"
  | "checked-document"
  | "outside-agent"
  | "transcript"
  | "shared-screen";

/**
 * Third-party text a Run reads itself: a saved web page a search found, the
 * document a check checks, or what another Mind holds that came from them
 * (`read_mind`, #202).
 */
export type ReadThirdPartySource = ThirdPartySource;

/**
 * Why a Run counts as having read third-party text: it read some itself, or
 * its Question context holds some (a Block or an Answer with a third-party
 * origin), in the Mind a Question in a conversation read ("mind") or
 * otherwise ("context"). Such a Run asks before a write or a send that a
 * Tool-level "always" would otherwise let through (see `ApprovalRequest.thirdParty`).
 */
export type ThirdPartyReason =
  | { via: "read"; source: ReadThirdPartySource }
  | { via: "context" | "mind"; source: ThirdPartySource };

/**
 * The name of the Y.Map, beside a Mind's Blocks, that says which Blocks hold
 * third-party text: a `ThirdPartySource` by Block id (`BLOCK_ID_ATTRIBUTE`),
 * for top-level Blocks and Blocks nested in them alike. An Answer written in
 * a Run that had read third-party text is in it too. Kept beside the Blocks,
 * not in their attributes, so an older version's editor, which strips
 * attributes it doesn't know, leaves it as it is (see `src/shared/textOrigins.ts`).
 * A Block deleted since leaves its entry unused.
 */
export const MIND_TEXT_ORIGINS_FIELD = "textOrigins";

/**
 * The name of the Y.Map, beside a Mind's Blocks, that says when in its Meeting
 * each line was written (#139): the Meeting's time in ms, by Block id. A map
 * rather than a Block attribute, for the reason `MIND_TEXT_ORIGINS_FIELD` is
 * (see `src/shared/blockTimes.ts`), so the content schema version stays as it is.
 */
export const MIND_BLOCK_TIMES_FIELD = "blockTimes";

/**
 * The name of the Y.Map, beside a Mind's Blocks, that lists the files a
 * check's scope couldn't read when it started, by the request that made the
 * checks (`ClaimCheckAttributes.request`). A request that read everything has
 * no entry (ADR-0003).
 */
export const MIND_CHECK_UNREAD_FIELD = "checkUnread";

/**
 * The name of the Y.Map, beside a Mind's Blocks, that keeps the Document ids a connected AI was
 * handed or read through our Tools in that session up to reporting check marks
 * (`ClaimCheckAttributes.outside === true` with `providerId === null`), keyed by
 * `ClaimCheckAttributes.request` (#4050). Ids only, no hashes, interned per unique set.
 */
export const MIND_CHECK_READ_FIELD = "checkRead";

/**
 * A Question's Search scope (CONTEXT.md): the Folders, Tags and individual
 * Documents its Document search is limited to. It covers every Document in
 * one of the Folders or their sub-Folders (at any depth), every Document with
 * one of the Tags, and each of the Documents. Those deleted since are ignored.
 * With all three empty there is no Search scope: every Document is searched.
 */
export interface SearchScope {
  folderIds: string[];
  tagIds: string[];
  documentIds: string[];
}

/**
 * Attributes of a Question Block, as stored in the Mind's Yjs document.
 */
export interface QuestionAttributes {
  id: string | null;
  /** The model picked for this Question, overriding the default. Both null: the default model. */
  providerId: string | null;
  modelId: string | null;
  /**
   * Its Search scope (see `SearchScope`), as lists of ids: the User types "@"
   * in the Question to choose them. Null (or empty) for none of that kind;
   * all three null: no Search scope.
   */
  scopeFolderIds: string[] | null;
  scopeTagIds: string[] | null;
  scopeDocumentIds: string[] | null;
  /**
   * The name of the Skill the User forced on this Question from the slash
   * menu: its instructions are loaded up front. Null: the model picks Skills
   * itself. A name rather than an id, so a Skill removed and imported again
   * still matches.
   */
  forcedSkill: string | null;
}

/** Where an Answer is: being written, finished, stopped by the User, or failed (see `errorKind`). */
export type AnswerStatus = "streaming" | "done" | "stopped" | "failed";

/**
 * How the model behind an Answer gives the records of its Citations:
 * - "tools": through the `cite` Tool, in a Tool-calling loop that searches the Documents;
 * - "structured-output": the model can't call Tools, so the core searches once with the
 *   Question's text and the model returns the Answer and its records as one JSON object;
 * - "none": the model can do neither, so its Answers have no Citations, and say so.
 */
export type CitationSupport = "tools" | "structured-output" | "none";

/** Attributes of an Answer Block, as stored in the Mind's Yjs document. */
export interface AnswerAttributes {
  id: string | null;
  /** The Question it answers. */
  questionId: string | null;
  /** The model that wrote it. */
  providerId: string | null;
  modelId: string | null;
  status: AnswerStatus;
  /** Why it failed, when `status` is "failed". */
  errorKind: ProviderErrorKind | null;
  /** The provider's own message about the failure, for details. */
  errorMessage: string | null;
  /** When the plan's limit that stopped it resets (ISO 8601), when the provider said. */
  errorResetsAt: string | null;
  errorSignInRoute: SignInRouteProblem | null;
  /** A fingerprint of the content as it was generated: it differs once the User edits the Answer. */
  generatedHash: string | null;
  /**
   * True on an Answer written since content schema version 11: its AI text
   * carries `GENERATED_MARK`, and the rest is the User's. Null on an older
   * Answer, which is AI text as a whole.
   */
  generatedMarks: boolean | null;
  /**
   * How the model could give Citations (see `CitationSupport`). Null until the
   * model has answered, when there were no Documents to search, and on Answers
   * written before Citations.
   */
  citationSupport: CitationSupport | null;
  /** The Tools the Answer called, in order: a JSON array of `AnswerToolCall`. Null when none. */
  toolCalls: string | null;
}

/** A figure marker an Answer's text kept that has no figure (#2313): what it wrote before it, if it wrote a number. */
export interface UncalculatedFigure {
  marker: number;
  /** The number the Answer wrote right before the marker, as it wrote it ("6.55"); null when it wrote none. */
  written: string | null;
}

/** One of the choices in a question the assistant asks the User (#1374). */
export interface UserQuestionOption {
  label: string;
  /** One line that says what choosing it means; empty: none. */
  description: string;
  /** The one the assistant would go with; at most one option is. */
  recommended: boolean;
  /** Ticked already when the question shows, for the User to change. */
  preselected: boolean;
}

/**
 * The User's answer to a question: the labels of the options chosen, in their
 * order, and what they wrote under Other… (null: nothing); or that they
 * skipped it.
 */
export type UserAnswer =
  | { skipped: false; chosen: string[]; wrote: string | null }
  | { skipped: true };

/** A question the assistant asks the User with options (#1374), as its Answer keeps it. */
export interface UserQuestion {
  question: string;
  /** One line under the question, such as what is ticked already and why; null: none. */
  detail: string | null;
  /** 2 to 4, the recommended one first. */
  options: UserQuestionOption[];
  /** More than one option may be chosen. */
  multiple: boolean;
  /** The User may write their own answer, under Other…. */
  other: boolean;
  /** Null while it waits for the User. */
  answer: UserAnswer | null;
}

/**
 * What `list_commands` found (#1110): how many, and what matched them, each as given; for
 * "window", how many of the window's commands act on the window in front (#1421).
 */
export interface CommandsFound {
  kind: CommandTarget | "window";
  count: number;
  by: { name?: string; tag?: string; folder?: string };
}

/** A Document or Mind a command changed, by its name before; `renamed`: the name it took. */
export interface CommandItem {
  kind: CommandTarget;
  id: string;
  name: string;
  renamed?: string;
}

/** How a Word export settled whether to mark the text IncarnaMind wrote (#1535): `how` says where the choice came from. */
export interface ExportMarking {
  choice: MarkAiTextChoice;
  /** For this file only, as the request named it; the choice saved before; or the default (#1945). */
  how: "this-file" | "earlier" | "default";
}

/** What a call of `run_command` did (#1110), from what its command returned. */
export interface CommandDone {
  command: CommandId;
  /** The Run it was part of: one Undo takes back every change of the Run (`undoCommands`). */
  run: string;
  items: CommandItem[];
  /** The Folder or Tag it put them in, as named then; `made`: the command made it. */
  into?: { kind: "folder" | "tag"; id: string; name: string; made: boolean };
  /** The file an export saved. */
  file?: Pick<SavedFile, "path" | "name" | "folder" | "inDefaultFolder">;
  /** For a file saved: whether it is in the Output location itself, not a folder the request named. */
  inOutputLocation?: boolean;
  /** For a Word file: how its marking of the text IncarnaMind wrote was settled. */
  marking?: ExportMarking;
  /**
   * Run by the window that asked, as ⌘K runs it (#1421); `changed`: it changed something the
   * window's Undo takes back, which then goes with the Run's other changes. `running`: it started
   * and goes on in the window, a Check for one; this call is updated when it ends.
   */
  window?: { changed: boolean; running?: true };
  /** For a window's command with nothing found: the Note the Question was asked from, which it acts on. */
  mindId?: string;
  /** It is the User's alone: nothing ran, and the card says where they change it (#1421). */
  yours?: Yours;
  /** With `yours` "wall": the Folder whose wall the request is about, which the card names (#1934). */
  folder?: { id: string; name: string };
  /** A setting it changed (#1421), with its value before and now, each as the setting names it. */
  setting?: { name: string; from: string; to: string };
  /** Organize: the Folders it proposed for the Documents, by name, with how many each (#2252, #1569). */
  folders?: readonly { name: string; count: number }[];
  /** Tag with AI: the Tags it proposed for the Documents, by name, with how many each (#2339). */
  tags?: readonly { name: string; count: number }[];
  /** Organize: how many of the Documents it read it couldn't sort (#2252). */
  unsorted?: number;
  /** Organize: how many it never reached, left as they were when the run stopped (#2252). */
  untouched?: number;
  /** Organize: how many Documents it was asked to sort, which the Folders, unsorted and untouched count (#2252). */
  considered?: number;
  /** Organize: how many Documents wait in Suggestions after it, for the reply's Review button (#1569). */
  review?: { count: number };
  /** Organize: what else the User asked for in the request, which the reply answers (#1569). */
  alsoAsked?: string;
  /** A Tag merge: what went into what, by name (#2252). */
  merges?: readonly { from: string; into: string }[];
  /** A Tag merge: how many Tags the Library held before and after (#2252). */
  tagCount?: { before: number; after: number };
}

/** Why a call of `run_command` changed nothing (#1110). */
export interface CommandProblem {
  command: string;
  /** In English, for the log; `wording` says it in the interface language when there is one. */
  message: string;
  wording: ErrorWording | null;
}
