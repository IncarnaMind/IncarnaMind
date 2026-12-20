import type {
  AnalysisEnd,
  AnalysisLanguage,
  AnalysisOutput,
  AnalysisRecalculation,
  AnalysisTableCheck,
  AnalysisVersions,
} from "../../shared/analysis";
import type { FormulaLiteral, ResultUnit } from "../../shared/formula";
import type { CitationCheck, CitationCheckReason } from "./citationBasics";
import type {
  AnalysisFile,
  AnalysisOutFile,
  AnalysisTableRows,
  FigureFromAnalysis,
  FigureShowOptions,
  InputNumber,
  QuoteCell,
  WorkbookFigureStep,
  WorkbookKeptCell,
} from "./citationRecords";
import type { CitationLocation, QuotedWordsCheck } from "./citations";
import type { UnstatedParts } from "./editActions";

/** A Citation, as the Answer event stream reports it. */
export interface Citation {
  passageId: string;
  documentId: string;
  documentName: string;
  contentHash: string;
  pageFrom: number | null;
  pageTo: number | null;
  location: CitationLocation | null;
  quote: string;
  /**
   * The words the model quoted, when `quote` shows the whole sentence around them (#2739): which of
   * the sentence's numbers the model meant. Kept with an Answer's Citations, not in a Note.
   */
  given?: string;
  /** Set for a snapshot of a Mind, the User's own note (#335): when it was taken. */
  yourNoteAt?: string | null;
  check: CitationCheck;
  checkReason: CitationCheckReason | null;
  /** The unsure words of a scanned page the quote covers (#535). */
  unsure?: string[];
  quotedWords?: QuotedWordsCheck;
  /**
   * The words of the Answer's quotation marks that this Citation's Units were found to state
   * (#2602), so a figure in them is stated by this Citation. None when the quoted-words check
   * didn't look for them: a Document's name, a Citation that couldn't be checked, or words the
   * check didn't find (its card says Quote not found instead).
   */
  quotedWordsFound?: string[];
  /** "unsupported" and "contradicted": what the Documents say of its sentence, in one plain sentence. */
  verdict?: string | null;
  /** Document ids read in the batch (and any scope look) that wrote `verdict` (#4050). */
  verdictDocuments?: string[];
  /**
   * The check of its sentence found its Passage in the Answer's scope and made it a Citation
   * (#3020): its card says so, in the Answer and in a Note made from it.
   */
  foundByCheck?: true | null;
  /**
   * Its sentence was also checked in the Answer's whole scope, walls applied, not only against the
   * Answer's Citations (#3020). Absent when its check read only those.
   */
  searchedScope?: true;
  /**
   * "unsupported", after that check: a short phrase for what the Documents state of the sentence
   * and one for what they don't, and the sentence's own words for each part none states (#2809).
   */
  unstated?: UnstatedParts;
  /**
   * A call help reply's found quote that is cells of a table, as the cite found them (#2847): each
   * cell's words as the quote gives them, after its column's heading where the table gives one.
   * The Document's own words, like the quote: never read by a model, carried into a Note, or read
   * again when the Document changes. None for any other Citation, and for a reply kept before it.
   */
  cells?: QuoteCell[];
}

/** A range of a sheet or CSV an Analysis read (#447), in one version of its Document (ADR-0010). */
export interface AnalysisRangeInput {
  kind: "range";
  /** The name the code reads it by: `inputs["sales"]`. */
  name: string;
  /** Where it is: the rows read, under the Passage the model named, quoting the headings. */
  citation: Citation;
  /** As read, headings included: "A1:F1240". */
  range: string;
  /** Rows read under the headings, and columns. */
  rows: number;
  columns: number;
  /** Rows the range has under its headings: more than `rows` when only its first ones were read. */
  rowCount: number;
  /** Only part of the range was read: it has more than an Analysis reads, or its sheet was cut when indexed. */
  cut: boolean;
  /** Rows it read that the file strikes through or hides, which an earlier version of a row may be (#1979). */
  setAside?: { struck: number[]; hidden: number[] };
  /** SHA-256 of its headings and rows as read. */
  sha256: string;
  /** A table of a PDF, Word file or deck (#448), whose rows `citation` covers from its first. */
  table?: AnalysisTableRows;
}

/** A number a calculated figure is worked out from: one read from a Citation's quote. */
export interface FigureInput {
  /** The formula's name for it: "rev2024". */
  name: string;
  /** What it is, with its period, as the model labelled it: "Revenue 2024". */
  label: string;
  /** The Citation it reads the number from, with its own check. */
  citation: Citation;
  number: InputNumber;
  /**
   * In a workbook's rows: the cell the number is in, and the number the cell
   * stores when its shown text isn't that number written plainly (#435),
   * which is the one the formula used. Null for other kinds.
   */
  cell: { sheet: string | null; ref: string; stored: number | null } | null;
  /**
   * The line of the same Passage that states the number's scale or currency
   * ("单位：万元", or "Sale price £385,000.00" above bare figures), for an input
   * read before the model gave plain values (#3393); null for one since.
   */
  unitStatement: {
    citation: Citation;
    scale: number;
    scaleWord: string | null;
    currency: string | null;
    /** The currency's characters as the line writes them ("£", "US$") when it writes them on a figure; absent for a heading's. */
    currencyChars?: string | null;
  } | null;
}

/**
 * A figure worked out from a workbook's own formulas (#2347): a cell of it, or
 * that cell worked out again with one or more inputs changed (what-if), in
 * memory, never in the User's file. Its inputs are the cells holding numbers
 * that drive it, each cited to its cell.
 */
export interface FigureFromWorkbook {
  /**
   * The figure's cell, with its formula and the number it shows read as an input is, cited to
   * the cell: a Check reads it again there. Null for a text figure, which no arithmetic holds.
   */
  cell: WorkbookFigureStep & { input: FigureInput | null };
  /** The formulas it is worked out through, nearest first, its own excluded. */
  steps: WorkbookFigureStep[];
  /** How many formula cells were worked out for it, and its inputs past those listed. */
  formulaCells: number;
  moreInputs: number;
  /** The value the workbook saved for the cell, which IncarnaMind's own result matched. */
  saved: number | string;
  /** That value as the cell shows it: "254.7". */
  savedShown: string;
  /** A text figure's text, cited to the cell it is in (#2389); null for a number. */
  text: { value: string; citation: Citation } | null;
  /**
   * A what-if's changed inputs, each one's name among the inputs and the value it was given;
   * empty for a figure the workbook gives.
   */
  changes: { input: string; value: number; shown: string }[];
  /**
   * The cells it depends on that can't be worked out here, so they and it keep the values the
   * workbook saved, the first few; empty when every formula was worked out again.
   */
  kept: WorkbookKeptCell[];
  /** The rules it was worked out by (`WORKBOOK_ENGINE_VERSION`). */
  engine: number;
}

/**
 * A number an Answer worked out from numbers in Passages (ADR-0021): the model
 * named each input's number in a quote and a formula over them, and
 * IncarnaMind read the numbers, checked the quotes and did the arithmetic
 * (src/shared/formula.ts). The Answer shows it where its marker ("[=1]") is.
 */
export interface CalculatedFigure {
  /** What it is, as the model labelled it: "Revenue growth 2025". */
  label: string;
  /** In Excel's formula syntax, over the inputs' names: "rev2025 / rev2024 - 1". */
  formula: string;
  inputs: FigureInput[];
  /** As worked out, a double, as Excel computes it; true or false for a comparison; the text a workbook's cell holds for a text figure (#2389). */
  value: number | boolean | string;
  unit: ResultUnit;
  /** Worked out from an approximate input, so approximate too. */
  approximate: boolean;
  /** As the Answer writes it, in its language: "20.4%", "2.3个百分点". */
  shown: string;
  /** How it was shown, so it can be shown again the same way and compared. */
  show: FigureShowOptions;
  /** Numbers written in the formula itself, which no quote backs: the 4 in "^ (1 / 4)". */
  literals: FormulaLiteral[];
  /** The rules it was worked out and shown by (`FORMULA_VERSION`): a check runs the same ones. */
  engine: number;
  /**
   * What the Answer wrote beside its marker when that isn't this figure: a
   * number right before it ("26%" where IncarnaMind calculated 25.0%), or a
   * scale or currency right after it ("亿元" after a figure in 万元), which
   * the text leaves out. Null when it wrote nothing there, or the same
   * figure, which the text then shows once.
   */
  written: string | null;
  /** Given by an Analysis of the Answer, not worked out from a formula (#447). */
  analysis?: FigureFromAnalysis;
  /** Worked out from a workbook's own formulas (#2347): its `formula` is empty. */
  workbook?: FigureFromWorkbook;
}

/** A calculated figure of an Answer: where it goes is its marker ("[=2]") in the text. */
export interface MarkedFigure extends CalculatedFigure {
  marker: number;
}

export interface CalculatedFigureAttributes {
  id: string;
  figure: CalculatedFigure;
  analysisId: string | null;
}

/** A number an Analysis read from a quote (#447), as `calculate` reads one. */
export interface AnalysisFigureInput {
  kind: "figure";
  name: string;
  input: FigureInput;
  sha256: string;
}

export type AnswerAnalysisInput = AnalysisRangeInput | AnalysisFigureInput;

/**
 * An Analysis an Answer ran (#447, ADR-0023): the code the model wrote, what
 * it read, what it came to, and what that was recorded with, so it can be
 * shown, checked and run again.
 */
export interface AnswerAnalysis {
  /** From 1, in the order the Answer ran them: "Analysis 2". */
  number: number;
  title: string;
  language: AnalysisLanguage;
  code: string;
  inputs: AnswerAnalysisInput[];
  versions: AnalysisVersions | null;
  /** SHA-256 of the code, and of what it came to (its end and output). */
  codeSha256: string;
  outputSha256: string;
  end: AnalysisEnd;
  output: AnalysisOutput;
  ms: number;
  ranAt: string;
  /**
   * The markers the Answer writes its results with: each figure's "[=3]", and
   * each table's, chart's and picture's number, "[=table 1]", "[=chart 1]",
   * "[=picture 1]", counted across the Answer. A `figure()` figure has one only
   * when IncarnaMind worked it out again to the same number. `pictures` is
   * absent in an Analysis run before pictures came back (#2346).
   */
  markers: {
    figures: { result: string; marker: number }[];
    tables: { result: string; marker: number }[];
    charts: number[];
    pictures?: number[];
  };
  /** What IncarnaMind made of each `figure()` figure, by its result's name (ADR-0025). */
  recalculations?: { result: string; check: AnalysisRecalculation }[];
  /** What IncarnaMind made of each column of numbers of each table it gave (#2378). */
  tableChecks?: AnalysisTableCheck[];
  /** `run_code` only (ADR-0025): the Documents it copied into ../inputs, by the names the code read them by. */
  files?: AnalysisFile[];
  /** `run_code` only: what the code left in out/, within its limits; `left` past them. */
  outFiles?: { files: AnalysisOutFile[]; left: number };
}
