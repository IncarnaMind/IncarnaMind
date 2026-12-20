import type { AnalysisEnd, AnalysisTableKey } from "../../shared/analysis";
import type { AnalysisUnavailableReason } from "../../shared/analysisUnavailable";
import type { RunEstimate } from "./accounts";
import type { SearchScope } from "./comparison";
import type { PassageSearchPlace, SearchMode } from "./linkedFolders";
import type { EmbeddingModelError } from "./providers";
import type { WebPageFailureReason } from "./webSources";

/** What a `run_analysis` call's step says of its Analysis (#447): "Ran an analysis on Sales.xlsx". */
export interface AnalysisCall {
  /** Its number among the Answer's Analyses (`ConversationAnswer.analyses`); absent for a "still starting" wait. */
  number?: number;
  title: string;
  /** The Documents its inputs read, by name, each once. */
  documents: string[];
  end: AnalysisEnd["kind"];
  /** Why it couldn't run, when `end` is "unavailable". */
  reason?: AnalysisUnavailableReason;
  /** Why `run_code`'s Python couldn't be had, when `reason` is "python"; absent: this copy has none. */
  python?: EmbeddingModelError["kind"];
  /** Its time limit, when `end` is "timed-out". */
  limitMs?: number;
}

/**
 * Where the assistant writes next in a Mind, as its changes come in (#202):
 * a new Block after the Block `after` (null: at the Mind's end), or the
 * paragraph or heading `over`, which it is writing anew.
 */
export type WritingPlace = { after: string | null } | { over: string };

/** A part of a selection edited in parts (#2348): `at` counts from 1, of `of` parts in all. */
export interface EditPart {
  at: number;
  of: number;
}

/** Where the assistant is writing a Mind's changes as they come (#202); `place` null once it has stopped. */
export interface MindWriting {
  mindId: string;
  place: WritingPlace | null;
  /** A selection too long for the model is edited in parts: which of how many is written now (#2348). */
  part?: EditPart;
}

/**
 * A run of an edit too long for one request, on a model billed per token, asking the User to
 * start it: its parts, and what they would cost (#83, #2348). Answered with `respondToEditAsk`.
 */
export interface EditAsk {
  mindId: string;
  /** The edit's request, as `cancelEdit` takes it. */
  requestId: string;
  parts: number;
  /** Null when nothing is known of the model's price. */
  estimate: RunEstimate | null;
}

/**
 * Why a chart the User asked the assistant for wasn't drawn (#1091): no table to draw it from,
 * no column of numbers, one column for a scatter chart, or figures with no Citation and no
 * calculation.
 */
export type ChartProblem = "noTable" | "noNumbers" | "needsTwo" | "uncited";

/**
 * What an edit does to the User's sentences in the paragraphs it touches (#2356): each kept word
 * for word, taken out whole, shortened by words taken out, or rewritten (joined to another or
 * reworded); and how many it writes that aren't one of theirs with words taken out.
 */
export interface SentenceChanges {
  kept: number;
  takenOut: number;
  shortened: number;
  rewritten: number;
  written: number;
  /** The first few of the User's sentences taken out whole and rewritten, as they read. */
  named: { takenOut: string[]; rewritten: string[] };
}

/** The one paragraph a change came to, named by its label or opening words (`paragraphStart`). */
export interface NamedChange {
  start: string;
  /** Written whole, the User's kept, not changed where it stands. */
  added: boolean;
}

/** Whole paragraphs a change removes and nothing else (`paragraphsRemoved`): how many, their sentences, and how the first is named. */
export interface RemovedParagraphs {
  paragraphs: number;
  sentences: number;
  /** The first one's label ("Parking"), or its first words, "…" when cut. */
  start: string;
}

/**
 * What a change came to for each paragraph and heading of the Mind, each counted once
 * (`touchedBy`): numbers only, no text of the User's. The check of what a reply says it changed is
 * told them, so a sentence that says text was removed from a part, or a Note is empty, is held to
 * what the edit did (#2769).
 */
export interface TouchedParagraphs {
  /** Paragraphs whose words it changes where they stand. */
  edited: number;
  /** Paragraphs it adds whole. */
  added: number;
  /** Paragraphs it takes out whole. */
  removed: number;
  /** Headings it adds. */
  titlesAdded: number;
  /** Headings it takes out. */
  titlesRemoved: number;
  /** Paragraphs and headings it leaves as they were. */
  untouched: number;
}

/**
 * Where the stretch an edit was made on sits in the Mind, by number and never by any of its text
 * (#2769): the paragraphs it covers, counted from 1 among all the Mind's paragraphs (a heading is
 * not one), read before the edit, and whether a heading stands at or above it. A reply that says
 * "the second paragraph" is checked against this, not against the first words the call named it by.
 */
export interface PlaceInNote {
  /** The first and last paragraph the stretch covers. Absent: it covers none (a heading alone). */
  firstParagraph?: number;
  lastParagraph?: number;
  /** How many paragraphs the Mind held. */
  ofParagraphs: number;
  underHeading: boolean;
}

/** Figure markers a Note's text marks as missing, for lack of a figure: how many, and which of the Analyses' figures got no marker (#2577). */
export interface FiguresLeftOut {
  count: number;
  labels: string[];
}

/**
 * How far the check of what the assistant wrote into a Mind is (#2830), as its marks land and
 * once more as it ends: `done` of `total` sentences have their mark (a verdict or Not checked);
 * `total` leaves out those found to state only an opinion, which take none. `waiting` while it
 * waits for another write's check to end: one runs at a time.
 */
export interface WrittenCheckProgress {
  mindId: string;
  request: string;
  done: number;
  total: number;
  running: boolean;
  waiting: boolean;
}

/**
 * Something the User started waits on its model's rate limit until `resumesAt` (ISO 8601 UTC), or
 * no longer does (null) (#2944), its line saying so: an Answer being written, or whose sentences
 * are checked (`id` is the Answer's), a Note's check, or the check of what the assistant wrote
 * (`id` is its request's). A wait of a few seconds isn't told.
 */
export interface RateLimitWaiting {
  id: string;
  resumesAt: string | null;
}

/** What a call of `read_web_page` came to (see `AnswerToolCall.webPage`). */
export type WebPageCall =
  | { address: string; documentId: string; name: string }
  | { address: string; failure: WebPageFailureReason };

/** Where the User's approval of a Tool call stands (see `AnswerToolCall.approval`). */
export type ToolCallApproval = "waiting" | "allowed" | "denied";

/**
 * A run of a Skill script, as its Tool-call card shows it: what the model was
 * given back. Each output is cut to `SKILL_SCRIPT_LIMITS.maxOutputBytes`: the
 * start of the standard output, the end of the error output.
 */
export interface SkillScriptRun {
  /** Its exit code; null when it couldn't start (see `error`), or was stopped. */
  exitCode: number | null;
  /** It ran longer than the timeout, so it was stopped with every process it started. */
  timedOut: boolean;
  /** It was stopped because its disk use couldn't be measured, so a folder limit couldn't hold. */
  diskUnmeasured?: boolean;
  stdout: string;
  stderr: string;
  /** It wrote more to its standard output than is kept. */
  stdoutTruncated: boolean;
  /** It wrote more to its error output than is kept. */
  stderrTruncated: boolean;
  /**
   * Why it didn't run, in plain language: e.g. its interpreter isn't
   * installed ("python3 not found: install Python 3."), it is a shell script
   * on Windows, or a kind of script IncarnaMind can't run. Null when it ran.
   */
  error: string | null;
}

/**
 * The node type of a Citation: an inline node anchored in the text of an
 * Answer (or of a Note it was copied into), so it moves with edits and goes
 * when its text is deleted.
 */
export const CITATION_NODE = "citation";

export const CALCULATED_FIGURE_NODE = "calculatedFigure";

/**
 * Where a figure that couldn't be calculated would be (#2577): an inline mark with no attributes,
 * read as "[number missing]" in the language the figure footnotes use, never as a number or a
 * figure marker, and with no number in the one series.
 */
export const MISSING_NUMBER_NODE = "missingNumber";

/**
 * A table an Analysis gave is one calculated object (#2378): its table Block holds
 * `ANALYSIS_TABLE_ATTRIBUTE`, the run and which of its tables it is, and its cells stay text. The
 * caption line above it ends with `ANALYSIS_TABLE_NODE`, an inline marker that holds the same
 * binding and takes the next number in the one series with Citations, figures and footnotes.
 */
export const ANALYSIS_TABLE_NODE = "analysisTable";

export const ANALYSIS_TABLE_ATTRIBUTE = "analysisTable";

/** Which Analysis run a table Block, or its caption's marker, is, as the Note's `figureRuns` keep it. */
export interface AnalysisTableBinding {
  /** The run's id in the Note's `MIND_FIGURE_RUNS_FIELD`. */
  id: string;
  table: AnalysisTableKey;
}

/**
 * The node type of a footnote the User writes: an inline node at its marker,
 * holding the footnote's text (text with marks, line breaks and Citations, but
 * no footnote of its own), with a UUID in `BLOCK_ID_ATTRIBUTE` that names it
 * across edits. User footnotes and Citations share one numbering, in the
 * order they appear: a Citation's footnote is its reference, and a Citation
 * inside a footnote is part of that footnote's text, with no number of its own.
 *
 * A Word file's footnote or endnote is one too (#746): `source` names its
 * reference in the main document part ("w:footnoteReference#2"), as an atom's
 * does, and its text may hold what the import keeps as is (`WORD_ATOM_NODE`).
 * An endnote (`endnote: true`) is numbered on its own, as the file numbers
 * them, and export writes it back as an endnote.
 */
export const FOOTNOTE_NODE = "footnote";

/**
 * The node type of a page break, in any Note (#746): an inline node, drawn as
 * a line across the text, which export writes as Word's page break. One
 * imported from a Word file names its XML in `source`, as an atom does.
 */
export const PAGE_BREAK_NODE = "pageBreak";

/**
 * The node type of a Document chip, which the User writes with "@" in a Note:
 * an inline node that names a Document (`documentId`, and its `name` as it was
 * when the chip was made, shown if the Document is gone) and opens it in the
 * viewer. It is the User's own text, not a Citation: it checks nothing.
 */
export const DOCUMENT_CHIP_NODE = "documentChip";

/**
 * The node type of a chart (#436): a Block with no text of its own, whose
 * attributes hold what it draws (see `ChartAttributes` in
 * src/shared/charts.ts): its kind, its title, the series drawn, and its
 * values, each with where it came from and the Citation that was there.
 */
export const CHART_NODE = "chart";

export interface FindPassagesInput {
  text: string;
  /**
   * The Mind whose side of a Folder wall the search stays on; null for none.
   */
  mindId: string | null;
  /**
   * Where to search, as the composer shows the Mind's Search scope; null for every
   * Document. A Folder's Documents include its sub-Folders', as a Question's search has them.
   */
  scope: SearchScope | null;
}

export interface SearchPassagesOptions {
  /** Defaults to "hybrid". */
  mode?: SearchMode;
  /** The most results to return, from 1 to 200. Defaults to 20. */
  limit?: number;
  /** Only Passages of these Documents (a Search scope). Omitted: every Document. */
  documentIds?: string[];
  /** The Question's Search scope, as an Answer resolves it (#1934). Omitted: the default Documents. */
  scope?: SearchScope | null;
  /**
   * The Question's place among the Folder walls. With it, the search reads only what its side of
   * the walls holds, as the Answer of that turn would; omitted, `documentIds` (or every Document).
   * Not with `documentIds`.
   */
  place?: PassageSearchPlace;
}
