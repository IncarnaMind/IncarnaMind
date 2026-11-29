/**
 * A verified PDF's tables in its Mind (#1368), from its text layer and its scanned pages alike
 * (../../documents/tables): each a table of cells as the author laid it out, a table that goes on
 * over the page carrying its headings on, and each row one claim, said with its columns' headings.
 */
import * as Y from "yjs";
import { sentenceSpans } from "../../../shared/sentences";
import {
  formatWorkbookColumnHeading,
  isOnlyWorkedOutRow,
  isWorkbookClaimCell,
  isWorkbookSectionRow,
  isWorkbookTextFigure,
  type WorkbookRowCell,
  workbookCellClaim,
  workbookRowLabel,
  workbookSkipKey,
} from "../../../shared/workbookTable";
import { BLOCK_ID_ATTRIBUTE, type ScannedText } from "../../api";
import type { PagePart } from "../../documents/extract";
import { findTables, scannedRows, type TableGrid } from "../../documents/tables";
import type { NodeJSON } from "../blocks";
import { type DocumentPage, paragraphsOf } from "./claims";
import { type SelectedSentence, wordsOf } from "./sentences";

/** A Block the PDF's text makes, with the page of each of its rows (one for a paragraph). */
export interface DocumentBlock {
  node: NodeJSON;
  pages: number[];
}

function scannedParts(page: ScannedText["pages"][number]): PagePart[] | null {
  const rows = scannedRows(page.text, page.anchors, page.label?.scan?.turn ?? 0);
  const tables = findTables(rows);
  if (tables.length === 0) return null;
  const lines = page.text.split("\n");
  const parts: PagePart[] = [];
  let at = 0;
  for (const table of tables) {
    const before = lines.slice(at, table.first).join("\n").trim();
    if (before) parts.push({ kind: "text", text: before });
    parts.push({ kind: "table", grid: table.grid });
    at = table.last + 1;
  }
  const after = lines.slice(at).join("\n").trim();
  if (after) parts.push({ kind: "text", text: after });
  return parts;
}

/** The Blocks a PDF's text makes: its paragraphs, and its tables where its pages have them. */
export function documentBlocks(
  pages: readonly DocumentPage[],
  tables: ReadonlyMap<number, PagePart[]>,
  scanned: ScannedText["pages"],
): DocumentBlock[] {
  const blocks: { grid?: TableGrid; node?: NodeJSON; pages: number[] }[] = [];
  for (const unit of pages) {
    const scan = scanned.find((each) => each.page === unit.page);
    const parts = tables.get(unit.page) ??
      (scan && scannedParts(scan)) ?? [{ kind: "text" as const, text: unit.text }];
    parts.forEach((part, index) => {
      if (part.kind === "text") {
        for (const { text, heading } of paragraphsOf([{ ...unit, text: part.text }])) {
          blocks.push({
            node: {
              type: heading ? "heading" : "paragraph",
              ...(heading && { attrs: { level: 2 } }),
              content: [{ type: "text", text }],
            },
            pages: [unit.page],
          });
        }
        return;
      }
      const last = blocks.at(-1);
      // The page's first part, in the columns of the table that ended the page before: the same table.
      if (index === 0 && last?.grid && last.grid.numeric.length === part.grid.numeric.length) {
        const repeated = part.grid.headings.join("|") === last.grid.headings.join("|");
        const headed = part.grid.headings.some((heading) => heading !== "");
        if (repeated || !headed) {
          last.grid = { ...last.grid, rows: [...last.grid.rows, ...part.grid.rows] };
          last.pages.push(...part.grid.rows.map(() => unit.page));
          return;
        }
      }
      const headed = part.grid.headings.some((heading) => heading !== "");
      const earlier = [...blocks].reverse().find((block) => block.grid);
      // Over the page, with a running head between: a table with no headings of its own takes the one before's.
      const carried =
        !headed &&
        earlier?.grid &&
        earlier.pages.at(-1) === unit.page - 1 &&
        earlier.grid.numeric.length === part.grid.numeric.length
          ? earlier.grid.headings
          : null;
      const grid = carried ? { ...part.grid, headings: carried } : part.grid;
      blocks.push({
        grid,
        pages: [...(headed || carried ? [unit.page] : []), ...part.grid.rows.map(() => unit.page)],
      });
    });
  }
  return blocks.map(({ grid, node, pages: shown }) => ({
    node: grid ? tableNode(grid) : (node as NodeJSON),
    pages: shown,
  }));
}

const cell = (type: string, text: string, right: boolean | undefined): NodeJSON => ({
  type,
  attrs: { colspan: 1, rowspan: 1, ...(right && { align: "right" }) },
  content: [{ type: "paragraph", ...(text !== "" && { content: [{ type: "text", text }] }) }],
});

/** A table of cells as the Mind keeps it: its headings a row of header cells, its figures to the right. */
export function tableNode({ headings, rows, numeric }: TableGrid): NodeJSON {
  const headed = headings.some((heading) => heading !== "");
  return {
    type: "table",
    content: [
      ...(headed
        ? [
            {
              type: "tableRow",
              content: headings.map((text, column) => cell("tableHeader", text, numeric[column])),
            },
          ]
        : []),
      ...rows.map((row) => ({
        type: "tableRow",
        content: row.cells.map((text, column) => cell("tableCell", text, numeric[column])),
      })),
    ],
  };
}

/** A workbook's cells in its Note's table, by their paragraphs' ids (#3278). */
export interface WorkbookCells {
  /** The cells whose numbers are the workbook's own working. */
  formulas: ReadonlySet<string>;
  /**
   * The cells holding a typed-in number (#3412). Null in a Note checked before, whose rows were
   * judged on their words with their formulas' results left out.
   */
  typed: ReadonlySet<string> | null;
  /** Each imported table cell's workbook address (`"Actual!B2"`), by paragraph Block id (#3920). */
  cells?: Readonly<Record<string, string>>;
}

const paragraphOf = (cell: unknown): Y.XmlElement | null => {
  const paragraph = cell instanceof Y.XmlElement ? cell.toArray()[0] : null;
  return paragraph instanceof Y.XmlElement ? paragraph : null;
};

const isIn = (cell: unknown, ids: ReadonlySet<string> | null | undefined): boolean => {
  const id = ids && paragraphOf(cell)?.getAttribute(BLOCK_ID_ATTRIBUTE);
  return typeof id === "string" && ids?.has(id) === true;
};

const rowCellsOf = (row: Y.XmlElement, workbook?: WorkbookCells): WorkbookRowCell[] =>
  row.toArray().map((each) => {
    const isFormula = isIn(each, workbook?.formulas);
    const isTyped = isIn(each, workbook?.typed);
    const left = workbook?.typed === null && isFormula;
    const paragraph = left ? null : paragraphOf(each);
    return {
      text: paragraph ? wordsOf(paragraph).trim() : "",
      isFormula,
      isTyped,
    };
  });

/** A row's cells as its claim reads them: each as the Note shows it, but in a Note checked before #3412, a formula's result left out. */
const cellsOf = (row: Y.XmlElement, workbook?: WorkbookCells) =>
  rowCellsOf(row, workbook).map((each) => each.text);

const isSection = isWorkbookSectionRow;

interface CachedRow {
  cells: unknown[];
  rowCells: WorkbookRowCell[];
  fullRow: string;
}

interface CachedTable {
  rows: Y.XmlElement[];
  headings: string[];
  caption: string;
  sections: Map<Y.XmlElement, string | undefined>;
  rowData: Map<Y.XmlElement, CachedRow>;
}

/**
 * Pass-scoped cache for table structure and row readings so multi-cell passes stay O(N) instead
 * of re-scanning every table and row above per cell (#3920). Never reuse across mutations.
 */
export interface TableCache {
  tables: Map<Y.XmlElement, CachedTable>;
  workbooks: Map<object, WorkbookCells>;
}

export function createTableCache(): TableCache {
  return { tables: new Map(), workbooks: new Map() };
}

interface FoundTable {
  cell: Y.XmlElement;
  row: Y.XmlElement;
  table: Y.XmlElement;
  cells: unknown[];
  column: number;
  rows: Y.XmlElement[];
  headings: string[];
  cached?: CachedTable;
}

function cachedTableOf(
  table: Y.XmlElement,
  workbook: WorkbookCells | undefined,
  cache: TableCache,
): CachedTable {
  const existing = cache.tables.get(table);
  if (existing) return existing;
  const rows = table.toArray().filter((each): each is Y.XmlElement => each instanceof Y.XmlElement);
  const first = rows[0];
  const headed =
    first instanceof Y.XmlElement && first.toArray()[0] instanceof Y.XmlElement
      ? (first.toArray()[0] as Y.XmlElement).nodeName === "tableHeader"
      : false;
  const headings = headed && first ? cellsOf(first) : [];
  const caption = captionOf(table);
  const sections = new Map<Y.XmlElement, string | undefined>();
  let currentSection: string | undefined;
  for (const each of rows) {
    sections.set(each, currentSection);
    const firstPara = paragraphOf(each.toArray()[0]);
    const firstText = firstPara ? wordsOf(firstPara).trim() : "";
    if (/[:：]$/.test(firstText)) {
      const texts = cellsOf(each, workbook);
      if (isSection(texts)) currentSection = texts[0];
    }
  }
  const built: CachedTable = { rows, headings, caption, sections, rowData: new Map() };
  cache.tables.set(table, built);
  return built;
}

function cachedRowOf(table: CachedTable, row: Y.XmlElement, workbook?: WorkbookCells): CachedRow {
  const existing = table.rowData.get(row);
  if (existing) return existing;
  const cells = row.toArray();
  const rowCells = cells.map((each) => {
    const isFormula = isIn(each, workbook?.formulas);
    const isTyped = isIn(each, workbook?.typed);
    const left = workbook?.typed === null && isFormula;
    const paragraph = left ? null : paragraphOf(each);
    return {
      text: paragraph ? wordsOf(paragraph).trim() : "",
      isFormula,
      isTyped,
    };
  });
  const fullLabel = rowCells[0]?.text ?? "";
  const fullValues = rowCells.flatMap((each, col) => {
    if (each.text === "" || (fullLabel && col === 0)) return [];
    const heading = table.headings[col] ?? "";
    return [heading ? `${heading}: ${each.text}` : each.text];
  });
  const fullRow =
    fullValues.length > 0
      ? `${fullLabel ? `${fullLabel} — ` : ""}${fullValues.join("; ")}`
      : table.headings[0]
        ? `${table.headings[0]}: ${fullLabel}`
        : fullLabel;
  const built: CachedRow = { cells, rowCells, fullRow };
  table.rowData.set(row, built);
  return built;
}

function tableOf(
  element: Y.XmlElement,
  workbook?: WorkbookCells,
  cache?: TableCache,
): FoundTable | null {
  const cell = element.parent;
  const row = cell instanceof Y.XmlElement ? cell.parent : null;
  const table = row instanceof Y.XmlElement ? row.parent : null;
  if (!(cell instanceof Y.XmlElement && row instanceof Y.XmlElement)) return null;
  if (!(table instanceof Y.XmlElement && table.nodeName === "table")) return null;
  if (cache) {
    const cached = cachedTableOf(table, workbook, cache);
    const rowData = cachedRowOf(cached, row, workbook);
    const column = rowData.cells.indexOf(cell);
    if (column < 0) return null;
    return {
      cell,
      row,
      table,
      cells: rowData.cells,
      column,
      rows: cached.rows,
      headings: cached.headings,
      cached,
    };
  }
  const cells = row.toArray();
  const column = cells.indexOf(cell);
  if (column < 0) return null;
  const rows = table.toArray().filter((each): each is Y.XmlElement => each instanceof Y.XmlElement);
  const first = rows[0];
  const headed =
    first instanceof Y.XmlElement && first.toArray()[0] instanceof Y.XmlElement
      ? (first.toArray()[0] as Y.XmlElement).nodeName === "tableHeader"
      : false;
  const headings = headed && first ? cellsOf(first) : [];
  return { cell, row, table, cells, column, rows, headings };
}

function sectionAbove(
  rows: readonly Y.XmlElement[],
  row: Y.XmlElement,
  workbook?: WorkbookCells,
): string | undefined {
  for (let i = rows.indexOf(row) - 1; i >= 0; i--) {
    const each = rows[i];
    if (!each) continue;
    const first = paragraphOf(each.toArray()[0]);
    const firstText = first ? wordsOf(first).trim() : "";
    if (!/[:：]$/.test(firstText)) continue;
    const texts = cellsOf(each, workbook);
    if (isSection(texts)) return texts[0];
  }
  return undefined;
}

const captionOf = (table: Y.XmlElement): string => {
  const before = table.prevSibling;
  return before instanceof Y.XmlElement && before.nodeName !== "table"
    ? wordsOf(before).trim()
    : "";
};

function rowClaim(
  sentence: SelectedSentence,
  workbook?: WorkbookCells,
  tableCache?: TableCache,
): { claim: string; context: string } | "not-a-claim" | null {
  const found = tableOf(sentence.element, workbook, tableCache);
  if (!found) return null;
  const { cell, row, table, column, rows, headings, cached } = found;
  const rowCells = cached ? cachedRowOf(cached, row, workbook).rowCells : rowCellsOf(row, workbook);
  if (workbook?.typed && isOnlyWorkedOutRow(rowCells)) return "not-a-claim";
  const texts = rowCells.map((each) => each.text);
  const anchor = texts.findIndex((text) => text !== "");
  if (cell.nodeName === "tableHeader" || column !== anchor) {
    return "not-a-claim";
  }
  if (isSection(texts)) return "not-a-claim";
  const label = anchor === 0 ? texts[0] : "";
  const values = texts.flatMap((text, col) => {
    if (text === "" || (label && col === 0)) return [];
    const heading = headings[col] ?? "";
    return [heading ? `${heading}: ${text}` : text];
  });
  if (values.length === 0) return "not-a-claim";
  const section = cached ? cached.sections.get(row) : sectionAbove(rows, row, workbook);
  const caption = cached ? cached.caption : captionOf(table);
  const claim = `${label ? `${label} — ` : ""}${values.join("; ")}`;
  const context = [caption, section].filter((each) => each).join("\n");
  return { claim, context: context || claim };
}

/**
 * The row-anchored claim a workbook check used before per-cell claims (#3920): kept for standing
 * checks of marks already stored on column 0.
 */
export function legacyWorkbookRowClaim(
  sentence: SelectedSentence,
  workbook: WorkbookCells,
  tableCache?: TableCache,
): { claim: string; context: string } | "not-a-claim" | null {
  return rowClaim(sentence, workbook, tableCache);
}

/**
 * The workbook cell address, row label (first non-empty text cell to the left) and column heading
 * of a workbook table cell, read directly from its table regardless of whether the cell holds a
 * numeric figure (#3920).
 */
export function workbookCellHeadings(
  element: Y.XmlElement,
  workbook?: WorkbookCells,
  tableCache?: TableCache,
): { cell?: string; row?: string; column?: string } {
  const found = tableOf(element, workbook, tableCache);
  if (!found || found.cell.nodeName === "tableHeader") return {};
  const rowCells = found.cached
    ? cachedRowOf(found.cached, found.row, workbook).rowCells
    : rowCellsOf(found.row, workbook);
  const row = workbookRowLabel(rowCells, found.column);
  const column = formatWorkbookColumnHeading(found.headings[found.column] ?? "");
  const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
  const cell = typeof id === "string" ? workbook?.cells?.[id] : undefined;
  return { ...(cell && { cell }), ...(row && { row }), ...(column && { column }) };
}

const isNumericCell = (cell: WorkbookRowCell): boolean =>
  cell.isTyped || cell.isFormula || isWorkbookTextFigure(cell.text);

function isCellSkipped(paragraph: Y.XmlElement | null, skipped: ReadonlySet<string>): boolean {
  if (!paragraph || skipped.size === 0) return false;
  const blockId = paragraph.getAttribute(BLOCK_ID_ATTRIBUTE);
  if (typeof blockId !== "string") return false;
  const text = wordsOf(paragraph);
  const spans = sentenceSpans(text);
  const occurrences = new Map<string, number>();
  let any = false;
  for (const span of spans) {
    const sentence = text.slice(span.from, span.to);
    const occurrence = occurrences.get(sentence) ?? 0;
    occurrences.set(sentence, occurrence + 1);
    if (!skipped.has(workbookSkipKey(blockId, occurrence, sentence))) return false;
    any = true;
  }
  return any;
}

/**
 * Live row neighbours that a per-cell workbook verdict stands on (#3920):
 * - For a numeric cell, every non-empty non-numeric qualifier/label sibling (e.g. unit `£k`,
 *   status `Forecast`, row label `Cost of sales`) plus any numeric sibling skipped as `nothing to
 *   check` (e.g. a year `2025`), excluding marked/pending numeric siblings so accepting one figure
 *   leaves sibling figure verdicts standing.
 * - For a non-numeric cell (e.g. unit `£k` or text claim), every non-empty sibling in the row, so
 *   accepting a figure also invalidates a paired unit change and vice versa.
 */
export function workbookRowNeighbours(
  sentence: SelectedSentence,
  workbook: WorkbookCells,
  skipped: ReadonlySet<string>,
  tableCache?: TableCache,
): string {
  const found = tableOf(sentence.element, workbook, tableCache);
  if (!found) return "";
  const { cells, column, headings, cached } = found;
  const rowCells = cached
    ? cachedRowOf(cached, found.row, workbook).rowCells
    : rowCellsOf(found.row, workbook);
  const self = rowCells[column];
  if (!self) return "";
  const selfNumeric = isNumericCell(self);
  return rowCells
    .flatMap((each, col) => {
      if (col === column || each.text === "") return [];
      if (selfNumeric && isNumericCell(each) && !isCellSkipped(paragraphOf(cells[col]), skipped)) {
        return [];
      }
      const heading = headings[col] ?? "";
      return [`${col}:${heading}=${each.text}`];
    })
    .join(" | ");
}

/** A table cell or row's claim, its prompt context, and optional per-cell standing frame and address. */
export interface TableClaim {
  claim: string;
  context: string;
  /** Table framing without sibling cell values (`[caption, section]`), for per-cell standing (#3920). */
  frame?: string;
  /** Workbook cell address (`"Actual!B2"`), when recorded in `WorkbookCheck.cells` (#3920). */
  cell?: string;
}

/**
 * A table's claim and context: for PDFs, decks and pre-upgrade workbooks, one row-anchored claim
 * on the row's first non-empty cell; for verified workbooks with typed-cell tracking (#3920),
 * one claim per non-empty cell on eligible rows (excluding headers, section rows and formula-only
 * rows) with the whole row in its context. "not-a-claim" for headers, section rows, formula-only
 * rows and empty cells; null outside a table.
 */
export function tableClaim(
  sentence: SelectedSentence,
  workbook?: WorkbookCells,
  tableCache?: TableCache,
): TableClaim | "not-a-claim" | null {
  if (!workbook || workbook.typed === null) return rowClaim(sentence, workbook, tableCache);
  const found = tableOf(sentence.element, workbook, tableCache);
  if (!found) return null;
  const { cell, row, table, column, rows, headings, cached } = found;
  if (cell.nodeName === "tableHeader") return "not-a-claim";
  const cachedRow = cached ? cachedRowOf(cached, row, workbook) : null;
  const rowCells = cachedRow ? cachedRow.rowCells : rowCellsOf(row, workbook);
  const text = sentence.text.trim();
  if (!isWorkbookClaimCell(rowCells, column, text)) return "not-a-claim";
  const rowLabel = workbookRowLabel(rowCells, column);
  const colHeading = headings[column] ?? "";
  const claim = workbookCellClaim(text, rowLabel, colHeading);
  const cellRef = workbook.cells?.[sentence.blockId];
  let fullRow: string;
  if (cachedRow) {
    fullRow = cachedRow.fullRow;
  } else {
    const texts = rowCells.map((each) => each.text);
    const fullLabel = texts[0] ?? "";
    const fullValues = texts.flatMap((each, col) => {
      if (each === "" || (fullLabel && col === 0)) return [];
      const heading = headings[col] ?? "";
      return [heading ? `${heading}: ${each}` : each];
    });
    fullRow =
      fullValues.length > 0
        ? `${fullLabel ? `${fullLabel} — ` : ""}${fullValues.join("; ")}`
        : headings[0]
          ? `${headings[0]}: ${fullLabel}`
          : fullLabel;
  }
  const section = cached ? cached.sections.get(row) : sectionAbove(rows, row);
  const caption = cached ? cached.caption : captionOf(table);
  const frame = [caption, section].filter((each) => each).join("\n");
  const context = [cellRef, frame, fullRow].filter((each) => each).join("\n");
  return { claim, context: context || claim, frame, ...(cellRef && { cell: cellRef }) };
}
