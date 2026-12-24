import { type AnalysisInput, noAnalysisOutput } from "../../shared/analysis";
import { DOCUMENT_KINDS } from "../../shared/libraryFacts";
import type { UnitText } from "../../shared/units";
import { requiredSheetsOf, sheetRowsUnread } from "../../shared/unreadFiles";
import type { AnalysisRuntime } from "../adapters";
import { setAsideRowsOf } from "../answers/sheetRows";
import type {
  AnalysisFigureInput,
  AnalysisRangeInput,
  AnswerAnalysis,
  CalculatedFigure,
  Citation,
  FigureInput,
  UnreadParts,
} from "../api";
import type { CitationSource } from "../documents";
import { notReadLineOfParts } from "../documents/notRead";
import type { Language } from "../language";
import { ANALYSIS_TOOLS, type Tool, type ToolProviderInfo } from "../tools";
import { runAnalysis } from ".";
import { documentTableInput } from "./documentTables";
import {
  type AnalysisRecorder,
  createAnalysisRecorder,
  isUnrunAnalysisWait,
  MAX_ANALYSES_PER_ANSWER,
  noMarkers,
} from "./recorder";
import {
  WHOLE_TABLE_LIMITS,
  type WholeTableRead,
  type WholeTableSheet,
  wholeSheetRows,
} from "./wholeFile";

export { MAX_ANALYSES_PER_ANSWER };

import type { LibraryList } from "../library/lists";
import { parseRange, type ReadRange, readRange, sheetRows, sheetsOf } from "./ranges";
import { analysisReport } from "./report";

const ANALYSIS_PROVIDER: ToolProviderInfo = { kind: "analysis", id: "analysis", name: "Analysis" };

/** Document table or sheet coverage read by one `run_analysis` call (#3977). */
export interface AnalysisCodeRead {
  documentId: string;
  contentHash: string;
  /** Sheet name (`""` for CSV / single unnamed sheet), or null for a table inside a prose Document. */
  sheet: string | null;
  /** Non-empty visible sheet names of the workbook (`[""]` for CSV), or null for a prose table. */
  requiredSheets: readonly string[] | null;
  /** True only when the whole sheet ran cleanly without range bounds, cut rows, unread sheets, or unknown unread parts. */
  wholeSheet: boolean;
}

export interface AnalysisToolOptions {
  runtime: AnalysisRuntime;
  /**
   * A Passage the model was given, by its id ("P3"), and the Units of the Document version it is
   * of; or why its rows can't be read here.
   */
  passage(id: string): { source: CitationSource; units: UnitText[] } | { problem: string } | null;
  /** A number a Passage gives, its value confirmed by its digits in the quote; or why it can't be. */
  number(given: unknown): { input: FigureInput } | { problem: string };
  /** Records a figure the Analysis gave as one of the Answer's calculated figures: its marker. */
  figure(figure: CalculatedFigure): number;
  /** The Answer's language, which its figures are shown in. */
  language: Language;
  now(): Date;
  /** An Analysis ran, for its Tool call: the record the Answer keeps. */
  ran(toolCallId: string, analysis: AnswerAnalysis): void;
  /** Numbers its runs and their results, shared with `run_code` in the same Answer. */
  recorder?: AnalysisRecorder;
  /** What a run's report says of the numbers its code writes, where none can be an input. */
  numbersWritten?: string;
  /** Whether run_code can take a range cut here, at this call: then it is run again there. */
  codeOffered?: () => boolean;
  /**
   * One of the Library's own lists as a table, where the code may read them (#2525): "documents",
   * "folders" or "notes"; null for any other name. Absent: no such input is offered.
   */
  library?(list: string): LibraryList | null;
  /** The Library's lists a run read, told with the run. */
  readLibrary?(analysis: AnswerAnalysis, lists: readonly string[]): void;
  /** Document table/sheet coverage read by this run (#3977). */
  readCode?(analysis: AnswerAnalysis, reads: readonly AnalysisCodeRead[]): void;
  /**
   * Reads a spreadsheet or CSV Document whole off the main thread when its indexed Units don't
   * cover the requested sheet or rows (#3962).
   */
  wholeFile?(source: CitationSource, signal?: AbortSignal): Promise<WholeTableRead>;
  /** What parts of `documentId` weren't read when indexed, if known (#3962). */
  unreadParts?(documentId: string): { parts: UnreadParts | null; unknown: boolean } | null;
  /** Called as the runtime moves between starting Python and executing code (#4213). */
  onPhase?(phase: "starting" | "running"): void;
}

const LIBRARY_INPUT = ` An input can also be one of the lists IncarnaMind keeps of the User's Library, as this check may see it, which no Passage states: {"name": "files", "library": "documents"} (one row for each Document: name, kind, folder, folder_path; kind is one of ${Object.keys(DOCUMENT_KINDS).join(", ")}), {"name": "folders", "library": "folders"} (one row for each Folder: name, inside, path, documents) or {"name": "notes", "library": "notes"} (one row for each other note: name, folder, folder_path). folder is the Folder's own name, and a path is its place from the top, as "Clients / Acme / Contracts", which tells two Folders of one name apart. The code reads each by the name you gave it, as inputs["files"], a DataFrame with those columns. Their rows stay on the User's computer and are never shown to you: count or look up in the code what you need and give each number with result(name, value), its name a plain text written in the code. Only those numbers come back from such a run: nothing the code prints, no table, no label worked out from the rows, and of an error only its line.`;

/** Whether `text` stands in `code` as a quoted text of its own, so the model wrote it itself. */
export const writtenIn = (code: string, text: string): boolean =>
  text !== "" && [`"${text}"`, `'${text}'`].some((quoted) => code.includes(quoted));

/**
 * What the model is told of a run that read the Library's lists (#2525): the numbers its code
 * gave, each under a name only where the code writes that name out, and how the run ended. The
 * lists themselves (names, Folders) stay on this computer, so nothing the code printed or
 * worked out as text is here, and no word of an error's message, which can quote a cell.
 */
function libraryRunReport(
  analysis: AnswerAnalysis,
  lists: readonly string[],
  notes: readonly string[] = [],
): string {
  const { output, end, code } = analysis;
  const lines = [
    analysis.number > 0 ? `Analysis ${analysis.number}` : "Analysis",
    "Inputs:",
    ...lists.map((each) => `- ${each}`),
    ...notes,
  ];
  if (end.kind !== "done") {
    const at = end.kind === "error" && end.line !== null ? ` on line ${end.line}` : "";
    lines.push(
      end.kind === "unavailable" && end.reason === "starting"
        ? "Python is still starting on this computer. Try again in a moment."
        : end.kind === "unavailable" && end.reason === "busy"
          ? "Python was busy with other analyses on this computer. Try again in a moment."
          : `The run did not finish (${end.kind}${at}), so it gave no number. An error's message isn't shown, because it can quote the lists.`,
    );
    return lines.join("\n");
  }
  const numbers = output.results.flatMap((each) => (each.kind === "figure" ? [each] : []));
  if (numbers.length === 0) {
    lines.push("The code gave no number: give each with result(name, value).");
    return lines.join("\n");
  }
  lines.push(
    "Numbers:",
    ...numbers.map(
      (each, at) =>
        `- ${writtenIn(code, each.name) ? each.name : `result ${at + 1}`}: ${each.value}`,
    ),
  );
  return lines.join("\n");
}

const fields = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

interface WorkbookSheetEntry {
  name: string;
  empty?: true;
}

interface WorkbookRunMeta {
  documentId: string;
  documentName: string;
  sheets: readonly WorkbookSheetEntry[];
  sheetRead: string | null;
  unread: UnreadParts | null;
  unknown: boolean;
  atWholeLimit: boolean;
  ranged: boolean;
}

type Read =
  | {
      ok: true;
      job: AnalysisInput;
      /** What the Answer keeps of it; null for a list of the Library, which is no Document's. */
      record: Omit<AnalysisRangeInput, "sha256"> | Omit<AnalysisFigureInput, "sha256"> | null;
      library?: string;
      /** Workbook sheet list and unread status for per-run coverage notes in `analysisReport` (#3962). */
      workbook?: WorkbookRunMeta;
    }
  | { ok: false; problem: string };

type ReadInput = Extract<Read, { ok: true }>;

/**
 * Two inputs that read the same cells of one sheet or Document table. Every Passage of a sheet
 * or a table reads the whole of it, so a model that gives each Passage it found as an input, then
 * joins them, counts each row as often (#2346): such inputs are refused before anything runs.
 */
function readTwice(reads: readonly ReadInput[]): string | null {
  const ranges = reads.flatMap((read) =>
    read.job.kind === "table" && read.record?.kind === "range"
      ? [{ job: read.job, citation: read.record.citation, table: read.record.table?.number }]
      : [],
  );
  const rowsOf = (job: (typeof ranges)[number]["job"]) =>
    job.rowNumbers ?? job.rows.map((_, index) => job.firstRow + index);
  for (const [at, first] of ranges.entries()) {
    const rows = new Set(rowsOf(first.job));
    for (const second of ranges.slice(at + 1)) {
      const sameSheet =
        first.citation.documentId === second.citation.documentId &&
        sheetOf(first.citation) === sheetOf(second.citation) &&
        first.table === second.table;
      if (!sameSheet) continue;
      const sharesRows = rowsOf(second.job).some((row) => rows.has(row));
      const sharesColumns = second.job.columns.some((column) => first.job.columns.includes(column));
      if (!sharesRows || !sharesColumns) continue;
      const sheet = sheetOf(first.citation);
      return `"${first.job.name}" and "${second.job.name}" read the same rows of ${sheet ? `the sheet "${sheet}" in ` : ""}"${first.citation.documentName}", so joined they would count each row twice. ${first.table === undefined ? "Every Passage of a sheet reads the whole sheet: give the sheet once" : `Every Passage of table ${first.table} reads the whole table: give it once`}, as one input, and pick its rows in the code`;
    }
  }
  return null;
}

/** What the model reads once an Answer has run as many Analyses as it may. */
export const analysesAtTheLimit = () =>
  `You have run ${MAX_ANALYSES_PER_ANSWER} analyses for this Question, as many as one Answer may: answer now with their results.`;

const sheetOf = (citation: Citation): string | null =>
  citation.location?.kind === "rows" ? citation.location.sheet : null;

const MAX_REPORTED_SHEETS = 40;

function sheetListText(names: readonly string[]): string {
  const shown = names.slice(0, MAX_REPORTED_SHEETS).map((each) => `"${each}"`);
  const left = names.length - shown.length;
  return `${shown.join(", ")}${left > 0 ? `, …and ${left} more` : ""}`;
}

function sheetEntriesText(entries: readonly WorkbookSheetEntry[]): string {
  const shown = entries
    .slice(0, MAX_REPORTED_SHEETS)
    .map((each) => (each.empty ? `"${each.name}" (empty)` : `"${each.name}"`));
  const left = entries.length - shown.length;
  return `${shown.join(", ")}${left > 0 ? `, …and ${left} more` : ""}`;
}

/** One sheet list for both indexed and whole-file paths, including empty sheets (#3962). */
function indexedSheetList(
  units: readonly UnitText[],
  sheets: readonly (string | null)[],
  parts: UnreadParts | null,
): WorkbookSheetEntry[] {
  const stored = units[0]?.label?.workbook?.sheets;
  if (stored && stored.length > 0) return stored;
  return [
    ...sheets.flatMap((each) => (each ? [{ name: each }] : [])),
    ...(parts?.sheetsNotRead ?? []).map((name) => ({ name })),
  ];
}

function workbookNote(
  documentName: string,
  visibleSheets: readonly WorkbookSheetEntry[],
  sheetsRead: readonly string[],
  unread: UnreadParts | null,
  unknown = false,
  atWholeLimit = false,
): string | null {
  const parts: string[] = [];
  if (visibleSheets.length > 1) {
    parts.push(
      `Workbook "${documentName}" sheets (${visibleSheets.length}): ${sheetEntriesText(visibleSheets)}.`,
    );
    if (sheetsRead.length > 0) {
      const readSet = new Set(sheetsRead);
      const outside = visibleSheets.filter((each) => !readSet.has(each.name));
      if (outside.length > 0) {
        const readNames = sheetListText(sheetsRead);
        parts.push(
          `This run read ${sheetsRead.length === 1 ? "sheet" : "sheets"} ${readNames} only; not in this run: ${sheetEntriesText(outside)}.`,
        );
      }
    }
  }
  const notRead = notReadLineOfParts(unread, unknown, { atWholeLimit, includeHidden: true });
  if (notRead) parts.push(notRead);
  return parts.length > 0 ? parts.join(" ") : null;
}

/**
 * A range of a sheet as an Analysis reads it: the job's table, its rows numbered as the sheet
 * numbers them, and the record the Answer keeps, cited to its rows under `source`'s Passage,
 * quoting the headings. `units` are those its rows were read from.
 */
export function rangeInput(
  name: string,
  source: CitationSource,
  units: readonly UnitText[],
  named: string | null,
  read: ReadRange,
  wholeSheet?: Pick<WholeTableSheet, "struckRows" | "hiddenRows" | "headerQuote">,
): { job: Extract<AnalysisInput, { kind: "table" }>; record: Omit<AnalysisRangeInput, "sha256"> } {
  const heading = units.find(
    (unit) =>
      unit.kind === "rows" &&
      (unit.label?.sheet ?? null) === named &&
      unit.label?.rows?.includes(read.headingRow),
  );
  const headingLine = heading?.label?.rows?.indexOf(read.headingRow) ?? -1;
  const lastRow = read.rowNumbers.at(-1) ?? read.headingRow;
  const readPages = units.flatMap((unit) =>
    unit.kind === "rows" &&
    (unit.label?.sheet ?? null) === named &&
    unit.page !== null &&
    unit.label?.rows?.some((row) => row >= read.headingRow && row <= lastRow)
      ? [unit.page]
      : [],
  );
  const sourceOnSheet =
    named === null ||
    units.some(
      (unit) =>
        unit.kind === "rows" &&
        unit.page !== null &&
        unit.page === source.pageFrom &&
        (unit.label?.sheet ?? null) === named,
    );
  const pageFrom =
    heading?.page ??
    (readPages.length > 0 ? Math.min(...readPages) : sourceOnSheet ? source.pageFrom : null);
  const pageTo =
    pageFrom === null
      ? null
      : readPages.length > 0
        ? Math.max(pageFrom, ...readPages)
        : Math.max(pageFrom, source.pageTo ?? pageFrom);
  const citation: Citation = {
    passageId: source.passageId,
    documentId: source.documentId,
    documentName: source.documentName,
    contentHash: source.contentHash,
    pageFrom,
    pageTo,
    location: {
      kind: "rows",
      sheet: named,
      from: read.headingRow,
      to: lastRow,
    },
    quote:
      heading?.text.split("\n")[headingLine] ??
      (wholeSheet?.headerQuote
        ? wholeSheet.headerQuote
        : sourceOnSheet
          ? source.text
          : read.columns.join("\t") || named || source.documentName),
    check: "found",
    checkReason: null,
  };
  // A sum over a sheet that keeps an earlier version of its rows counted both (#1979); a paid
  // invoice struck through in a tracker is still one to count. The code reads every row, told
  // which ones the file sets aside.
  const struckSet = wholeSheet ? new Set(wholeSheet.struckRows) : null;
  const hiddenSet = wholeSheet ? new Set(wholeSheet.hiddenRows) : null;
  const setAsideHow = wholeSheet ? null : setAsideRowsOf(units);
  const setAside = {
    struck: read.rowNumbers.filter((row) =>
      struckSet ? struckSet.has(row) : setAsideHow?.(named, row)?.includes("strikes"),
    ),
    hidden: read.rowNumbers.filter((row) =>
      hiddenSet ? hiddenSet.has(row) : setAsideHow?.(named, row)?.includes("hides"),
    ),
  };
  const record: Omit<AnalysisRangeInput, "sha256"> = {
    kind: "range",
    name,
    citation,
    range: read.range,
    rows: read.rows.length,
    columns: read.columns.length,
    rowCount: read.rowCount,
    cut: read.cut,
    ...(setAside.struck.length + setAside.hidden.length > 0 && { setAside }),
  };
  return {
    job: {
      kind: "table",
      name,
      columns: read.columns,
      rows: read.rows,
      firstRow: read.rowNumbers[0] ?? 2,
      rowNumbers: read.rowNumbers,
    },
    record,
  };
}

export function analysisTool(options: AnalysisToolOptions): Tool {
  const recorder = options.recorder ?? createAnalysisRecorder(options);

  const readRangeInput = async (
    name: string,
    given: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Read> => {
    const passageId = text(given.passage);
    const found = options.passage(passageId);
    if (!found)
      return { ok: false, problem: `${passageId || "passage"} isn't a Passage you were given` };
    if ("problem" in found) return { ok: false, problem: found.problem };
    const { source, units } = found;
    const parsed = parseRange(text(given.range) || undefined);
    if (!parsed.ok) return { ok: false, problem: parsed.problem };
    const ranged = !(
      parsed.bounds.firstRow === 1 &&
      parsed.bounds.lastRow === null &&
      parsed.bounds.firstColumn === 0 &&
      parsed.bounds.lastColumn === null
    );
    const sheets = sheetsOf(units);
    const isTableFile = source.documentKind === "xlsx" || source.documentKind === "csv";
    if (sheets.length === 0 && !isTableFile) return documentTableInput(name, given, source, units);
    const own = units.find(
      (unit) => unit.kind === "rows" && unit.page !== null && unit.page === source.pageFrom,
    );
    const sheet = parsed.sheet ?? text(given.sheet) ?? null;
    const named = sheet || (own?.label?.sheet ?? null);
    const unreadInfo = options.unreadParts?.(source.documentId) ?? null;
    const parts = unreadInfo?.parts ?? null;
    const unreadUnknown = unreadInfo?.unknown ?? false;

    if (named !== null && parts?.hiddenSheets.includes(named)) {
      return {
        ok: false,
        problem: `"${source.documentName}" has a hidden sheet "${named}", which isn't read unless the User turns on reading hidden sheets`,
      };
    }

    const sheetCutInIndex =
      parts?.rowsCut.some((each) => (named === null ? each.sheet === "" : each.sheet === named)) ??
      false;
    const sheetUnreadInIndex = named !== null && (parts?.sheetsNotRead.includes(named) ?? false);
    const inIndexedUnits = sheets.includes(named);

    const readFromWhole = async (): Promise<Read | null> => {
      if (!isTableFile || !options.wholeFile) return null;
      const whole = await options.wholeFile(source, signal);
      if (!whole.ok) {
        return {
          ok: false,
          problem: `couldn't read "${source.documentName}" whole: ${whole.message}`,
        };
      }
      const { file } = whole;
      if (named !== null && file.hiddenSheets.includes(named)) {
        return {
          ok: false,
          problem: `"${source.documentName}" has a hidden sheet "${named}", which isn't read unless the User turns on reading hidden sheets`,
        };
      }
      if (named !== null && file.sheetsNotRead.includes(named)) {
        return {
          ok: false,
          problem: `sheet "${named}" in "${source.documentName}" starts past the whole-file limit (${WHOLE_TABLE_LIMITS.rows.toLocaleString("en")} rows / ${WHOLE_TABLE_LIMITS.cells.toLocaleString("en")} cells), so it couldn't be read`,
        };
      }
      const target = file.sheets.find((each) => each.name === named);
      if (!target) {
        const available = file.sheets.flatMap((each) => (each.name ? [each.name] : []));
        const hiddenNote =
          file.hiddenSheets.length > 0 ? ` (hidden: ${sheetListText(file.hiddenSheets)})` : "";
        return {
          ok: false,
          problem: `${source.documentName} has no sheet "${named}"; its sheets are ${sheetListText(available)}${hiddenNote}`,
        };
      }
      const rows = wholeSheetRows(target);
      const read = readRange(rows, parsed.bounds, WHOLE_TABLE_LIMITS, target.cut, named !== null);
      if (!read || read.rows.length === 0) {
        return {
          ok: false,
          problem: `the range has no rows under its headings in ${source.documentName}`,
        };
      }
      const visibleSheets: WorkbookSheetEntry[] = [
        ...file.sheets.flatMap((each) =>
          each.name
            ? [
                {
                  name: each.name,
                  ...(each.rows.length === 0 && !each.cut ? { empty: true as const } : {}),
                },
              ]
            : [],
        ),
        ...file.sheetsNotRead.map((name) => ({ name })),
      ];
      const remainingUnread: UnreadParts | null =
        file.hiddenSheets.length > 0 ||
        file.rowsCut.length > 0 ||
        file.sheetsNotRead.length > 0 ||
        file.damagedSheets !== undefined
          ? {
              hiddenSheets: file.hiddenSheets,
              rowsCut: file.rowsCut,
              sheetsNotRead: file.sheetsNotRead,
              ...(file.damagedSheets && { damagedSheets: file.damagedSheets }),
            }
          : null;
      return {
        ok: true,
        ...rangeInput(name, source, units, named, read, target),
        workbook: {
          documentId: source.documentId,
          documentName: source.documentName,
          sheets: visibleSheets,
          sheetRead: named,
          unread: remainingUnread,
          unknown: false,
          atWholeLimit: true,
          ranged,
        },
      };
    };

    if (
      sheetCutInIndex ||
      sheetUnreadInIndex ||
      unreadUnknown ||
      !inIndexedUnits ||
      sheets.length === 0
    ) {
      const fromWhole = await readFromWhole();
      if (fromWhole) return fromWhole;
    }

    if (!inIndexedUnits) {
      if (sheetUnreadInIndex) {
        return {
          ok: false,
          problem: `sheet "${named}" in "${source.documentName}" wasn't read for search, and the whole file isn't available to read here`,
        };
      }
      const visibleIndexed = sheets.flatMap((each) => (each ? [each] : []));
      const unreadSuffix =
        parts && parts.sheetsNotRead.length > 0
          ? `; unread sheets: ${sheetListText(parts.sheetsNotRead)}`
          : "";
      const hiddenSuffix =
        parts && parts.hiddenSheets.length > 0
          ? `; hidden sheets: ${sheetListText(parts.hiddenSheets)}`
          : "";
      const damagedSuffix = parts?.damagedSheets
        ? `; sheets that couldn't be read whole, the file may be damaged: ${sheetListText(parts.damagedSheets)}`
        : "";
      return {
        ok: false,
        problem: `${source.documentName} has no sheet "${named}"; its sheets are ${sheetListText(visibleIndexed)}${unreadSuffix}${hiddenSuffix}${damagedSuffix}`,
      };
    }

    const rows = sheetRows(units, named);
    const read = readRange(rows, parsed.bounds, undefined, sheetCutInIndex, named !== null);
    if (read?.cut && isTableFile && options.wholeFile) {
      const fromWhole = await readFromWhole();
      if (fromWhole) return fromWhole;
    }
    if (!read || read.rows.length === 0) {
      return {
        ok: false,
        problem: `the range has no rows under its headings in ${source.documentName}`,
      };
    }
    const visibleSheets = indexedSheetList(units, sheets, parts);
    const remainingParts =
      parts &&
      (parts.hiddenSheets.length > 0 ||
        parts.sheetsNotRead.length > 0 ||
        parts.rowsCut.length > 0 ||
        parts.damagedSheets !== undefined)
        ? parts
        : null;
    return {
      ok: true,
      ...rangeInput(name, source, units, named, read),
      workbook: {
        documentId: source.documentId,
        documentName: source.documentName,
        sheets: visibleSheets,
        sheetRead: named,
        unread: remainingParts,
        unknown: unreadUnknown,
        atWholeLimit: false,
        ranged,
      },
    };
  };

  const readInput = async (given: unknown, signal?: AbortSignal): Promise<Read> => {
    const input = fields(given);
    const name = text(input.name);
    if (!NAME.test(name)) {
      return { ok: false, problem: `give each input a name the code reads it by, such as "sales"` };
    }
    const lead = (read: Read): Read =>
      read.ok ? read : { ok: false, problem: `${name}: ${read.problem}` };
    if (options.library && input.library !== undefined) {
      const list = text(input.library);
      const table = options.library(list);
      if (!table) {
        return lead({
          ok: false,
          problem: 'the Library\'s lists are "documents", "folders" and "notes"',
        });
      }
      return {
        ok: true,
        job: { kind: "table", name, columns: table.columns, rows: table.rows, firstRow: 2 },
        record: null,
        library: list,
      };
    }
    if (input.value === undefined && input.number === undefined && input.passage !== undefined) {
      return lead(await readRangeInput(name, input, signal));
    }
    const read = options.number(input);
    if ("problem" in read) return lead({ ok: false, problem: read.problem });
    const value = read.input.number.value;
    return {
      ok: true,
      job: { kind: "number", name, value },
      record: { kind: "figure", name, input: read.input },
    };
  };

  return {
    name: ANALYSIS_TOOLS.run,
    provider: ANALYSIS_PROVIDER,
    providerTool: ANALYSIS_TOOLS.run,
    description: `Run Python over sheets, CSV files and the tables of PDF, Word and PowerPoint files you found, to work out totals, groups, changes, tables, statistics and models. Give title, inputs and code. An input is a range, {"name": "sales", "passage": "P3", "range": "A1:F1240"} (range optional: the whole sheet, its first row the headings; every Passage of a sheet reads the whole sheet, so give each sheet once; it holds the rows the file strikes through or hides too, which the result names: drop such rows by their numbers where they are an earlier version of rows the sheet shows plainly), a table a Passage of a PDF, Word file or deck shows, {"name": "costs", "passage": "P5"} (the whole table, over every page it runs to, its headings row 1; add "table": 2 where the Passage shows more than one), or a number a Passage gives, {"name": "rate", "citation": 1, "value": 0.05}: citation is the marker of a cite record whose quote has it, and value is the number the code reads, as a plain number: the quote's own digits, moved by a power of ten only where you mean another scale or unit (5% as 0.05). IncarnaMind checks that its digits are in the quote; what it measures is yours to say. The code has pd (pandas) and np (numpy) imported, can import scipy, statsmodels, sklearn and matplotlib, and reads inputs["sales"] (a DataFrame whose index is each row's number in the sheet, named row) and inputs["rate"] (a number). Give each sum, mean, min, max or count of an input's column with figure(name, df["Revenue"], "sum", label, unit), after any filtering: IncarnaMind works it out again from the cells. A number of rows is the count of a column every row fills: figure("orders", df["order_id"], "count", "Orders"). Give any other figure or table with result(name, value, label, unit), each a number or a table (for the best month, give its number and name it in the label). Every figure worked out from an input's rows (a coefficient, a forecast, a p-value, a share) passes those rows as of=, the DataFrame after any filtering, so its Citation leads to them: result("slope", fit.params["Price"], "Slope", of=df); one worked out from several inputs passes their names, only those it used: of=["jan", "feb"]. For a percent figure, give a fraction: result("growth", 0.081, "Growth", "%") shows 8.1%. step(label, df) records each step that changes the rows, chart(kind, df, x, y, title) draws a bar, line, pie or scatter chart, and a plot drawn with matplotlib.pyplot comes back as a picture (its text in Latin letters or common Chinese characters). The result says each figure's marker [=n], each table's [=table n], each chart's [=chart n] and each picture's [=picture n].${options.library ? LIBRARY_INPUT : ""}`,
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: 'What it works out: "Revenue by region, 2025".' },
        inputs: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              passage: { type: "string" },
              range: { type: "string" },
              sheet: { type: "string" },
              table: { type: "number" },
              ...(options.library && { library: { type: "string" } }),
              citation: { type: "number" },
              location: { type: "string" },
              quote: { type: "string" },
              value: { type: "number" },
            },
            required: ["name"],
          },
        },
        code: {
          type: "string",
          description:
            "Python 3 with pandas and numpy; scipy, statsmodels, sklearn and matplotlib can be imported.",
        },
      },
      required: ["title", "inputs", "code"],
    },
    shownInput: ({ title }) => ({ title: text(title) }),
    effects: () => [
      { action: "read", scope: { kind: "documents" } },
      { action: "execute", scope: { kind: "sandbox" } },
    ],
    // What the code prints and gives comes from the User's Documents.
    untrustedResult: true,
    async call(input, { toolCallId, signal }) {
      if (recorder.full()) return analysesAtTheLimit();
      const title = text(input.title) || "Analysis";
      const code = typeof input.code === "string" ? input.code : "";
      if (!code.trim()) return "Give the code to run.";
      const given = Array.isArray(input.inputs) ? input.inputs : [];
      const reads = await Promise.all(given.map((each) => readInput(each, signal)));
      const problems = reads.flatMap((read) => (read.ok ? [] : [read.problem]));
      const names = reads.flatMap((read) => (read.ok ? [read.job.name] : []));
      const twice = names.filter((name, index) => names.indexOf(name) !== index);
      if (twice.length > 0) problems.push(`${twice[0]}: two inputs have this name`);
      const same = readTwice(reads.flatMap((read) => (read.ok ? [read] : [])));
      if (same) problems.push(same);
      if (problems.length > 0) {
        return `Nothing ran. Fix the inputs and run it again:\n- ${problems.join("\n- ")}`;
      }
      const ok = reads.flatMap((read) => (read.ok ? [read] : []));
      const jobs = ok.map((read) => read.job);
      const job = { language: "python" as const, code, inputs: jobs };
      const ran = await recorder.run(
        () => runAnalysis(options.runtime, job, signal, options.onPhase),
        (each) => !isUnrunAnalysisWait(each.result.end),
      );
      if (!ran) return analysesAtTheLimit();
      const { number, value: run } = ran;
      const output = run.result.end.kind === "unavailable" ? noAnalysisOutput() : run.result.output;
      const usable = run.result.end.kind === "done";
      const marked = usable ? recorder.mark(number, output, jobs) : { markers: noMarkers() };
      const inputHashes = new Map(run.inputs.map((each) => [each.name, each.sha256]));
      const analysis: AnswerAnalysis = {
        number,
        title,
        language: "python",
        code,
        inputs: ok.flatMap(({ record, job }) =>
          record ? [{ ...record, sha256: inputHashes.get(job.name) ?? "" }] : [],
        ),
        versions: run.versions,
        codeSha256: run.code,
        outputSha256: run.output,
        end: run.result.end,
        output,
        ms: run.result.ms,
        ranAt: options.now().toISOString(),
        ...marked,
      };
      options.readLibrary?.(
        analysis,
        ok.flatMap((read) => (read.library ? [read.library] : [])),
      );
      if (options.readCode) {
        options.readCode(
          analysis,
          ok.flatMap((read): AnalysisCodeRead[] => {
            if (read.record?.kind !== "range") return [];
            const { documentId, contentHash } = read.record.citation;
            if (!read.workbook) {
              return [
                { documentId, contentHash, sheet: null, requiredSheets: null, wholeSheet: false },
              ];
            }
            const sheetKey = read.workbook.sheetRead ?? "";
            const requiredSheets = requiredSheetsOf(read.workbook.sheets, read.workbook.unread);
            const sheetRowsCut = read.record.cut || sheetRowsUnread(read.workbook.unread, sheetKey);
            const wholeSheet =
              usable &&
              !read.workbook.ranged &&
              !sheetRowsCut &&
              !read.workbook.unknown &&
              (read.workbook.unread?.sheetsNotRead.length ?? 0) === 0 &&
              requiredSheets.length > 0;
            return [{ documentId, contentHash, sheet: sheetKey, requiredSheets, wholeSheet }];
          }),
        );
      }
      options.ran(toolCallId, analysis);
      const lists = ok.flatMap(({ library, job }) =>
        library && job.kind === "table"
          ? [
              `inputs["${job.name}"]: the Library's ${library} (${job.columns.join(", ")}), its rows never shown`,
            ]
          : [],
      );
      const byWorkbook = new Map<string, { meta: WorkbookRunMeta; sheetsRead: string[] }>();
      for (const read of ok) {
        if (!read.workbook) continue;
        const { documentId, sheetRead } = read.workbook;
        const existing = byWorkbook.get(documentId);
        if (!existing) {
          byWorkbook.set(documentId, {
            meta: read.workbook,
            sheetsRead: sheetRead ? [sheetRead] : [],
          });
        } else {
          if (read.workbook.atWholeLimit && !existing.meta.atWholeLimit) {
            existing.meta = read.workbook;
          }
          if (sheetRead && !existing.sheetsRead.includes(sheetRead)) {
            existing.sheetsRead.push(sheetRead);
          }
        }
      }
      const workbookNotes = [...byWorkbook.values()].flatMap(({ meta, sheetsRead }) => {
        const text = workbookNote(
          meta.documentName,
          meta.sheets,
          sheetsRead,
          meta.unread,
          meta.unknown,
          meta.atWholeLimit,
        );
        return text ? [text] : [];
      });
      return lists.length > 0
        ? libraryRunReport(analysis, lists, workbookNotes)
        : analysisReport(analysis, options, workbookNotes);
    },
  };
}
