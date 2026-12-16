/**
 * Analyses (ADR-0023): the job an `AnalysisRuntime` runs, what a run comes
 * to, and the limits what it gives is cut to. What comes back from the
 * sandbox was made by code a model wrote, so it is read here, field by field,
 * and cut to the limits again before anything else uses it.
 *
 * Pure: the core, the main process and the tests share it.
 */
import { CHART_KINDS, type ChartKind, MAX_CHART_VALUES } from "./charts";
import type { MessageKey } from "./i18n";

/**
 * The languages an Analysis is written in: Python, in Pyodide or in the OS sandbox, and bash in
 * the OS sandbox only (`run_code`, ADR-0025); JavaScript on QuickJS later (ADR-0023).
 */
export type AnalysisLanguage = "python" | "bash";

/** A cell of a table an Analysis reads or gives: what its sheet stores, null where it is empty. */
export type AnalysisCell = string | number | boolean | null;

/** What an Analysis reads, under the name its code reads it by: `inputs["sales"]`. */
export type AnalysisInput =
  | {
      kind: "table";
      name: string;
      /** Each column's heading, in order. */
      columns: readonly string[];
      rows: readonly (readonly AnalysisCell[])[];
      /** The row number of `rows[0]` in its sheet, which reports of cells count from. */
      firstRow: number;
      /** Each row's own number in its sheet, where they don't all follow on from `firstRow`. */
      rowNumbers?: readonly number[];
      /** Its cells were read from a scan's picture (#448): a figure of them isn't worked out again. */
      readFromScan?: true;
    }
  | { kind: "number"; name: string; value: number };

export interface AnalysisJob {
  language: AnalysisLanguage;
  code: string;
  inputs: readonly AnalysisInput[];
  /** How long it may run, in ms; `ANALYSIS_TIME_LIMIT_MS` when absent. */
  timeLimitMs?: number;
}

/** How long a job runs before it is stopped, unless it says. */
export const ANALYSIS_TIME_LIMIT_MS = 60_000;

/**
 * What a run gives is cut to these: the rows and columns of each table, how
 * many tables, figures and charts, and the characters printed. The rest keep
 * what the code reports bounded however it was written.
 */
export const ANALYSIS_LIMITS = {
  rows: 200,
  columns: 30,
  tables: 20,
  figures: 100,
  charts: 5,
  chartRows: MAX_CHART_VALUES,
  pictures: 5,
  /** A picture's PNG, and its longest side in pixels: what a Note keeps of a pasted picture. */
  pictureBytes: 1_500_000,
  pictureEdge: 1600,
  /** The runs of consecutive rows a figure's rows are kept as: rows scattered wider aren't traced. */
  figureRowRuns: 2000,
  printed: 20_000,
  steps: 100,
  merges: 50,
  notNumbers: 50,
  literals: 200,
  /** Of each column's cells that are not numbers, how many are listed. */
  cellsListed: 20,
  labelCharacters: 200,
  cellCharacters: 300,
  errorCharacters: 4000,
} as const;

/** What comes back of out/ in `run_code` (ADR-0025): this many files, of at most this many bytes each. */
export const OUT_FILES = { count: 20, bytes: 5 * 1024 * 1024 } as const;

/** A table a run gave, cut to the limits. */
export interface AnalysisTable {
  columns: string[];
  rows: AnalysisCell[][];
  /** How many rows and columns it had: more than kept when it was cut. */
  rowCount: number;
  columnCount: number;
}

/** How `figure()` works a figure out from its column, which the app does again from the cells. */
export const FIGURE_HOW = ["sum", "mean", "min", "max", "count"] as const;
export type FigureHow = (typeof FIGURE_HOW)[number];

/** The words for each way a figure is worked out, in English and Chinese: a sum may be called a total. */
export const AGGREGATE_WORDS: Record<FigureHow, readonly string[]> = {
  sum: ["total", "sum", "合计", "总计", "总额"],
  mean: ["average", "mean", "平均", "均值"],
  min: ["lowest", "minimum", "smallest", "最低", "最小"],
  max: ["highest", "maximum", "largest", "最高", "最大"],
  count: ["number", "count", "数量", "个数"],
};

/**
 * The rows of an input a figure was worked out from (#2346): `figure(name,
 * column, how)`'s one column, or the rows and columns `result(..., of=)` names,
 * such as those a model was fitted on.
 */
export interface AnalysisFigureRows {
  /** The input, by the name the code reads it by. */
  input: string;
  /** The headings of the columns it used. */
  columns: string[];
  /** Its rows' numbers in the sheet, as runs of consecutive rows in order: [[2, 9], [11, 41]]. */
  rows: [number, number][];
  /** How many rows. */
  count: number;
  /** `figure()`'s; null for `result(..., of=)`, which the app doesn't work out again. */
  how: FigureHow | null;
}

/** A result the code gave with `result(name, value, label, unit)` or `figure(...)`: a figure or a table. */
export type AnalysisValue =
  | {
      kind: "figure";
      name: string;
      label: string;
      unit: string | null;
      value: number;
      /** The rows it was worked out from; absent when the code didn't name them. */
      of?: AnalysisFigureRows;
    }
  | { kind: "table"; name: string; label: string; unit: string | null; table: AnalysisTable };

/** What IncarnaMind's own arithmetic made of a `figure()` figure, from the cells it read (ADR-0025). */
export type AnalysisRecalculation =
  | { kind: "same"; value: number }
  | { kind: "differs"; value: number }
  | { kind: "unchecked"; reason: string };

/** Which of an Analysis's tables: a result's, by its name, or the table a chart draws, by its place. */
export type AnalysisTableKey = { result: string } | { chart: number };

/**
 * The one way a column of an Analysis's table is worked out again (#2378): `how` of the input's
 * `value` column over the input rows whose `key` column holds the row's label. A count counts the
 * rows themselves, so its `value` is its `key`.
 */
export interface AnalysisColumnRule {
  input: string;
  key: string;
  value: string;
  how: FigureHow;
}

/** What IncarnaMind made of one column of an Analysis's table when the Analysis ran. */
export interface AnalysisColumnCheck {
  /** Its place among the table's columns, from 0. */
  column: number;
  /** The one rule that reproduces every cell of it; null when none does, or more than one does. */
  rule: AnalysisColumnRule | null;
  /** How many of the input's rows the rule worked the column out from; 0 without one. */
  rows: number;
}

export interface AnalysisTableCheck {
  table: AnalysisTableKey;
  columns: AnalysisColumnCheck[];
}

/** A plot matplotlib drew, as a PNG (#2346). */
export interface AnalysisPicture {
  /** Its title, or its first chart's; "" when it has none. */
  title: string;
  /** The PNG, in base64. */
  png: string;
  /** In pixels. */
  width: number;
  height: number;
}

/** A step the code recorded with `step(label, data)`, and the rows and columns after it. */
export interface AnalysisStep {
  label: string;
  rows: number;
  columns: number;
}

/** A chart the code drew with `chart(kind, data, x, y, title)`: the column along its axis and those drawn. */
export interface AnalysisChart {
  kind: ChartKind;
  title: string;
  x: string;
  y: string[];
  table: AnalysisTable;
}

/** A merge in the code: how many rows of each side found a match. Null counts: they couldn't be counted. */
export interface AnalysisMerge {
  /** The code's line that merged. */
  line: number | null;
  how: string;
  leftRows: number;
  rightRows: number;
  /** Rows the merge gave. */
  rows: number;
  /** Rows of an outer merge on the same keys that both sides had. */
  matched: number | null;
  /** Rows of one side that matched none of the other's. */
  leftOnly: number | null;
  rightOnly: number | null;
}

/** Cells of an input's column of numbers that are not numbers: read as missing. */
export interface AnalysisNotNumbers {
  input: string;
  column: string;
  count: number;
  /** The first of them: the row in the sheet, and what the cell holds ("" when it is empty). */
  cells: { row: number; value: string }[];
}

/** A number written in the code, which a calculation should take from an input instead. */
export interface AnalysisLiteral {
  value: number;
  line: number;
  /** As written: "1_000", "-0.2". */
  text: string;
}

/** How many of each were left out to stay within the limits, and whether what was printed was cut. */
export interface AnalysisCut {
  figures: number;
  tables: number;
  charts: number;
  pictures: number;
  /** Plots left out for their characters past the titles `withoutGlyphs` lists; absent before #2346. */
  withoutGlyphs?: number;
  steps: number;
  merges: number;
  notNumbers: number;
  literals: number;
  printed: boolean;
}

/** What a run gave, in the order the code gave it: also when it ended in an error. */
export interface AnalysisOutput {
  steps: AnalysisStep[];
  results: AnalysisValue[];
  charts: AnalysisChart[];
  /** Absent in an Analysis run before pictures came back (#2346). */
  pictures?: AnalysisPicture[];
  /**
   * The titles of plots left out because their text has characters no bundled
   * font draws, such as Japanese, Korean or a Chinese one outside GB2312, which
   * would show as boxes.
   */
  withoutGlyphs?: string[];
  merges: AnalysisMerge[];
  notNumbers: AnalysisNotNumbers[];
  /** Listed before the code ran, so also when it failed. */
  literals: AnalysisLiteral[];
  /** What it printed and its warnings, up to `ANALYSIS_LIMITS.printed` characters. */
  printed: string;
  cut: AnalysisCut;
}

/**
 * Why Analyses can't run on this computer:
 * - "missing": this copy of IncarnaMind has no runtime, or its files are missing;
 * - "start": its sandbox or interpreter couldn't start;
 * - "starting": its interpreter is still starting (the call's wait bound was reached, start keeps going);
 * - "busy": Python was busy with other analyses for the call's whole wait (no code was sent);
 * - "no-sandbox": the app runs with Chromium's sandbox off (`--no-sandbox`), so
 *   nothing would keep the code from the computer;
 * - "python": `run_code`'s Python couldn't be downloaded or start (ADR-0025), so the
 *   assistant runs the Analysis in Pyodide instead.
 */
/** How to turn the sandbox back on, for the distributions that block it. */
export const LINUX_SANDBOX_HELP_URL =
  "https://github.com/IncarnaMind/IncarnaMind/blob/main/docs/linux-sandbox.md";

/**
 * What the User reads where an Analysis would have been, when it couldn't
 * run, and the link that says how to fix it, where there is one.
 */
type UnavailableLine = { text: MessageKey; fix?: { label: MessageKey; url: string } };
export const UNAVAILABLE_LINES = {
  missing: { text: "analysis.unavailable.missing" } as UnavailableLine,
  start: { text: "analysis.unavailable.start" } as UnavailableLine,
  starting: { text: "analysis.unavailable.starting" } as UnavailableLine,
  busy: { text: "analysis.unavailable.busy" } as UnavailableLine,
  python: { text: "analysis.unavailable.python" } as UnavailableLine,
  "no-sandbox": {
    text: "analysis.unavailable.noSandbox",
    fix: { label: "analysis.unavailable.noSandbox.fix", url: LINUX_SANDBOX_HELP_URL },
  } as UnavailableLine,
} as const;
export type AnalysisUnavailableReason = keyof typeof UNAVAILABLE_LINES;

/** How a run ended. */
export type AnalysisEnd =
  | { kind: "done" }
  /** Python's own message, its last lines, and the line of the code it came from. */
  | { kind: "error"; message: string; line: number | null }
  | { kind: "timed-out"; limitMs: number }
  | { kind: "stopped" }
  | { kind: "out-of-memory" }
  /** Stopped because its disk use couldn't be measured, so its folder limit couldn't be held. */
  | { kind: "disk-unmeasured" }
  /** Python or its window stopped under the code, for no reason it gave: the log has the detail. */
  | { kind: "crashed" }
  /**
   * `detail`: technical, in English, for the log. `python`: why `run_code`'s Python couldn't be
   * had, as a model download fails (reason "python").
   */
  | {
      kind: "unavailable";
      reason: AnalysisUnavailableReason;
      detail: string;
      python?: "network" | "integrity" | "storage" | "load";
    };

/** What the User reads of a run that crashed. */
export const CRASHED_LINE: MessageKey = "analysis.crashed";

export interface AnalysisResult {
  end: AnalysisEnd;
  output: AnalysisOutput;
  /** How long the code ran, in ms, starting the runtime left out. */
  ms: number;
}

/** What a runtime runs a language with, recorded with every run. */
export interface AnalysisVersions {
  language: AnalysisLanguage;
  /** The language's own version: "3.14.2". */
  languageVersion: string;
  /** What runs it, and its version: "Pyodide 314.0.7". */
  runtime: string;
  /** Each package it loads, by name: `{ numpy: "2.4.6" }`. */
  packages: Readonly<Record<string, string>>;
  /** SHA-256 of the helper every job runs through (`incarnamind`): its rules are part of the result. */
  helper: string;
  /** The IncarnaMind version that ran it. */
  app: string;
}

export const noAnalysisOutput = (): AnalysisOutput => ({
  steps: [],
  results: [],
  charts: [],
  pictures: [],
  withoutGlyphs: [],
  merges: [],
  notNumbers: [],
  literals: [],
  printed: "",
  cut: {
    figures: 0,
    tables: 0,
    charts: 0,
    pictures: 0,
    steps: 0,
    merges: 0,
    notNumbers: 0,
    literals: 0,
    printed: false,
  },
});

/** A run that ended before any code ran. */
export const endedBefore = (end: AnalysisEnd): AnalysisResult => ({
  end,
  output: noAnalysisOutput(),
  ms: 0,
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const count = (value: unknown): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

function text(value: unknown, limit: number): string {
  if (typeof value !== "string") return "";
  const characters = Array.from(value);
  return characters.length <= limit ? value : `${characters.slice(0, limit - 1).join("")}…`;
}

const lineOf = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;

function cell(value: unknown): AnalysisCell {
  if (typeof value === "string") return text(value, ANALYSIS_LIMITS.cellCharacters);
  if (finite(value) || typeof value === "boolean") return value;
  return null;
}

function listOf<T>(value: unknown, limit: number, read: (item: unknown) => T | null) {
  const items: T[] = [];
  let left = 0;
  for (const item of Array.isArray(value) ? value : []) {
    const found = read(item);
    if (found === null) continue;
    if (items.length < limit) items.push(found);
    else left++;
  }
  return { items, left };
}

function table(value: unknown, rowLimit: number): AnalysisTable | null {
  if (!isRecord(value) || !Array.isArray(value.columns) || !Array.isArray(value.rows)) return null;
  const columns = value.columns
    .slice(0, ANALYSIS_LIMITS.columns)
    .map((heading) => text(heading, ANALYSIS_LIMITS.labelCharacters));
  const rows = value.rows
    .slice(0, rowLimit)
    .map((row) => columns.map((_, index) => (Array.isArray(row) ? cell(row[index]) : null)));
  return {
    columns,
    rows,
    rowCount: Math.max(count(value.rowCount), value.rows.length),
    columnCount: Math.max(count(value.columnCount), value.columns.length),
  };
}

const label = (value: unknown) => text(value, ANALYSIS_LIMITS.labelCharacters);

/** A label, heading or name as the helper cuts it to `ANALYSIS_LIMITS.labelCharacters`. */
export const analysisLabel = (value: string): string => label(value);

const rowNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1;

/** The rows a figure names, as the helper writes them: runs in order, apart; null for anything else. */
export function readFigureRows(raw: unknown): AnalysisFigureRows | null {
  if (!isRecord(raw) || !Array.isArray(raw.columns) || !Array.isArray(raw.rows)) return null;
  const input = label(raw.input);
  const how = raw.how === null ? null : FIGURE_HOW.find((each) => each === raw.how);
  if (!input || how === undefined || raw.rows.length > ANALYSIS_LIMITS.figureRowRuns) return null;
  if (raw.columns.length === 0 || raw.columns.length > ANALYSIS_LIMITS.columns) return null;
  if (!raw.columns.every((heading) => typeof heading === "string")) return null;
  const rows: [number, number][] = [];
  let count = 0;
  for (const run of raw.rows) {
    if (!Array.isArray(run) || run.length !== 2) return null;
    const [from, to] = run;
    if (!rowNumber(from) || !rowNumber(to) || to < from) return null;
    const last = rows.at(-1);
    if (last && from <= last[1] + 1) return null;
    rows.push([from, to]);
    count += to - from + 1;
  }
  if (rows.length === 0 || raw.count !== count) return null;
  return { input, columns: raw.columns.map(label), rows, count, how };
}

/** A table's rows as a set, whatever their order: a chart drawn of the rows sorted holds the same table (#2378). */
export const rowsKey = (rows: readonly (readonly AnalysisCell[])[]): string =>
  JSON.stringify(rows.map((row) => JSON.stringify(row)).sort());

export function readAnalysisTableKey(raw: unknown): AnalysisTableKey | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.result === "string" && raw.result !== "" && raw.chart === undefined)
    return { result: raw.result };
  return typeof raw.chart === "number" &&
    Number.isSafeInteger(raw.chart) &&
    raw.chart >= 0 &&
    raw.result === undefined
    ? { chart: raw.chart }
    : null;
}

export const sameTableKey = (a: AnalysisTableKey, b: AnalysisTableKey): boolean =>
  "result" in a ? "result" in b && a.result === b.result : "chart" in b && a.chart === b.chart;

/** A table as a run gives it, cut to the limits; null for anything else. */
export const readAnalysisTable = (raw: unknown): AnalysisTable | null =>
  table(raw, ANALYSIS_LIMITS.rows);

function readColumnRule(raw: unknown): AnalysisColumnRule | null | undefined {
  if (raw === null) return null;
  if (!isRecord(raw)) return undefined;
  const how = FIGURE_HOW.find((each) => each === raw.how);
  const [input, key, value] = [label(raw.input), label(raw.key), label(raw.value)];
  return how && input && key && value ? { input, key, value, how } : undefined;
}

/** A table's column checks as a Note keeps them; null for anything that isn't one. */
export function readTableCheck(raw: unknown): AnalysisTableCheck | null {
  if (!isRecord(raw) || !Array.isArray(raw.columns)) return null;
  const key = readAnalysisTableKey(raw.table);
  if (!key || raw.columns.length > ANALYSIS_LIMITS.columns) return null;
  const columns: AnalysisColumnCheck[] = [];
  for (const each of raw.columns) {
    if (!isRecord(each)) return null;
    const rule = readColumnRule(each.rule);
    const { column, rows } = each;
    if (rule === undefined || typeof column !== "number" || !Number.isSafeInteger(column))
      return null;
    if (typeof rows !== "number" || !Number.isSafeInteger(rows) || rows < 0) return null;
    columns.push({ column, rule, rows });
  }
  return { table: key, columns };
}

function value(item: unknown): AnalysisValue | null {
  if (!isRecord(item)) return null;
  const named = {
    name: label(item.name),
    label: label(item.label),
    unit: typeof item.unit === "string" ? label(item.unit) : null,
  };
  if (!named.name) return null;
  if (item.kind === "figure") {
    if (!finite(item.value)) return null;
    if (item.of === undefined || item.of === null)
      return { kind: "figure", ...named, value: item.value };
    const of = readFigureRows(item.of);
    return of ? { kind: "figure", ...named, value: item.value, of } : null;
  }
  if (item.kind !== "table") return null;
  const read = table(item.table, ANALYSIS_LIMITS.rows);
  return read ? { kind: "table", ...named, table: read } : null;
}

const isChartKind = (kind: unknown): kind is ChartKind =>
  typeof kind === "string" && (CHART_KINDS as readonly string[]).includes(kind);

function chartOf(item: unknown): AnalysisChart | null {
  if (!isRecord(item) || !isChartKind(item.kind) || !Array.isArray(item.y)) return null;
  const read = table(item.table, ANALYSIS_LIMITS.chartRows);
  if (!read) return null;
  return {
    kind: item.kind,
    title: label(item.title),
    x: label(item.x),
    y: item.y.slice(0, ANALYSIS_LIMITS.columns).map(label),
    table: read,
  };
}

/** The start of every PNG, in base64. */
const PNG_BASE64 = "iVBORw0KGgo";
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

function pictureOf(item: unknown): AnalysisPicture | null {
  if (!isRecord(item) || typeof item.png !== "string") return null;
  const { png, width, height } = item;
  const edge = (side: unknown): side is number => {
    const n = lineOf(side);
    return n !== null && n <= ANALYSIS_LIMITS.pictureEdge;
  };
  if (
    !png.startsWith(PNG_BASE64) ||
    png.length > Math.ceil(ANALYSIS_LIMITS.pictureBytes / 3) * 4 ||
    !BASE64.test(png) ||
    !edge(width) ||
    !edge(height)
  )
    return null;
  return { title: label(item.title), png, width, height };
}

const counted = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;

function mergeOf(item: unknown): AnalysisMerge | null {
  if (!isRecord(item)) return null;
  return {
    line: lineOf(item.line),
    how: label(item.how),
    leftRows: count(item.leftRows),
    rightRows: count(item.rightRows),
    rows: count(item.rows),
    matched: counted(item.matched),
    leftOnly: counted(item.leftOnly),
    rightOnly: counted(item.rightOnly),
  };
}

function notNumbersOf(item: unknown): AnalysisNotNumbers | null {
  if (!isRecord(item)) return null;
  const cells = listOf(item.cells, ANALYSIS_LIMITS.cellsListed, (each) =>
    isRecord(each) && lineOf(each.row) !== null
      ? { row: lineOf(each.row) ?? 0, value: label(each.value) }
      : null,
  ).items;
  return { input: label(item.input), column: label(item.column), count: count(item.count), cells };
}

function literalOf(item: unknown): AnalysisLiteral | null {
  if (!isRecord(item) || !finite(item.value)) return null;
  const line = lineOf(item.line);
  return line === null ? null : { value: item.value, line, text: label(item.text) };
}

/** What the sandbox says a run gave, read and cut to `ANALYSIS_LIMITS`; nothing for what isn't one. */
export function readAnalysisOutput(raw: unknown): AnalysisOutput {
  const output = noAnalysisOutput();
  if (!isRecord(raw)) return output;
  const given = isRecord(raw.cut) ? raw.cut : {};
  const left = { figure: 0, table: 0 };
  const kept = { figure: 0, table: 0 };
  const limit = { figure: ANALYSIS_LIMITS.figures, table: ANALYSIS_LIMITS.tables };
  for (const item of Array.isArray(raw.results) ? raw.results : []) {
    const found = value(item);
    if (!found) continue;
    if (kept[found.kind] < limit[found.kind]) {
      kept[found.kind]++;
      output.results.push(found);
    } else left[found.kind]++;
  }
  const steps = listOf(raw.steps, ANALYSIS_LIMITS.steps, (item) =>
    isRecord(item)
      ? { label: label(item.label), rows: count(item.rows), columns: count(item.columns) }
      : null,
  );
  const charts = listOf(raw.charts, ANALYSIS_LIMITS.charts, chartOf);
  const pictures = listOf(raw.pictures, ANALYSIS_LIMITS.pictures, pictureOf);
  const merges = listOf(raw.merges, ANALYSIS_LIMITS.merges, mergeOf);
  const notNumbers = listOf(raw.notNumbers, ANALYSIS_LIMITS.notNumbers, notNumbersOf);
  const literals = listOf(raw.literals, ANALYSIS_LIMITS.literals, literalOf);
  output.steps = steps.items;
  output.charts = charts.items;
  output.pictures = pictures.items;
  const withoutGlyphs = listOf(raw.withoutGlyphs, ANALYSIS_LIMITS.pictures, (item) =>
    typeof item === "string" ? label(item) : null,
  );
  output.withoutGlyphs = withoutGlyphs.items;
  output.merges = merges.items;
  output.notNumbers = notNumbers.items;
  output.literals = literals.items;
  const printed = typeof raw.printed === "string" ? raw.printed : "";
  output.printed = printed.slice(0, ANALYSIS_LIMITS.printed);
  output.cut = {
    figures: count(given.figures) + left.figure,
    tables: count(given.tables) + left.table,
    charts: count(given.charts) + charts.left,
    pictures: count(given.pictures) + pictures.left,
    withoutGlyphs: count(given.withoutGlyphs) + withoutGlyphs.left,
    steps: count(given.steps) + steps.left,
    merges: count(given.merges) + merges.left,
    notNumbers: count(given.notNumbers) + notNumbers.left,
    literals: count(given.literals) + literals.left,
    printed: given.printed === true || printed.length > ANALYSIS_LIMITS.printed,
  };
  return output;
}

/** How the sandbox says a run ended: the ends only the code can come to. */
export function readAnalysisEnd(raw: unknown): AnalysisEnd | null {
  if (!isRecord(raw)) return null;
  if (raw.kind === "done") return { kind: "done" };
  if (raw.kind === "out-of-memory") return { kind: "out-of-memory" };
  if (raw.kind !== "error") return null;
  const message = typeof raw.message === "string" ? raw.message : "";
  const limit = ANALYSIS_LIMITS.errorCharacters;
  return {
    kind: "error",
    message: message.length <= limit ? message : `…${message.slice(message.length - limit + 1)}`,
    line: lineOf(raw.line),
  };
}
