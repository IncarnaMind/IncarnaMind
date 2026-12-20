import type {
  AnalysisColumnCheck,
  AnalysisRecalculation,
  AnalysisTable,
  AnalysisTableKey,
  AnalysisValue,
} from "../../shared/analysis";
import type { CitationStyleId } from "../../shared/citationStyles";
import type { FormulaInput, ShowAs } from "../../shared/formula";
import type { ChineseScript } from "../../shared/meetingWords";
import type { CitationNumbersSetting, MindStyle } from "../../shared/mindStyle";
import type { Language, LanguagePreference } from "../language";
import type { DecisionHost } from "../providers/catalog/decisions";
import type { Localized } from "../providers/catalog/types";
import type { ChatModelChoice } from "./accounts";
import type { CitationCheck, CitationCheckReason } from "./citationBasics";
import type { CitationLocation, CitedOrigin, QuotedWordsCheck } from "./citations";
import type { ExportPreferences } from "./exports";
import type { SkippedFile } from "./linkedFolders";
import type { CallHelpModel, MonthlyCap } from "./providers";
import type { Document } from "./references";

export interface AddDocumentsResult {
  /** One per added file, in the order given. A file already added gives its existing Document. */
  documents: Document[];
  /** Files that were not added. */
  skipped: SkippedFile[];
  /** The Documents this call made new, in order. A file in the Library already is in `documents` and not here. */
  added: string[];
  /** The batch of the new Documents: "documents.batch" events report its progress. */
  batchId: string;
}

/** What the viewer knows of the Citation a Document was opened from. */
export interface TabCitation {
  check: CitationCheck;
  /** Where the page was opened from; the current version opened from it keeps that. Absent: the Note. */
  origin?: CitedOrigin;
  /** Why it can't be checked, when `check` is "cant-check": a scan's unsure word marks the quote's page (#535). */
  checkReason?: CitationCheckReason;
  /** The number the Citation shows in its Answer, from 1. */
  number?: number;
  /** Its Location's short label, e.g. "slide 4" or "Revenue, rows 12–14": the mark shows it. */
  label?: string;
  /**
   * The version of the Document it quotes: with the Document gone, the viewer
   * tells whether that text was kept because its Linked folder was unlinked.
   */
  contentHash?: string;
  /** Where in the Document it points, as it shows ("Revenue, rows 12–14"): its label, narrower than the Units. */
  location?: CitationLocation;
  /** The Units the Citation itself cites, when the tab was opened at another place: a quote that moved. */
  pageFrom?: number;
  pageTo?: number;
}

/**
 * A Citation's attributes, as stored on its node in the Mind's Yjs document.
 * Everything a footnote or a message needs is stored here, so it still reads
 * after the Document is deleted.
 */
export interface CitationAttributes {
  passageId: string | null;
  documentId: string | null;
  /** The Document's name when the Citation was made: shown only when the Document can't be found (see `shownDocumentName`). */
  documentName: string | null;
  /**
   * The version of the Document the Citation quotes: the SHA-256 of its file
   * as it was then (`Document.contentHash`). The check reads that version's
   * text, which is kept for as long as a Citation quotes it. When it differs
   * from the Document's `contentHash` now, the Document changed after it was
   * cited (see `citationState` in src/shared/citations.ts).
   */
  contentHash: string | null;
  /**
   * The cited Units, from 1: pages of a PDF, slides of a deck, and otherwise
   * the Units' numbers in the version quoted (see src/shared/units.ts). Both
   * null for a whole TXT or Markdown file, cited before Units.
   */
  pageFrom: number | null;
  pageTo: number | null;
  /**
   * Where the Citation points, for its label (see `CitationLocation`). Null
   * for Citations made before Locations: their label comes from the pages.
   */
  location: CitationLocation | null;
  /**
   * The words the card shows: the quote the model copied word for word from the Passage, or, for
   * an Answer's found quote, the whole sentence around it (#2739).
   */
  quote: string | null;
  /**
   * Set when it quotes a snapshot of a Mind, the User's own note (#335): when that
   * snapshot was taken, so its card reads "Your note: Field visit, 12 Oct" even
   * after the snapshot is updated or removed.
   */
  yourNoteAt?: string | null;
  check: CitationCheck;
  checkReason: CitationCheckReason | null;
  /**
   * The words of a scanned page's text the quote covers that the text recognition wasn't sure of
   * (#535): with one, the check asks the User to look at the page.
   */
  unsure?: string[] | null;
  /**
   * The User compared the quote with the page and it matched (Matches the page, #535): the
   * Citation is found on their word, though a word of it may have been misread.
   */
  pageChecked?: boolean | null;
  /** One line on what the evidence says, when a claim check has one ("The agreement says 31 October 2026, p. 7"). */
  verdict?: string | null;
  /** Document ids read in the batch (and any scope look) that wrote `verdict`, for check-record walling (#4050). */
  verdictDocuments?: string[] | null;
  /**
   * The Answer's quoted words the check didn't find, when that is why `check` is "not-found"
   * (#483), or the page they were found running on to (#2504).
   */
  quotedWords?: QuotedWordsCheck | null;
  /**
   * The Document's version the User chose to keep citing the old one over (Keep citing the old
   * version, #99): while it is the current one, the Citation doesn't ask to be checked again.
   */
  keptOver?: string | null;
  /**
   * Its own id, given once the User marks it checked by them (#1933), so the mark stays on it
   * as the text around it changes. A copy pasted beside it has none.
   */
  id?: string | null;
  /**
   * A check of its sentence found its Passage, and it became a Citation by the User's Add as
   * Citation or inside the assistant's own change (#3019): its card says so, so a reader can tell
   * it from what the writer cited.
   */
  foundByCheck?: true | null;
}

/** A table cell of a quote (`Citation.cells`). */
export interface QuoteCell {
  /** Its column's heading, as the table writes it; null where the table gives it none. */
  name: string | null;
  /** The cell's words as the quote gives them. */
  value: string;
}

/** Why a workbook's cell keeps the value the workbook saved rather than one worked out again (#2347). */
export type WorkbookKeptReason =
  | "volatile"
  | "finds-cells"
  | "function"
  | "add-in"
  | "data-table"
  | "external"
  | "table"
  | "three-d"
  | "unreadable"
  | "circular"
  | "iterative"
  | "not-read"
  | "array"
  | "no-saved-value"
  | "differs"
  | "too-large"
  | "too-many"
  | "unsorted"
  | "early-date"
  | "criterion"
  | "text-order"
  | "date-text";

export interface WorkbookKeptCell {
  sheet: string;
  /** "C5"; null for a whole sheet that wasn't read. */
  ref: string | null;
  reason: WorkbookKeptReason;
  /** The function it uses (NOW, OFFSET), the sheet it reads that wasn't read, or the most formulas worked out at once. */
  name: string | null;
}

/** A cell of a workbook as a figure's formula chain shows it (#2347). */
export interface WorkbookFigureStep {
  sheet: string;
  /** "E5". */
  ref: string;
  /** Its row's heading and its column's, as the sheet writes them: "EBITDA 2027". */
  label: string;
  /** As the workbook writes it, without "=". */
  formula: string;
  /** As worked out, a number, text or TRUE or FALSE; null when empty. */
  value: number | string | boolean | null;
}

/** How a calculated figure's result was shown (see `showResult` in src/shared/formula.ts). */
export interface FigureShowOptions {
  language: Language;
  as: ShowAs | null;
  decimals: number | null;
  /** A scale word in `language`: "million", "亿". */
  scale: string | null;
}

export interface FigureFromAnalysis {
  /** The Answer's Analysis, by its number. */
  analysis: number;
  /** The result's name in the code: "total_revenue". */
  result: string;
}

/** The rows an Analysis read of a table in a PDF, Word file or deck, each where the Document has it. */
export interface AnalysisTableRows {
  /** The table's number in its Document, from 1, in reading order. */
  number: number;
  /**
   * Each row read, in order: its number in the table (the headings are row 1), the Unit (page,
   * slide or section) it is in, and its text as that Unit holds it, null where its cells aren't
   * there together.
   */
  rows: { row: number; unit: number; quote: string | null }[];
  /** Its numbers were recognized from a picture of the page (#397): no figure of it is worked out again. */
  scan?: true;
  /** How many of its cells had a footnote mark after a figure, which their values leave out. */
  marks?: number;
}

/** A Document `run_code` copied for its code, checked against the version the model was given. */
export interface AnalysisFile {
  name: string;
  documentId: string;
  documentName: string;
  contentHash: string;
  bytes: number;
}

/** A file the code left in out/: kept as its name, size and hash, never opened as anything but data. */
export interface AnalysisOutFile {
  name: string;
  bytes: number;
  sha256: string;
  /** The start of a text file, which the model reads; absent for anything else. */
  text?: string;
}

/** A figure a Note kept from its Analysis, with what IncarnaMind made of it when the Analysis ran. */
export type RetainedFigureValue = Extract<AnalysisValue, { kind: "figure" }> & {
  /** Absent in a Note kept before the check was recorded (#2378). */
  check?: AnalysisRecalculation;
};

/** A table a Note kept from its Analysis: what the run gave, and what IncarnaMind made of its columns. */
export interface RetainedAnalysisTable {
  key: AnalysisTableKey;
  /** What the Analysis called it: its caption's first words. */
  label: string;
  table: AnalysisTable;
  columns: AnalysisColumnCheck[];
}

/** A number as an input read it from its quote (see `Figure` in src/shared/figures.ts). */
export interface InputNumber {
  /** As written in the quote: "1.2亿", "(1,250)", "$1,482.6 million". */
  chars: string;
  /** Its UTF-16 offset in the quote: a check reads it there again. */
  at: number;
  /** What the formula used: its scale applied, and the cell's stored number where there is one. */
  value: number;
  scale: number;
  scaleWord: string | null;
  unit: FormulaInput["unit"];
  /** Digits written after its decimal mark. */
  decimals: number;
  approximate: boolean;
  /**
   * The reading the model chose, from 1, when the reader could read the
   * number more than one way (its separator or sign, a range's end, points);
   * null when there was one.
   */
  reading: number | null;
}

/** An edit the User asked for (#880): the window that asked takes its updates in as its own change, one step of Undo. */
export interface EditCause {
  /** `EditWithAiInput.requestId`. */
  requestId: string;
  /** Its Proposals' `ProposalRef.request`. */
  request: string;
  /**
   * Drawn as applied while it streams in: its new text maps onto the selection, and what it has
   * written so far would not wait for the User.
   */
  apply: boolean;
}

/** A change to one Mind's Yjs document. */
export interface MindUpdate {
  mindId: string;
  /** A Yjs update (the default v1 encoding). */
  update: Uint8Array;
  /** The edit the User asked for that wrote it (#880). */
  cause?: EditCause;
}

/**
 * What kind of Block a paragraph of a selection is, as the model reads it and
 * writes it back: a heading of a level ("heading:2"), a bullet, a numbered
 * item, a quote, or a plain paragraph.
 */
export type BlockKind = "paragraph" | "bullet" | "numbered" | "quote" | `heading:${number}`;

/** Part of the selection an edit's new text left out, kept (#880): `from`..`to` of a Block's text. */
export interface LeftOutPart {
  blockId: string;
  from: number;
  to: number;
  whole: boolean;
  kind: BlockKind;
}

/** Settings that belong to the User and will sync across their devices (ADR-0003). */
export interface UserSettings extends CitationNumbersSetting {
  language: LanguagePreference;
  /** The default model for Answers, or null before a chat provider is set up. */
  chatModel: ChatModelChoice | null;
  /**
   * The model for the calls that don't write the Answer: an Answer's
   * search query and its translation. Null: the quick-tasks model of the
   * Answers model's provider, from the catalog, or the Answers model itself.
   */
  quickTasksModel: ChatModelChoice | null;
  /**
   * The model that reads a scan's pages when the Answers model can't read
   * images. Null: the image model of the Answers model's provider,
   * from the catalog, when it has one.
   */
  imageModel: ChatModelChoice | null;
  /**
   * The model call help answers on (#2526): "answers", the Answers model itself, by default;
   * "fastest", its provider's quick model where one is offered (`ModelRoles.callHelp`).
   */
  callHelpModel: CallHelpModel;
  /**
   * Suggest as the User writes, from their Documents (see `suggestNext`): off
   * until they turn it on. Turning it on asks for consent to the "suggestions"
   * flow first, when the default chat model sends to a service.
   */
  suggestWhileWriting: boolean;
  /**
   * Checks and comparison tables leave the files IncarnaMind wrote out of
   * their evidence (#80, see `OwnFile`): on by default. Off, they count
   * everywhere. Copies of the document being checked are left out either way.
   */
  leaveOutOwnFiles: boolean;
  /**
   * What the assistant writes into a Note is checked as it lands (#3154): off until the User
   * turns it on. Off, its sentences are checked when the User asks, as any sentence is.
   */
  checkAssistantWrites: boolean;
  /** How Export and ⇧⌘E export a Mind: the choices last saved in Export options (#100). */
  exportOptions: ExportPreferences;
  /**
   * The name the User's edits go under as tracked changes in a Word file
   * (#107), or null: the name the computer knows them by (`Settings.author`).
   */
  authorName: string | null;
  /**
   * The person, by a random id made once for them and kept with their settings, so their
   * "Checked by me" marks (#1933) are theirs on every device. Null until it is first needed.
   */
  personId: string | null;
  /** The monthly cap on models billed per token: off (null) by default. */
  monthlyCap: MonthlyCap | null;
  /**
   * Answers may search the web through their model's provider, saving the
   * pages they use as Documents (#128): off until the User turns it on.
   */
  webSearch: boolean;
  /**
   * Web pages are kept as they look when saved (`WebPageLook`), unless the
   * save says otherwise: off until the User turns it on.
   */
  keepWebPageLook: boolean;
  /**
   * The citation styles last chosen for a Mind, newest first, up to five
   * (`RECENT_CITATION_STYLES`): the picker's Recently used.
   */
  recentCitationStyles: CitationStyleId[];
  /**
   * The font and text size a new Mind starts in: "Make this the default for new Minds" in a
   * Mind's Style. Minds already made keep theirs.
   */
  newMindStyle: MindStyle;
  /**
   * Words to know (#1031): names and terms the User wants Meetings' Transcripts to get right,
   * newest first. The transcriber on this computer is told them at each Meeting's start.
   */
  meetingWords: string[];
  /** The script Transcripts write Chinese in; null follows the interface (#1031). */
  transcriptScript: ChineseScript | null;
}

/**
 * The "Get started" checklist of a first run, at the bottom of the sidebar:
 * add Documents or connect an app, ask a Question of one's own, and check a
 * Citation. Each step ticks itself as the User does it.
 */
export interface GettingStarted {
  /** Shown: the examples were made on this device's first run. */
  started: boolean;
  /** The User opened a Citation's card. */
  citationChecked: boolean;
  /** The User opened a red ≠ mark, a mistake the check caught, in the example or in a Mind of their own. */
  mistakeSeen: boolean;
  /** A Document of the User's own has been read, not only added, or the User connected an app. */
  indexed: boolean;
  /** The User asked an AI something of their own: the built-in assistant, or their own AI (#3791). */
  askedOwn: boolean;
  /** The User asked the ready Question an earlier version's first open offered; nothing sets it now. */
  askedReady: boolean;
  /** An own note was exported successfully on this device. */
  exported: boolean;
  /** The User hid the checklist. */
  hidden: boolean;
  /** The first-run card was shown on this device: an empty note keeps no second guide after that (#1940). */
  seen: boolean;
  /** The User recorded a Meeting of their own: the meetings card's first step (#3296). */
  recorded: boolean;
  /** A Meeting's notes were written from its Transcript: the meetings card's second step (#3296). */
  notesWritten: boolean;
  /** The User opened the Note their own AI wrote, after its check: the agent card's last step (#3362). */
  agentNoteSeen: boolean;
}

/** A decision model on a host, as the User chose it for checks. */
export interface CheckDecisionModel {
  host: DecisionHost;
  modelId: string;
}

/** The decision model for checks as Settings › AI shows it (#3118). */
export interface CheckDecisionStatus {
  /** The model the User chose, else the measured one turning it on chooses. */
  model: CheckDecisionModel & { name: string };
  /** The host its requests go to, as the User reads it. */
  hostName: Localized;
  /** The company whose model it is, where the host passes its requests on to another's; else null. */
  maker: string | null;
  /**
   * "chosen": it reads every check, because the User turned it on. "default": the User hasn't
   * said, their own AI model for checks runs on its host's service, and it reads the checks that
   * go there; a Note checked with a model elsewhere is not read. Null: it reads none.
   */
  reads: "chosen" | "default" | null;
  /** Why it can't read or be turned on now: Local mode, or its host has no key here. */
  blocked: "local-mode" | "no-key" | null;
}
