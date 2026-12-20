import type { VirtualElement } from "@floating-ui/dom";
import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Document } from "../../../core/api";
import { extractCsv } from "../../../core/documents/formats/csv";
import {
  type Cell,
  gridUnits,
  headerRow,
  MAX_ROWS,
  type Sheet,
  type Workbook,
} from "../../../core/documents/formats/grid";
import { shortDatePattern } from "../../../core/documents/formats/numberDisplay";
import {
  cellIndex,
  type SheetDrawing,
  type SheetLayout,
  type WorkbookLayout,
} from "../../../core/documents/formats/sheetLayout";
import { noSheetRead, readWorkbook } from "../../../core/documents/formats/xlsx";
import type { CellStyle, FontStyle } from "../../../core/documents/formats/xlsxStyles";
import type { PageArea } from "../../../shared/citedPage";
import { anchorsCovered, quoteInUnits } from "../../../shared/locations";
import { columnName, parseCellRef, type TextUnit } from "../../../shared/units";
import { usePickIn } from "../citationPick";
import { useViewerHandle } from "../commands/handles";
import { commands } from "../commands/registry";
import { ProblemLine } from "../components/ProblemLine";
import { useLanguage, useT } from "../i18n";
import { useNoAiConnected } from "../ownAiPanel";
import { useAppStore, type ViewerTarget } from "../store";
import { CitedAreaContext, useCitedArea } from "./citedArea";
import { citedPlaceGone, quotesOf } from "./citedPlace";
import { DamagedSheetsNotice } from "./DamagedSheetsNotice";
import { sha256Hex } from "./documentBytes";
import { FileStates } from "./FileStates";
import { CitationMark, MARK_HEIGHT, quoteMarkOf, quoteTone, useMarkMeasure } from "./quoteMark";
import {
  CURRENT_QUOTE,
  QuoteStepContext,
  QuoteStepsLine,
  quoteClass,
  quoteIndexProps,
  quotesIn,
  useQuoteSteps,
} from "./quoteSteps";
import { citeRangeAction, SheetSelectionMenu } from "./SelectionMenu";
import { CellText } from "./SheetCellText";
import { addRangeToNote, askAboutRange, copyRange } from "./selectionActions";
import { autoFitUnstatedColumns, csvWidths, fullFont } from "./sheetAutoFit";
import { useSheetFind } from "./sheetFind";
import {
  Axis,
  borderCss,
  borderWidth,
  cellEdges,
  cellsInView,
  type Edge,
  fontCss,
  rowHeightFor,
  scrollToShow,
} from "./sheetGeometry";
import { type MarkPlace, markGutter, placeSheetMark, scrollAcross } from "./sheetMark";
import type { SheetMatch } from "./sheetMatches";
import { cellsOn, withRowNames } from "./sheetRowNames";
import { isInRange, rangeBetween, rangeParts, rangeSize, rangeTable } from "./sheetSelection";
import { useDocumentFile } from "./useDocumentFile";
import { ViewerHeader } from "./ViewerHeader";
import "./officeFonts.css";
import { officeFontName } from "./officeFontNames";
import { useWorkedValues, WorkedValuesNotice } from "./WorkedValues";

/** The header row's height and the row numbers' width, in CSS pixels; rows and columns drawn past the view. */
const HEADER_HEIGHT = 24;
const ROW_HEADER_WIDTH = 48;
const OVERSCAN = 12;
const COLUMN_OVERSCAN = 4;
/** The most columns drawn. */
const MAX_COLUMNS = 256;
/** A worked-out value that reads as a number or date, which Excel aligns right. */
const NUMBER_LIKE = /^[^\p{L}]*\d[^\p{L}]*$/u;
const NONE_WORKED: ReadonlyMap<number, string> = new Map();
/** A CSV's default row height. */
const CSV_ROW_HEIGHT = 24;
/** The space a cell keeps between its text and its edges, as Excel does. */
const CELL_PADDING = 3;
/** One indent level, in CSS pixels. */
const INDENT = 9;

interface Loaded {
  workbook: Workbook;
  units: TextUnit[];
  /** SHA-256 of the bytes read into `workbook` (for xlsx); binds worked values to what is drawn (#3963). */
  bytesHash?: string;
}

const readXlsx = async (bytes: Uint8Array, readHiddenSheets: boolean): Promise<Loaded> => {
  const [workbook, bytesHash] = await Promise.all([
    readWorkbook(
      bytes,
      undefined,
      { shortDate: shortDatePattern(navigator.language) },
      readHiddenSheets,
    ),
    sha256Hex(bytes),
  ]);
  if (workbook.unreadable.length > 0) {
    console.warn("viewer.xlsx.partsNotRead", workbook.unreadable.join(", "));
  }
  // As the Library reads it: no sheet read whole is a damaged file, not an empty one (#3963).
  if (noSheetRead(workbook)) throw new Error("No sheet of the workbook could be read whole.");
  // The workbook's fonts, loaded before text is measured to fit rows and spill over cells.
  const fonts = new Set(
    (workbook.layout?.styles ?? [])
      .slice(0, 64)
      .map((style) => canvasFont(fullFont(style, workbook.layout ?? null), 11)),
  );
  await Promise.allSettled([...fonts].map((font) => globalThis.document.fonts.load(font)));
  return { workbook, units: gridUnits(workbook.sheets, true), bytesHash };
};

const readCsv = (bytes: Uint8Array, textEncoding: string | null, documentId: string): Loaded =>
  extractCsv(bytes, undefined, textEncoding, documentId);

/**
 * An Excel workbook or a CSV file (ADR-0011): its sheets as Excel shows them,
 * read with the code that indexed them, with sheet tabs at the bottom as in
 * Excel. A workbook keeps its own look: fonts, fills, borders, alignment,
 * number formats, column widths and row heights, hidden rows and columns,
 * frozen panes, gridlines, notes, and its pictures (a chart is a labelled
 * placeholder). A CSV, which has no look, is a plain grid with its columns
 * fitted to their values. Opened at a Citation, it shows the cited rows'
 * sheet, washes the cells the quote covers, scrolls them into view and sets
 * the Citation's mark beside them. Only the rows and columns in view are drawn.
 */
export function SheetView({ document, target }: { document: Document; target: ViewerTarget }) {
  const { loaded, reload } = useDocumentFile(
    document.id,
    // A workbook read with its hidden sheets or a CSV with another recorded encoding looks different at the same content hash (#740, #4032).
    `${document.contentHash}:${document.readHiddenSheets ? "hidden" : "visible"}:${document.textEncoding ?? ""}`,
    document.kind === "csv"
      ? (bytes) => readCsv(bytes, document.textEncoding, document.id)
      : (bytes) => readXlsx(bytes, document.readHiddenSheets),
  );
  return (
    <FileStates
      document={document}
      loaded={loaded}
      quote={target.quote}
      reload={reload}
      ready={(value) => <Sheets loaded={value} document={document} target={target} />}
    />
  );
}

/** A cell by sheet and reference: "Revenue!B12". */
const cellKey = (sheet: string, ref: string) => `${sheet}!${ref}`;

/** The first and last row of a block of a sheet. */
const rowsFrom = (unit: TextUnit) => unit.label?.from ?? 1;
const rowsTo = (unit: TextUnit) => unit.label?.to ?? rowsFrom(unit);

/** The cells a quote covers, and the sheet they are on; null if it isn't found. */
function findCells(
  units: readonly TextUnit[],
  quote: string,
  from: number | undefined,
  to: number | undefined,
): { sheet: string; cells: Set<string> } | null {
  const cited = units.filter(
    (unit) => from === undefined || (unit.page >= from && unit.page <= (to ?? from)),
  );
  if (cited.length === 0) return null;
  const ranges = quoteInUnits(cited, quote);
  if (!ranges) return null;
  const covered = anchorsCovered(cited, ranges);
  if (covered.length === 0) return null;
  const sheet = covered[0]?.unit.label?.sheet ?? "";
  return {
    sheet,
    cells: new Set(covered.map(({ unit, target }) => cellKey(unit.label?.sheet ?? "", target))),
  };
}

/** The cells to scroll to on a sheet: their first and last rows and columns. */
interface ScrollRequest {
  sheet: string;
  /** Only if they are out of view, as Find brings a match into view. */
  soft?: boolean;
  top: number;
  bottom: number;
  left: number;
  right: number;
  request: number;
}

function Sheets({
  loaded,
  document,
  target,
}: {
  loaded: Loaded;
  document: Document;
  target: ViewerTarget;
}) {
  const t = useT();
  const name = document.name;
  const { workbook, units, bytesHash } = loaded;
  const sheets = workbook.sheets;
  const worked = useWorkedValues(document, bytesHash);
  const locationSheet =
    target.citation?.location?.kind === "rows" ? target.citation.location.sheet : null;
  const locationFrom =
    target.citation?.location?.kind === "rows" ? target.citation.location.from : null;
  const from = target.pageFrom ?? 1;
  const to = target.pageTo ?? from;
  const found = useMemo(() => {
    const quotes = quotesOf({ quote: target.quote, quotes: target.quotes });
    const searchUnits =
      target.pageFrom === undefined && locationSheet !== null
        ? units.filter((unit) => (unit.label?.sheet ?? null) === locationSheet)
        : units;
    let sheet: string | null = null;
    const cells = new Set<string>();
    /** Which quotes each cell is of, when several quotes of one chip are marked. */
    const quoteOf = new Map<string, number[]>();
    for (const [index, quote] of quotes.entries()) {
      const one = findCells(searchUnits, quote, target.pageFrom, target.pageTo);
      if (!one) continue;
      sheet ??= one.sheet;
      if (one.sheet !== sheet) continue;
      for (const cell of one.cells) {
        cells.add(cell);
        if (quotes.length > 1) quoteOf.set(cell, [...(quoteOf.get(cell) ?? []), index]);
      }
    }
    return sheet === null ? null : { sheet, cells, quoteOf };
  }, [units, locationSheet, target.quote, target.quotes, target.pageFrom, target.pageTo]);
  const citedUnit =
    target.pageFrom !== undefined ? units.find((unit) => unit.page === target.pageFrom) : undefined;
  const citedSheet = found?.sheet ?? locationSheet ?? citedUnit?.label?.sheet ?? null;
  const [active, setActive] = useState(() =>
    citedSheet === null
      ? (workbook.layout?.activeSheet ?? 0)
      : Math.max(
          0,
          sheets.findIndex((sheet) => sheet.name === citedSheet),
        ),
  );
  const appliedRequest = useRef<number | null>(null);
  const [scrollTo, setScrollTo] = useState<ScrollRequest | null>(null);

  // Each open request shows the cited sheet and its rows.
  useLayoutEffect(() => {
    if (appliedRequest.current === target.request) return;
    appliedRequest.current = target.request;
    if (target.pageFrom === undefined && !found && locationSheet === null && locationFrom === null)
      return;
    const index = sheets.findIndex((sheet) => sheet.name === (citedSheet ?? ""));
    if (index < 0) return;
    setActive(index);
    const refs = found
      ? cellsOn(found).map((ref) => parseCellRef(ref))
      : [{ row: citedUnit?.label?.from ?? locationFrom ?? 1, column: 0 }];
    const rows = refs.map((ref) => ref?.row ?? 1);
    const columns = refs.map((ref) => ref?.column ?? 0);
    setScrollTo({
      sheet: citedSheet ?? "",
      top: Math.min(...rows),
      bottom: Math.max(...rows),
      left: Math.min(...columns),
      right: Math.max(...columns),
      request: target.request,
    });
  }, [
    target.request,
    target.pageFrom,
    found,
    locationSheet,
    locationFrom,
    citedSheet,
    citedUnit,
    sheets,
  ]);

  const sheet = sheets[active];
  // A sheet's own header row, among its first ten: the range's chip and table bring it along (#118).
  const headerRows = useMemo(() => {
    const rows = new Map<string, number | null>();
    for (const each of sheets) {
      const byRow = new Map<number, Cell[]>();
      for (const cell of each.cells) {
        const list = byRow.get(cell.row) ?? [];
        list.push(cell);
        byRow.set(cell.row, list);
      }
      // A CSV's first row is its header; a workbook sheet's is found among its first ten rows.
      let header: number | null = null;
      if (document.kind === "csv") {
        for (const row of byRow.keys()) if (header === null || row < header) header = row;
      } else {
        header = headerRow(byRow);
      }
      rows.set(each.name, header);
    }
    return rows;
  }, [document.kind, sheets]);
  const language = useLanguage();
  const mark = useMemo(
    () =>
      withRowNames(
        quoteMarkOf(target.citation),
        sheets.find((each) => each.name === found?.sheet),
        found,
        language === "zh-CN" ? "、" : ", ",
        language === "zh-CN" ? "：" : ": ",
      ),
    [target.citation, found, sheets, language],
  );
  const hasContent =
    sheet &&
    (sheet.cells.length > 0 ||
      (sheet.layout?.drawings.length ?? 0) > 0 ||
      (sheet.layout?.extent.rows ?? 0) > 0);

  // A cited page drawn to save it (#133): the cited rows, or else the cited Units' rows, as far
  // as their last column with something in it.
  const box = useRef<HTMLDivElement>(null);
  const citedArea = useCallback(
    (asked: PageArea) => {
      const cited = units.filter((unit) => unit.page >= from && unit.page <= to);
      const first = asked.kind === "rows" ? asked.from : Math.min(...cited.map(rowsFrom));
      const last = asked.kind === "rows" ? asked.to : Math.max(...cited.map(rowsTo));
      const rows = [...(box.current?.querySelectorAll("th[data-row-header]") ?? [])]
        .filter((header) => {
          const row = Number(header.getAttribute("data-row-header"));
          return row >= first && row <= last;
        })
        .flatMap((header) => header.closest("tr") ?? []);
      let used = 0;
      for (const row of rows) {
        [...row.children].forEach((cell, index) => {
          if (cell.textContent?.trim()) used = Math.max(used, index);
        });
      }
      const cells = rows.flatMap((row) => [...row.children].slice(0, used + 1));
      return cells.length > 0 ? cells : null;
    },
    [units, from, to],
  );
  useCitedArea(
    Boolean(hasContent) && (citedSheet === null || sheet?.name === citedSheet),
    citedArea,
  );
  // The grid draws only the cells in view: the quotes found count, not those drawn yet.
  const foundQuotes = useMemo(
    () => quotesIn([...(found?.quoteOf.values() ?? [])].flat().map((quote) => ({ quote }))),
    [found],
  );
  // A quote in cells not drawn yet is brought into view as an opening's cells are.
  const reachQuote = useCallback(
    (quote: number) => {
      if (!found) return;
      const refs = cellsOn(found)
        .filter((ref) => found.quoteOf.get(cellKey(found.sheet, ref))?.includes(quote))
        .flatMap((ref) => parseCellRef(ref) ?? []);
      if (refs.length === 0) return;
      setScrollTo({
        sheet: found.sheet,
        top: Math.min(...refs.map((ref) => ref.row)),
        bottom: Math.max(...refs.map((ref) => ref.row)),
        left: Math.min(...refs.map((ref) => ref.column)),
        right: Math.max(...refs.map((ref) => ref.column)),
        request: target.request,
      });
    },
    [found, target.request],
  );
  const { step, stepper } = useQuoteSteps({
    target,
    root: box,
    drawn: found,
    found: foundQuotes,
    reach: reachQuote,
  });
  const showMatch = useCallback(
    ({ sheet: index, row, column }: SheetMatch) => {
      setActive(index);
      const sheet = sheets[index]?.name ?? "";
      setScrollTo({
        sheet,
        soft: true,
        top: row,
        bottom: row,
        left: column,
        right: column,
        request: -1,
      });
    },
    [sheets],
  );
  const find = useSheetFind({ sheets, active, box, show: showMatch });

  return (
    <QuoteStepContext.Provider value={step}>
      <ViewerHeader placeGone={citedPlaceGone(target, units.length)} find={find} />
      <QuoteStepsLine stepper={stepper} />
      <div
        ref={box}
        data-testid="viewer-sheet"
        data-quote-tone={quoteTone(target.citation)}
        className="viewer-sheet relative flex min-h-0 flex-1 flex-col"
      >
        {find.bar}
        {sheet && hasContent ? (
          <Grid
            key={active}
            sheet={sheet}
            doc={document}
            book={workbook.layout ?? null}
            units={units}
            headerRow={headerRows.get(sheet.name) ?? null}
            highlighted={found?.sheet === sheet.name ? found.cells : null}
            quoteOf={found?.quoteOf ?? null}
            mark={found?.sheet === sheet.name ? mark : null}
            scrollTo={scrollTo?.sheet === sheet.name ? scrollTo : null}
            worked={worked && (worked.get(sheet.name)?.cells ?? NONE_WORKED)}
          />
        ) : (
          <ProblemLine
            role="status"
            testId="viewer-sheet-empty"
            className="viewer-sheet-empty"
            action={{
              label: t("documents.copy.open"),
              testId: "viewer-sheet-open",
              onClick: () =>
                void commands
                  .run("document.openExternally", {
                    selection: [{ kind: "document", id: document.id }],
                    focus: null,
                    surface: "viewer",
                  })
                  .catch(useAppStore.getState().reportError),
            }}
          >
            {t("viewer.sheet.empty")}
          </ProblemLine>
        )}
        {workbook.truncated && (
          <p data-testid="viewer-sheet-truncated" className="viewer-sheet-notice">
            {t("viewer.sheet.truncated", { rows: MAX_ROWS.toLocaleString() })}
          </p>
        )}
        <DamagedSheetsNotice names={workbook.damagedSheets ?? []} />
        <WorkedValuesNotice worked={sheet ? worked?.get(sheet.name) : undefined} />
        <div
          role="tablist"
          aria-label={t("viewer.sheet.tabs")}
          data-testid="viewer-sheet-tabs"
          className="viewer-sheet-tabs"
        >
          {sheets.map((each, index) => (
            <button
              key={each.name || index}
              type="button"
              role="tab"
              aria-selected={index === active}
              data-testid="viewer-sheet-tab"
              onClick={() => setActive(index)}
              className="viewer-sheet-tab"
              data-hidden={each.hidden}
              title={each.hidden ? t("viewer.sheet.hidden") : undefined}
              style={
                each.layout?.tabColor
                  ? ({ "--sheet-tab-color": each.layout.tabColor } as CSSProperties)
                  : undefined
              }
            >
              {each.name || name || t("viewer.sheet.csv")}
            </button>
          ))}
        </div>
      </div>
    </QuoteStepContext.Provider>
  );
}

/* Measuring text, for a CSV's column widths, text that spills into the next cells, and "####". */

let measuring: CanvasRenderingContext2D | null = null;

/** A font as the canvas takes it: concrete families, as `var()` means nothing there. */
function canvasFont(font: FontStyle, fallbackPoints: number): string {
  const size = ((font.size ?? fallbackPoints) * 4) / 3;
  const family = font.name ? `"${officeFontName(font.name).replace(/["\\]/g, "")}", ` : "";
  return `${font.italic ? "italic " : ""}${font.bold ? 700 : 400} ${size}px ${family}system-ui, sans-serif`;
}

function measure(text: string, font: string): number {
  if (!measuring) measuring = globalThis.document.createElement("canvas").getContext("2d");
  if (!measuring) return text.length * 7;
  measuring.font = font;
  return measuring.measureText(text).width;
}

/** How many lines text wraps to in `width` pixels, breaking at spaces as Excel does. */
function wrappedLines(text: string, font: string, width: number): number {
  let lines = 0;
  for (const paragraph of text.split("\n")) {
    lines++;
    let line = 0;
    for (const word of paragraph.split(/(?<=\s)/)) {
      const size = measure(word, font);
      if (line > 0 && line + measure(word.trimEnd(), font) > width) {
        lines++;
        line = size;
      } else line += size;
    }
  }
  return Math.max(1, lines);
}

/** What the grid draws for a sheet: its cells, styles, sizes and merges, worked out once. */
interface Model {
  cells: Map<number, Cell>;
  look: SheetLayout | null;
  book: WorkbookLayout | null;
  /** The style of each cell format, as CSS, by index. */
  css: CSSProperties[];
  /** A merged range by each cell it covers. */
  merges: Map<number, Merge>;
  rowSizes: Map<number, number>;
  columnSizes: Map<number, number>;
  defaultRow: number;
  defaultColumn: number;
  /** The rows and columns there is something in. */
  usedRows: number;
  usedColumns: number;
  frozen: { rows: number; columns: number };
  gridlines: boolean;
  /** The default font's size, in points. */
  points: number;
  /** Cells' text widths as measured, by `cellIndex`. */
  widths: Map<number, number>;
}

interface Merge {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

function buildModel(sheet: Sheet, book: WorkbookLayout | null): Model {
  const look = sheet.layout ?? null;
  const cells = new Map(sheet.cells.map((cell) => [cellIndex(cell.row, cell.column), cell]));
  const merges = new Map<number, Merge>();
  for (const range of sheet.merges) {
    const [start, end] = range.split(":");
    const a = parseCellRef(start ?? "");
    const b = parseCellRef(end ?? start ?? "");
    if (!a || !b) continue;
    const merge = { top: a.row, left: a.column, bottom: b.row, right: b.column };
    // Huge merges are rare; the cells past the drawn columns don't matter.
    for (let row = merge.top; row <= Math.min(merge.bottom, merge.top + 5000); row++) {
      for (let column = merge.left; column <= Math.min(merge.right, MAX_COLUMNS); column++) {
        merges.set(cellIndex(row, column), merge);
      }
    }
  }
  const css = (book?.styles ?? []).map((style): CSSProperties => {
    const result: CSSProperties = { ...fontCss(fullFont(style, book)) };
    if (style.fill) result.background = style.fill;
    return result;
  });
  const rowSizes = new Map<number, number>();
  const columnSizes = new Map<number, number>();
  const defaultFont = fullFont(undefined, book);
  const points = defaultFont.size ?? 11;
  if (look) {
    for (const [column, each] of look.columns) {
      if (each.hidden) columnSizes.set(column, 0);
      else if (each.width !== undefined) columnSizes.set(column, each.width);
    }
    autoFitUnstatedColumns({
      sheet,
      look,
      book,
      cells,
      columnSizes,
      merges,
      maxColumns: MAX_COLUMNS,
      cellPadding: CELL_PADDING,
      defaultPoints: points,
      cellIndex,
      canvasFont,
      measure,
    });
    // Rows the file gives no height grow, as Excel's do, to a larger font or wrapped text.
    const grown = new Map<number, number>();
    for (const [at, index] of look.styles) {
      const style = book?.styles[index];
      if (!style) continue;
      const row = Math.floor(at / 16_384);
      const column = at % 16_384;
      if (look.rows.get(row)?.height !== undefined) continue;
      const font = fullFont(style, book);
      let lines = 1;
      const cell = cells.get(at);
      if (style.wrap && cell) {
        const width = (columnSizes.get(column) ?? look.defaultColumnWidth) - 2 * CELL_PADDING;
        const text = look.shown.get(at)?.text ?? cell.value;
        lines = wrappedLines(text, canvasFont(font, points), Math.max(1, width));
      }
      const height = rowHeightFor(font.size ?? points, lines);
      if (height > (grown.get(row) ?? look.defaultRowHeight)) grown.set(row, height);
    }
    for (const [row, height] of grown) rowSizes.set(row, height);
    for (const [row, each] of look.rows) {
      if (each.hidden) rowSizes.set(row, 0);
      else if (each.height !== undefined) rowSizes.set(row, each.height);
    }
  } else {
    for (const [column, width] of csvWidths(sheet, MAX_COLUMNS, measure))
      columnSizes.set(column, width);
  }
  const frozen = look?.frozen ?? { rows: 0, columns: 0 };
  return {
    cells,
    look,
    book,
    css,
    merges,
    rowSizes,
    columnSizes,
    defaultRow: look?.defaultRowHeight ?? CSV_ROW_HEIGHT,
    defaultColumn: look?.defaultColumnWidth ?? 96,
    usedRows: Math.max(sheet.rowCount, look?.extent.rows ?? 0, frozen.rows, 1),
    usedColumns: Math.min(
      MAX_COLUMNS,
      Math.max(sheet.columnCount, look?.extent.columns ?? 0, frozen.columns, 1),
    ),
    frozen,
    gridlines: look?.showGridLines ?? true,
    points,
    widths: new Map(),
  };
}

/** The style index of a cell: its own, else its row's, else its column's. */
function styleIndexAt(model: Model, row: number, column: number): number {
  const look = model.look;
  if (!look) return 0;
  return (
    look.styles.get(cellIndex(row, column)) ??
    (model.cells.has(cellIndex(row, column))
      ? 0
      : (look.rows.get(row)?.style ?? look.columns.get(column)?.style ?? 0))
  );
}

/** An edge as a CSS border, or the gridline as an inset shadow. */
function edgeCss(edge: Edge, side: "right" | "bottom", css: CSSProperties, shadows: string[]) {
  if (edge === "grid") {
    shadows.push(
      side === "right" ? "inset -1px 0 0 var(--grid-line)" : "inset 0 -1px 0 var(--grid-line)",
    );
  } else if (edge) {
    css[side === "right" ? "borderRight" : "borderBottom"] = borderCss(edge);
  }
}

/** Rows not drawn, above or below the view: one empty row of their height. */
function Spacer({ height, columns }: { height: number; columns: number }) {
  return height > 0 ? (
    <tr aria-hidden>
      <td colSpan={columns} className="viewer-grid-spacer" style={{ height }} />
    </tr>
  ) : null;
}

function Grid({
  sheet,
  doc,
  book,
  units,
  headerRow: sheetHeaderRow,
  highlighted,
  quoteOf,
  mark,
  scrollTo,
  worked,
}: {
  sheet: Sheet;
  doc: Document;
  book: WorkbookLayout | null;
  units: readonly TextUnit[];
  headerRow: number | null;
  highlighted: ReadonlySet<string> | null;
  /** Which of the quotes opened together each highlighted cell is of (`useQuoteSteps`). */
  quoteOf: ReadonlyMap<string, readonly number[]> | null;
  mark: ReturnType<typeof quoteMarkOf>;
  scrollTo: ScrollRequest | null;
  /** The values worked out for formulas the file saved no result for, by `cellIndex`; null while read. */
  worked: ReadonlyMap<number, string> | null;
}) {
  const t = useT();
  const step = useContext(QuoteStepContext);
  const scroller = useRef<HTMLDivElement>(null);
  const table = useRef<HTMLTableElement>(null);
  const [view, setView] = useState({ top: 0, height: 600, left: 0, width: 600 });
  const [place, setPlace] = useState<MarkPlace | null>(null);
  const [pick, setPick] = useState<{
    anchor: { row: number; column: number };
    focus: { row: number; column: number };
  } | null>(null);
  const [menuAnchor, setMenuAnchor] = useState<VirtualElement | null>(null);
  const keys = useRef<HTMLButtonElement>(null);
  const { measured, onSize: measuredMark } = useMarkMeasure(mark);
  const gutter = measured ? markGutter(measured, view.width - ROW_HEADER_WIDTH) : 0;
  /** The scroll asked for last: an opening's, or a step's to a quote in rows not drawn. */
  const applied = useRef<ScrollRequest | null>(null);
  const model = useMemo(() => buildModel(sheet, book), [sheet, book]);
  const csv = model.look === null;
  // As over words, no Ask with no AI of the User's to take it (#3764).
  const noAi = useNoAiConnected();
  const askable = !noAi;
  const sheetUnits = useMemo(
    () => (csv ? units : units.filter((unit) => (unit.label?.sheet ?? "") === sheet.name)),
    [units, csv, sheet.name],
  );
  /**
   * A cell's text as the sheet shows it: what the file saved, or else what IncarnaMind worked out
   * (#3963). The range's Citation is checked against its stored rows (`rangeParts`).
   */
  const cellValue = useCallback(
    (row: number, column: number) => {
      const at = cellIndex(row, column);
      return model.cells.get(at)?.value ?? worked?.get(at) ?? "";
    },
    [model, worked],
  );
  const activeRange = useMemo(
    () =>
      pick ? rangeBetween(pick.anchor, pick.focus, csv ? null : sheet.name, sheetHeaderRow) : null,
    [pick, csv, sheet.name, sheetHeaderRow],
  );
  const activeTable = useMemo(() => {
    if (!activeRange) return null;
    const table = rangeTable(activeRange, cellValue);
    if (activeRange.fromColumn > 0) {
      table.rowLabels = [];
      for (let row = activeRange.fromRow; row <= activeRange.toRow; row++) {
        table.rowLabels.push(cellValue(row, 0));
      }
    }
    return table;
  }, [activeRange, cellValue]);
  const activeParts = useMemo(
    () => (activeRange ? rangeParts(activeRange, sheetUnits) : []),
    [activeRange, sheetUnits],
  );
  const rangeSelection = useMemo(
    () =>
      activeRange && activeTable
        ? { document: doc, range: activeRange, table: activeTable, parts: activeParts }
        : null,
    [doc, activeRange, activeTable, activeParts],
  );
  const activeSize = activeRange ? rangeSize(activeRange, t).text : "";
  const pickRef = useRef(pick);
  pickRef.current = pick;
  const citationPick = usePickIn(doc.id);
  // The range's actions stay in ⌘K while it is selected, whether its menu is open or not (#118).
  const rangeActions = useMemo(
    () =>
      rangeSelection
        ? {
            ...citeRangeAction(rangeSelection, citationPick),
            ...(askable && { ask: () => void askAboutRange(rangeSelection) }),
            addToNote: () => void addRangeToNote(rangeSelection),
            copy: () => void copyRange(rangeSelection),
          }
        : null,
    [rangeSelection, askable, citationPick],
  );
  useViewerHandle("range", rangeActions);

  // As in Excel, empty rows and columns fill the view past the sheet's last ones; a wide
  // sheet gets room past its last column for a Citation's mark beside it.
  const columns = useMemo(() => {
    const used = new Axis(0, model.usedColumns, model.defaultColumn, model.columnSizes);
    const room = view.width - ROW_HEADER_WIDTH - used.total;
    const more = Math.max(
      Math.ceil(gutter / model.defaultColumn),
      room > 0 ? Math.ceil(room / model.defaultColumn) : 0,
    );
    return new Axis(
      0,
      Math.min(MAX_COLUMNS, model.usedColumns + more),
      model.defaultColumn,
      model.columnSizes,
    );
  }, [model, view.width, gutter]);
  const rows = useMemo(() => {
    const used = new Axis(1, model.usedRows, model.defaultRow, model.rowSizes);
    // A long sheet gets rows past its last too, so a Citation to its last rows scrolls them a
    // third of the way down, not to the bottom edge under the scrollbar (#974).
    const body = view.height - HEADER_HEIGHT;
    const more = Math.ceil(Math.max(body - used.total, (body * 2) / 3) / model.defaultRow);
    return new Axis(1, model.usedRows + more, model.defaultRow, model.rowSizes);
  }, [model, view.height]);
  // Columns are drawn as rows are: those in view and a few past it, after the frozen ones and any
  // merge that runs on from them, which stay drawn. A Citation's cells stay drawn while their mark
  // beside them is in view.
  const pinned = useMemo(() => {
    let end = model.frozen.columns;
    if (end === 0) return end;
    for (const merge of [...new Set(model.merges.values())].sort((a, b) => a.left - b.left)) {
      if (merge.left < end) end = Math.max(end, merge.right + 1);
    }
    return Math.min(end, columns.last + 1);
  }, [model, columns]);
  const markReach = measured?.full ?? 0;
  // A cited page drawn to save it (#133) draws every column, so its area still runs to the cited
  // rows' last column with something in it, however far past the window that is.
  const capturing = useContext(CitedAreaContext) !== null;
  const firstColumn = capturing
    ? pinned
    : Math.max(pinned, columns.indexAt(view.left - markReach) - COLUMN_OVERSCAN);
  const lastColumn = capturing
    ? columns.last
    : Math.min(columns.last, columns.indexAt(view.left + view.width + markReach) + COLUMN_OVERSCAN);
  const gapWidth = columns.start(firstColumn) - columns.start(pinned);
  const tailWidth = columns.total - columns.start(Math.max(lastColumn, pinned - 1) + 1);
  /** The columns drawn, and where those around the view start when a gap is drawn before them. */
  const { shownColumns, gapAt } = useMemo(() => {
    const ahead = columns.visible(0, pinned - 1);
    return {
      shownColumns: [...ahead, ...columns.visible(firstColumn, lastColumn)],
      gapAt: gapWidth > 0 ? ahead.length : -1,
    };
  }, [columns, pinned, firstColumn, lastColumn, gapWidth]);
  const frozenRows = useMemo(
    () => rows.visible(1, Math.min(model.frozen.rows, rows.last)),
    [rows, model.frozen.rows],
  );

  const highlightedRows = useMemo(() => {
    const cited = new Set<number>();
    for (const key of highlighted ?? []) {
      const row = parseCellRef(key.slice(key.lastIndexOf("!") + 1))?.row;
      if (row !== undefined) cited.add(row);
    }
    return cited;
  }, [highlighted]);

  const updateView = useCallback(() => {
    const element = scroller.current;
    if (!element) return;
    setView((previous) =>
      previous.top === element.scrollTop &&
      previous.height === element.clientHeight &&
      previous.left === element.scrollLeft &&
      previous.width === element.clientWidth
        ? previous
        : {
            top: element.scrollTop,
            height: element.clientHeight,
            left: element.scrollLeft,
            width: element.clientWidth,
          },
    );
  }, []);
  useLayoutEffect(() => {
    updateView();
    const element = scroller.current;
    if (!element) return;
    const observer = new ResizeObserver(updateView);
    observer.observe(element);
    return () => observer.disconnect();
  }, [updateView]);

  // Scroll the cited rows into view a third of the way down, below any frozen rows, and
  // across to their columns, as far as a merged cell among them reaches. It waits for the view's
  // own size, as the rows past the sheet's last are counted from it, and for the mark's width.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || !scrollTo || applied.current === scrollTo) return;
    if (view.height !== element.clientHeight || view.width !== element.clientWidth) return;
    if (mark && !measured) return;
    applied.current = scrollTo;
    const frozenHeight = rows.start(model.frozen.rows + 1);
    const body = element.clientHeight - HEADER_HEIGHT - frozenHeight;
    const headers = { height: HEADER_HEIGHT, width: ROW_HEADER_WIDTH };
    if (scrollTo.soft && cellsInView(element, scrollTo, { rows, columns }, model.frozen, headers))
      return;
    element.scrollTop = Math.max(0, rows.start(scrollTo.top) - frozenHeight - body / 3);
    let right = scrollTo.right;
    for (let row = scrollTo.top; row <= scrollTo.bottom; row++) {
      for (let column = scrollTo.left; column <= scrollTo.right; column++) {
        right = Math.max(right, model.merges.get(cellIndex(row, column))?.right ?? right);
      }
    }
    element.scrollLeft = scrollAcross(
      {
        left: columns.start(scrollTo.left),
        right: columns.start(Math.min(right, columns.last) + 1),
      },
      columns.start(model.frozen.columns),
      element.clientWidth - ROW_HEADER_WIDTH,
      gutter,
    );
    updateView();
  }, [
    scrollTo,
    updateView,
    rows,
    columns,
    model.frozen,
    model.merges,
    view,
    mark,
    measured,
    gutter,
  ]);

  /** The cell under a pointer or an event's target, if it is one of the grid's. */
  const cellAt = useCallback((target: EventTarget | null) => {
    if (!(target instanceof Element)) return null;
    const td = target.closest<HTMLElement>("td[data-ref]");
    if (!td || !scroller.current?.contains(td)) return null;
    const ref = parseCellRef(td.dataset.ref ?? "");
    return ref ? { row: ref.row, column: ref.column } : null;
  }, []);
  const openMenu = useCallback((current: NonNullable<typeof pick>) => {
    // Under the cell the range started at, as a sheet's menu opens where the selection began (#118),
    // or, scrolled out of view, the one it ends at: the menu hides while its cell is out of view.
    const view = scroller.current?.getBoundingClientRect();
    const rect = [current.anchor, current.focus]
      .map(({ row, column }) =>
        table.current
          ?.querySelector<HTMLElement>(`td[data-ref="${columnName(column)}${row}"]`)
          ?.getBoundingClientRect(),
      )
      .find(
        (each) =>
          each &&
          view &&
          each.right > view.left &&
          each.left < view.right &&
          each.bottom > view.top &&
          each.top < view.bottom,
      );
    const place = rect ?? view;
    if (place) setMenuAnchor({ getBoundingClientRect: () => place });
  }, []);
  // The range stays drawn after the mouse comes up; its menu opens when the drag was one, or with Shift.
  const [dragging, setDragging] = useState(false);
  const dragMoved = useRef(false);
  const pickedWithKeys = useRef(false);
  useEffect(() => {
    if (!dragging) return;
    const onUp = () => {
      setDragging(false);
      const current = pickRef.current;
      if (current && dragMoved.current) openMenu(current);
      dragMoved.current = false;
    };
    window.addEventListener("pointerup", onUp);
    return () => window.removeEventListener("pointerup", onUp);
  }, [dragging, openMenu]);
  const onPointerDown = (event: ReactPointerEvent) => {
    if (event.button !== 0) return;
    const cell = cellAt(event.target);
    if (!cell) return;
    // Cells are selected, not the words in them.
    event.preventDefault();
    keys.current?.focus();
    pickedWithKeys.current = false;
    const anchor = event.shiftKey && pick ? pick.anchor : cell;
    setPick({ anchor, focus: cell });
    setMenuAnchor(null);
    dragMoved.current = event.shiftKey;
    setDragging(true);
  };
  const onPointerMove = (event: ReactPointerEvent) => {
    if (!dragging || event.buttons === 0) return;
    const cell = cellAt(window.document.elementFromPoint(event.clientX, event.clientY));
    if (!cell) return;
    dragMoved.current = true;
    pickedWithKeys.current = false;
    setPick((before) =>
      before && (before.focus.row !== cell.row || before.focus.column !== cell.column)
        ? { ...before, focus: cell }
        : before,
    );
  };
  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (window.document.activeElement !== keys.current) return;
    const steps: Record<string, [number, number]> = {
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
    };
    const step = steps[event.key];
    if (step) {
      event.preventDefault();
      const base = pick?.focus ?? { row: Math.max(1, rows.indexAt(view.top)), column: 0 };
      const next = {
        row: Math.min(Math.max(1, base.row + step[0]), model.usedRows),
        column: Math.min(Math.max(0, base.column + step[1]), Math.max(0, model.usedColumns - 1)),
      };
      pickedWithKeys.current = true;
      setPick((before) => ({
        anchor: event.shiftKey ? (before?.anchor ?? base) : next,
        focus: next,
      }));
      setMenuAnchor(null);
      return;
    }
    const command = event.metaKey || event.ctrlKey;
    if (pick && (event.key === "Enter" || (command && event.key === "/"))) {
      event.preventDefault();
      openMenu(pick);
      return;
    }
    if (event.key === "Escape") {
      if (menuAnchor) setMenuAnchor(null);
      else setPick(null);
    }
  };
  // A cell picked is brought into view, drawn yet or not, as little as it takes, a merged cell by
  // its whole extent. One moved to with the arrows comes out from under the headers and frozen
  // panes too; one picked with the pointer, which is on it already, doesn't.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only as the cell moves, not the view
  useLayoutEffect(() => {
    const focus = pick?.focus;
    const element = scroller.current;
    if (!focus || !element) return;
    const merge = model.merges.get(cellIndex(focus.row, focus.column));
    const byKeys = pickedWithKeys.current;
    const left = merge?.left ?? focus.column;
    const right = Math.min(merge?.right ?? focus.column, columns.last);
    if (left >= model.frozen.columns) {
      const held = columns.start(model.frozen.columns);
      element.scrollLeft = scrollToShow(
        element.scrollLeft,
        ROW_HEADER_WIDTH + columns.start(left),
        ROW_HEADER_WIDTH + columns.start(right + 1),
        byKeys ? ROW_HEADER_WIDTH + held : 0,
        element.clientWidth,
      );
    }
    const top = merge?.top ?? focus.row;
    const bottom = Math.min(merge?.bottom ?? focus.row, rows.last);
    if (top > model.frozen.rows) {
      const held = rows.start(model.frozen.rows + 1);
      element.scrollTop = scrollToShow(
        element.scrollTop,
        HEADER_HEIGHT + rows.start(top),
        HEADER_HEIGHT + rows.start(bottom + 1),
        byKeys ? HEADER_HEIGHT + held : 0,
        element.clientHeight,
      );
    }
    updateView();
  }, [pick?.focus]);

  const firstBody = model.frozen.rows + 1;
  const first = Math.max(firstBody, rows.indexAt(view.top) - OVERSCAN);
  const last = Math.min(rows.last, rows.indexAt(view.top + view.height) + OVERSCAN);

  // The Citation's mark, outside the quote's cells and never over them (#974).
  // biome-ignore lint/correctness/useExhaustiveDependencies: placed again as the view moves
  useLayoutEffect(() => {
    const grid = table.current;
    const box = grid?.parentElement;
    if (!grid || !box || !mark || !measured || !highlighted) {
      setPlace(null);
      return;
    }
    const marked = [...grid.querySelectorAll<HTMLElement>(`td${CURRENT_QUOTE}`)];
    if (marked.length === 0) {
      setPlace(null);
      return;
    }
    const origin = box.getBoundingClientRect();
    const boxes = marked.map((cell) => {
      const rect = cell.getBoundingClientRect();
      return {
        left: rect.left - origin.left,
        top: rect.top - origin.top,
        right: rect.right - origin.left,
        bottom: rect.bottom - origin.top,
      };
    });
    const cited = {
      left: Math.min(...boxes.map((each) => each.left)),
      top: Math.min(...boxes.map((each) => each.top)),
      right: Math.max(...boxes.map((each) => each.right)),
      bottom: Math.max(...boxes.map((each) => each.bottom)),
    };
    const firstRow = boxes.filter((each) => each.top === cited.top);
    setPlace(
      placeSheetMark(
        cited,
        { top: cited.top, bottom: Math.min(...firstRow.map((each) => each.bottom)) },
        {
          left: view.left + ROW_HEADER_WIDTH + columns.start(model.frozen.columns),
          top: view.top + HEADER_HEIGHT + rows.start(model.frozen.rows + 1),
          right: view.left + view.width,
          bottom: view.top + view.height,
        },
        { ...measured, height: MARK_HEIGHT },
      ),
    );
  }, [mark, highlighted, first, last, view, measured, rows, columns, model.frozen, step]);

  const styleOf = (row: number, column: number): CellStyle | undefined =>
    model.book?.styles[styleIndexAt(model, row, column)];

  /** The cell at a place, and what it shows. */
  const contentOf = (row: number, column: number) => {
    const at = cellIndex(row, column);
    const cell = model.cells.get(at);
    const shown = model.look?.shown.get(at);
    return { at, cell, shown, text: shown?.text ?? cell?.value ?? "" };
  };

  /** Whether text may spill over this cell from the left: empty, unmerged, plain. */
  const spillable = (row: number, column: number) => {
    const at = cellIndex(row, column);
    if (model.cells.has(at) || model.merges.has(at) || model.look?.noValue.has(at)) return false;
    const style = styleOf(row, column);
    return !style?.fill && !style?.border.left && !style?.border.right;
  };

  /**
   * What the cell at `row`, `column` shows and how far right it reaches: across its merge, or over
   * the empty cells its text runs on over, as Excel draws it, whether those are drawn or not.
   */
  const layoutOf = (row: number, column: number, merge: Merge | undefined) => {
    const { at, cell, shown, text } = contentOf(row, column);
    const style = styleOf(row, column);
    const font = fullFont(style, model.book);
    const horizontal = style?.horizontal ?? "general";
    const wraps = style?.wrap || horizontal === "justify" || horizontal === "distributed";
    // A formula the file saved no result for shows what IncarnaMind worked out, never 0 (#1514, #3963).
    const unsaved = !csv && !cell && (model.look?.noValue.has(at) ?? false);
    const workedOut = unsaved ? worked?.get(at) : undefined;
    // One it couldn't work out is a dash, its words on hover, however many a sheet holds.
    const unworked = unsaved && worked !== null && workedOut === undefined;
    const numeric = cell?.numeric ?? (workedOut !== undefined && NUMBER_LIKE.test(workedOut));
    let right = merge ? merge.right : column;
    let width = columns.start(Math.min(right, columns.last) + 1) - columns.start(column);
    const runOn = (further: (over: number) => boolean) => {
      for (let over = right + 1; over <= columns.last; over++) {
        if (columns.size(over) === 0) continue;
        if (!further(over) || !spillable(row, over)) break;
        width += columns.size(over);
        right = over;
      }
    };
    let display = unworked ? "\u2014" : (workedOut ?? text);
    if (!csv && cell && !merge && text) {
      const measured = model.widths.get(at) ?? measure(text, canvasFont(font, model.points));
      model.widths.set(at, measured);
      const room = width - 2 * CELL_PADDING;
      if (numeric && measured > room) {
        // A number too wide for its column shows as "####".
        display = "#".repeat(
          Math.max(1, Math.floor(room / measure("#", canvasFont(font, model.points)))),
        );
      } else if (
        !numeric &&
        !wraps &&
        (horizontal === "general" || horizontal === "left") &&
        measured > room &&
        column >= model.frozen.columns
      ) {
        // Text runs on over the empty cells to its right.
        runOn(() => width - 2 * CELL_PADDING < measured);
      } else if (horizontal === "centerContinuous" && column >= model.frozen.columns) {
        // Centred across the empty cells to its right that are centred across too.
        runOn((over) => styleOf(row, over)?.horizontal === "centerContinuous");
      }
    }
    return {
      column,
      at,
      cell,
      shown,
      text,
      style,
      font,
      horizontal,
      wraps,
      numeric,
      display,
      unworked,
      right,
      width,
    };
  };

  /** The cell before `column` whose text runs on into it, when the columns between aren't drawn. */
  const carriedInto = (row: number, column: number) => {
    if (!spillable(row, column)) return null;
    let source = column - 1;
    while (
      source >= model.frozen.columns &&
      (columns.size(source) === 0 || spillable(row, source))
    ) {
      source--;
    }
    if (source < model.frozen.columns || model.merges.has(cellIndex(row, source))) return null;
    const layout = layoutOf(row, source, undefined);
    return layout.right >= column ? layout : null;
  };

  const drawRow = (row: number, frozen: boolean): ReactNode => {
    const height = rows.size(row);
    const tds: ReactNode[] = [];
    const around = shownColumns[gapAt];
    const carried = around === undefined ? null : carriedInto(row, around);
    for (let index = 0; index < shownColumns.length; index++) {
      const column = shownColumns[index] as number;
      if (index === gapAt) tds.push(<td key="gap" aria-hidden className="viewer-grid-spacer" />);
      // The run of columns drawn without a gap that this one is in.
      const from = index < gapAt ? 0 : Math.max(gapAt, 0);
      const to = index < gapAt ? gapAt : shownColumns.length;
      const merge = model.merges.get(cellIndex(row, column));
      // A merged range is drawn once, from its first row and column drawn (or its first frozen row).
      const anchorRow = merge ? (frozen ? merge.top : Math.max(merge.top, first)) : row;
      const anchorColumn = merge ? Math.max(merge.left, shownColumns[from] ?? 0) : column;
      if (merge && (column !== anchorColumn || row !== anchorRow)) continue;
      const top = merge ? merge.top : row;
      // Text that runs on from a column not drawn is drawn from the first one that is.
      const layout =
        index === gapAt && carried ? carried : layoutOf(top, merge?.left ?? column, merge);
      const { at, shown, text, style, font, horizontal, wraps, numeric, display } = layout;
      const { unworked, right, width } = layout;
      const leftmost = layout.column;
      const ref = `${columnName(leftmost)}${top}`;
      const isHighlighted = highlighted?.has(cellKey(sheet.name, ref)) ?? false;
      // A cell two quotes share shows as the one the viewer is on.
      const of = isHighlighted ? (quoteOf?.get(cellKey(sheet.name, ref)) ?? []) : [];
      const quote = of.includes(step) ? step : of[0];
      const isPicked = activeRange !== null && isInRange(activeRange, top, leftmost);

      // Its extent: the columns drawn it covers, and merged rows in view.
      let spanColumns = 1;
      while (index + spanColumns < to && (shownColumns[index + spanColumns] as number) <= right) {
        spanColumns++;
      }
      // A kept column whose text runs on past the gap is out of view: its text is drawn after the
      // gap only, so the cell is drawn once.
      if (index < gapAt && carried?.column === leftmost) {
        tds.push(
          <td
            key={column}
            aria-hidden
            className="viewer-grid-spacer"
            colSpan={spanColumns > 1 ? spanColumns : undefined}
          />,
        );
        index += spanColumns - 1;
        continue;
      }
      let spanRows = 1;
      let boxHeight = height;
      let bottom = row;
      if (merge) {
        const lastRow = frozen
          ? Math.min(merge.bottom, model.frozen.rows)
          : Math.min(merge.bottom, last);
        const mergedRows = rows.visible(anchorRow, lastRow);
        spanRows = Math.max(1, mergedRows.length);
        boxHeight = mergedRows.reduce((sum, each) => sum + rows.size(each), 0);
        bottom = merge.bottom;
      }

      const css: CSSProperties = {};
      const shadows: string[] = [];
      if (!csv || style) Object.assign(css, model.css[styleIndexAt(model, top, leftmost)]);
      const edges = cellEdges(
        style,
        styleOf(top, right + 1),
        styleOf(bottom + 1, leftmost),
        model.gridlines,
      );
      edgeCss(edges.right, "right", css, shadows);
      edgeCss(edges.bottom, "bottom", css, shadows);
      if (column === 0 && style?.border.left) css.borderLeft = borderCss(style.border.left);
      if (top === 1 && style?.border.top) css.borderTop = borderCss(style.border.top);
      if (frozen && row === model.frozen.rows) shadows.push("inset 0 -1px 0 var(--grid-freeze)");
      if (column === model.frozen.columns - 1) shadows.push("inset -1px 0 0 var(--grid-freeze)");
      if (isHighlighted && css.background) {
        // A filled cell keeps its fill, washed over.
        shadows.push("inset 0 0 0 9999px var(--quote-overlay)");
      }
      if (isPicked && activeRange) {
        // The range's edge is drawn on its cells, and the cells washed under it (#118).
        if (top === activeRange.fromRow) shadows.push("inset 0 2px 0 var(--color-accent)");
        if (bottom === activeRange.toRow) shadows.push("inset 0 -2px 0 var(--color-accent)");
        if (column === activeRange.fromColumn) shadows.push("inset 2px 0 0 var(--color-accent)");
        if (right === activeRange.toColumn) shadows.push("inset -2px 0 0 var(--color-accent)");
        shadows.push("inset 0 0 0 9999px var(--selection-overlay)");
      }
      if (shadows.length > 0) css.boxShadow = shadows.join(", ");
      else if (!csv) css.boxShadow = "none";
      // Frozen panes stay put as the rest scrolls under them.
      const sticky = frozen || column < model.frozen.columns;
      if (sticky) {
        css.position = "sticky";
        if (frozen) css.top = HEADER_HEIGHT + rows.start(row);
        if (column < model.frozen.columns) css.left = ROW_HEADER_WIDTH + columns.start(column);
        css.zIndex = frozen && column < model.frozen.columns ? 4 : frozen ? 3 : 2;
        if (!css.background) {
          css.background = isHighlighted
            ? "var(--quote-wash)"
            : isPicked
              ? "var(--selection-wash)"
              : "var(--color-sheet)";
        }
      }

      const borderRight = edges.right && edges.right !== "grid" ? borderWidth(edges.right) : 0;
      const borderBottom = edges.bottom && edges.bottom !== "grid" ? borderWidth(edges.bottom) : 0;
      const centred = model.look?.centred.has(at) ?? false;
      const align =
        horizontal === "general"
          ? centred
            ? "center"
            : numeric
              ? "right"
              : "left"
          : horizontal === "centerContinuous"
            ? "center"
            : horizontal === "fill"
              ? "left"
              : horizontal === "distributed"
                ? "justify"
                : horizontal;
      const vertical = style?.vertical ?? "bottom";
      const indent = (style?.indent ?? 0) * INDENT;
      const boxStyle: CSSProperties = {
        height: Math.max(0, boxHeight - borderBottom),
        width: Math.max(0, width - borderRight),
        justifyContent:
          vertical === "top" ? "flex-start" : vertical === "center" ? "center" : "flex-end",
        textAlign: align as CSSProperties["textAlign"],
        paddingLeft: CELL_PADDING + (align === "left" ? indent : 0),
        paddingRight: CELL_PADDING + (align === "right" ? indent : 0),
        whiteSpace: wraps ? "pre-wrap" : "nowrap",
        // Drawn from a later column than its own: placed where its own would put it.
        ...(column > leftmost && { marginLeft: columns.start(leftmost) - columns.start(column) }),
      };
      if (shown?.color) css.color = shown.color;
      const note = model.look?.notes.get(at);
      tds.push(
        <td
          key={column}
          aria-colindex={leftmost + 2}
          data-ref={ref}
          data-row={top}
          data-quote-highlight={isHighlighted ? "" : undefined}
          {...quoteIndexProps(quote)}
          data-selected={isPicked ? "" : undefined}
          rowSpan={spanRows > 1 ? spanRows : undefined}
          colSpan={spanColumns > 1 ? spanColumns : undefined}
          title={note ?? (unworked ? t("sheet.noSavedValue") : undefined)}
          aria-label={unworked ? t("sheet.noSavedValue") : undefined}
          className={`${csv && numeric ? "viewer-cell--number" : ""} ${isHighlighted ? `viewer-cell--quote${quoteClass(quote, step)}` : ""} ${note ? "viewer-cell--note" : ""} ${unworked ? "viewer-cell--unsaved" : ""}`}
          style={css}
        >
          {csv ? (
            display
          ) : (
            <div className="viewer-cell-box" style={boxStyle}>
              <CellText
                text={display}
                fill={display === text ? shown?.fill : undefined}
                runs={display === text ? model.look?.runs.get(at) : undefined}
                rotation={style?.rotation}
                font={font}
              />
            </div>
          )}
        </td>,
      );
      // The columns its text spilled over are drawn by it (a merge's are skipped above).
      if (!merge) index += spanColumns - 1;
    }
    if (tailWidth > 0) tds.push(<td key="tail" aria-hidden className="viewer-grid-spacer" />);
    const headerCss: CSSProperties | undefined = frozen
      ? { top: HEADER_HEIGHT + rows.start(row), zIndex: 7 }
      : undefined;
    return (
      <tr key={row} aria-rowindex={row + 1} style={{ height }}>
        <th
          scope="row"
          aria-colindex={1}
          className={highlightedRows.has(row) ? "viewer-row--cited" : undefined}
          data-row-header={row}
          data-quote-skip=""
          style={headerCss}
        >
          {row}
        </th>
        {tds}
      </tr>
    );
  };

  const bodyRows: ReactNode[] = [];
  for (const row of rows.visible(first, last)) bodyRows.push(drawRow(row, false));
  const spannedColumns = shownColumns.length + 1 + (gapAt >= 0 ? 1 : 0) + (tailWidth > 0 ? 1 : 0);
  const style = {
    "--grid-width": `${ROW_HEADER_WIDTH + columns.total}px`,
  } as CSSProperties;
  const grid = (
    <div
      ref={scroller}
      data-testid="viewer-grid"
      data-gridlines={model.gridlines ? undefined : "off"}
      data-frozen={
        model.frozen.rows || model.frozen.columns
          ? `${model.frozen.rows},${model.frozen.columns}`
          : undefined
      }
      role="application"
      aria-label={t("viewer.sheet.grid", { name: sheet.name || doc.name })}
      onScroll={updateView}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      className={`viewer-grid-scroll min-h-0 flex-1 overflow-auto ${csv ? "" : "viewer-grid-scroll--styled"}`}
    >
      <button
        ref={keys}
        type="button"
        data-testid="viewer-grid-keys"
        aria-label={t("viewer.sheet.grid", { name: sheet.name || doc.name })}
        onKeyDown={onKeyDown}
        className="sr-only"
      >
        {t("viewer.selection.range")}
      </button>
      <span className="sr-only" role="status" data-testid="viewer-selection-announce">
        {activeRange ? `${t("viewer.selection.range")} · ${activeSize}` : ""}
      </span>
      <div className="relative w-max" style={style}>
        <table
          ref={table}
          aria-rowcount={rows.count + 1}
          aria-colcount={columns.count + 1}
          className={`viewer-grid ${csv ? "" : "viewer-grid--styled"}`}
        >
          <colgroup>
            <col style={{ width: ROW_HEADER_WIDTH }} />
            {shownColumns.flatMap((column, index) => [
              ...(index === gapAt ? [<col key="gap" style={{ width: gapWidth }} />] : []),
              <col key={column} style={{ width: columns.size(column) }} />,
            ])}
            {tailWidth > 0 && <col style={{ width: tailWidth }} />}
          </colgroup>
          <thead>
            <tr aria-rowindex={1}>
              <td className="viewer-grid-corner" aria-colindex={1} />
              {shownColumns.flatMap((column, index) => [
                ...(index === gapAt
                  ? [<td key="gap" aria-hidden className="viewer-grid-spacer" />]
                  : []),
                <th
                  key={column}
                  scope="col"
                  aria-colindex={column + 2}
                  style={
                    column < model.frozen.columns
                      ? { left: ROW_HEADER_WIDTH + columns.start(column), zIndex: 9 }
                      : undefined
                  }
                >
                  {columnName(column)}
                </th>,
              ])}
              {tailWidth > 0 && <td aria-hidden className="viewer-grid-spacer" />}
            </tr>
          </thead>
          <tbody>
            {frozenRows.map((row) => drawRow(row, true))}
            <Spacer height={rows.start(first) - rows.start(firstBody)} columns={spannedColumns} />
            {bodyRows}
            <Spacer height={rows.total - rows.start(last + 1)} columns={spannedColumns} />
          </tbody>
        </table>
        {model.look?.drawings.map((drawing, index) => (
          <Drawing
            // biome-ignore lint/suspicious/noArrayIndexKey: the drawings never reorder
            key={index}
            drawing={drawing}
            rows={rows}
            columns={columns}
            label={t}
            // One anchored in the frozen panes lies over them, as it does in Excel.
            raised={
              drawing.from.row <= model.frozen.rows || drawing.from.column < model.frozen.columns
            }
          />
        ))}
        {mark && place && (
          <CitationMark
            mark={mark}
            room={place.label ? undefined : 0}
            onSize={measuredMark}
            style={{ top: place.top, left: place.left, zIndex: 5 }}
          />
        )}
        {mark && !place && !measured && (
          <CitationMark
            mark={mark}
            onSize={measuredMark}
            style={{ top: 0, left: 0, visibility: "hidden" }}
          />
        )}
      </div>
    </div>
  );
  return (
    <>
      {grid}
      {rangeSelection && menuAnchor && (
        <SheetSelectionMenu
          selection={rangeSelection}
          anchor={menuAnchor}
          size={activeSize}
          askable={askable}
          onClose={() => setMenuAnchor(null)}
        />
      )}
    </>
  );
}

/** A picture over the cells, or a placeholder for a chart or a picture that can't be shown. */
function Drawing({
  drawing,
  rows,
  columns,
  label,
  raised,
}: {
  drawing: SheetDrawing;
  rows: Axis;
  columns: Axis;
  label: ReturnType<typeof useT>;
  raised: boolean;
}) {
  const left = ROW_HEADER_WIDTH + columns.start(drawing.from.column) + drawing.from.x;
  const top = HEADER_HEIGHT + rows.start(drawing.from.row) + drawing.from.y;
  const right = drawing.to
    ? ROW_HEADER_WIDTH + columns.start(drawing.to.column) + drawing.to.x
    : left + (drawing.size?.width ?? 0);
  const bottom = drawing.to
    ? HEADER_HEIGHT + rows.start(drawing.to.row) + drawing.to.y
    : top + (drawing.size?.height ?? 0);
  const box: CSSProperties = {
    left,
    top,
    width: Math.max(1, right - left),
    height: Math.max(1, bottom - top),
    ...(raised ? { zIndex: 5 } : {}),
  };
  if (drawing.kind === "picture" && drawing.src) {
    return (
      <img
        src={drawing.src}
        alt={drawing.text ?? ""}
        data-testid="viewer-sheet-picture"
        className="viewer-sheet-drawing"
        style={box}
      />
    );
  }
  if (drawing.kind === "shape") {
    return (
      <div
        data-testid="viewer-sheet-shape"
        className="viewer-sheet-drawing viewer-sheet-shape"
        style={{ ...box, ...(drawing.fill ? { background: drawing.fill } : {}) }}
      >
        {drawing.text}
      </div>
    );
  }
  const kind =
    drawing.kind === "chart" ? label("viewer.sheet.chart") : label("viewer.sheet.picture");
  return (
    <div
      data-testid="viewer-sheet-placeholder"
      data-kind={drawing.kind}
      className="viewer-sheet-drawing viewer-sheet-placeholder"
      style={box}
    >
      <span className="viewer-sheet-placeholder-kind">{kind}</span>
      {drawing.text && <span className="viewer-sheet-placeholder-title">{drawing.text}</span>}
    </div>
  );
}
