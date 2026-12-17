/**
 * Excel (.xlsx) → sheets of cells, and Units of blocks of rows (see ./grid).
 *
 * Values are shown as Excel shows them: formulas give their last cached
 * result, numbers follow their cell's number format ("£350,200", "4.2%"),
 * dates become ISO dates, booleans TRUE and FALSE. Hidden sheets are left
 * out unless the read asks for them (#740). Rows the file strikes through or
 * hides are read, and named as such: the file sets them aside, often as an
 * older version of a row shown beside them (#1979). Sheets are read as a
 * stream of rows, so a huge sheet costs no more than the rows read: past
 * `MAX_ROWS` rows or `MAX_CELLS` cells in all, reading stops and the
 * workbook says it was cut short. Ported from the
 * office-formats spike, with streaming and number formats added.
 *
 * The sheet preview also asks for the workbook's look (`layout`), read in the
 * same pass: cell styles, rich text, row heights and column widths, hidden
 * rows and columns, frozen panes, gridlines, notes, pictures and charts, and
 * each value as Excel's own format shows it (./sheetLayout). Indexing never
 * asks for it.
 */
import { parseCellRef, type TextUnit, type WorkbookFacts } from "../../../shared/units";
import type { UnreadParts } from "../../api";
import { cellName, ERROR_CODES, moveFormula, parseFormula } from "../../workbooks/parse";
import { putWorkedValues } from "../../workbooks/worked";
import { type Cell, gridUnits, MAX_CELLS, MAX_ROWS, type Sheet, type Workbook } from "./grid";
import { displayNumber, displayText } from "./numberDisplay";
import { builtInFormat, formatNumber, generalNumber, isDateFormat } from "./numbers";
import { mainRootOf, OfficePackage, partOfType, relationshipOfType } from "./officePackage";
import {
  cellIndex,
  emptyLayout,
  type LayoutOptions,
  pointsToPixels,
  type SheetLayout,
  type TextRun,
  widthToPixels,
} from "./sheetLayout";
import {
  type ImageBudget,
  MAX_WORKBOOK_IMAGE_BYTES,
  readDrawings,
  readNotes,
} from "./xlsxDrawings";
import { readFont, readStyles, struckStyles, type WorkbookStyles } from "./xlsxStyles";
import {
  child,
  descendants,
  elements,
  is,
  parseXml,
  streamElements,
  textOf,
  type XmlElement,
} from "./xml";
import { openPackage } from "./zip";

/** The largest a sheet or the shared strings may inflate to while being read. */
const MAX_STREAMED_BYTES = 256 * 1024 * 1024;

/** The furthest column the preview's layout follows formatting to. */
const MAX_LAYOUT_COLUMNS = 512;

/** A rich-text string item's text: plain <t>, or runs <r><t>; phonetic hints (<rPh>) aren't text. */
const stringItem = (si: XmlElement) =>
  elements(si)
    .filter((each) => is(each, "t") || is(each, "r"))
    .map((each) => (is(each, "t") ? textOf(each) : textOf(child(each, "t") ?? each)))
    .join("");

/** A string item's runs, when they have fonts of their own; undefined for plain text. */
function stringRuns(si: XmlElement, styles: WorkbookStyles): TextRun[] | undefined {
  const runs = elements(si).filter((each) => is(each, "r"));
  if (!runs.some((run) => child(run, "rPr"))) return undefined;
  return runs.map((run) => {
    const properties = child(run, "rPr");
    const text = textOf(child(run, "t") ?? run);
    return properties ? { text, font: readFont(properties, styles.color) } : { text };
  });
}

export interface Limits {
  rows: number;
  cells: number;
}

/** What the reading of a cell found: its indexed value, and what its look needs. */
interface ReadCell extends Pick<Cell, "value" | "numeric" | "raw"> {
  /** The cell's type: n, s, inlineStr, str, b, e or d. */
  type: string;
  number?: number;
  /** A shared string's index. */
  shared?: number;
  /** A number shown as a date: its value is ISO text, its number the serial. */
  date?: true;
}

/** The parts the elements of a sheet's stream are read from. */
const SHEET_PARTS = ["sheetPr", "col", "row", "mergeCell", "autoFilter"];
const LAYOUT_PARTS = [...SHEET_PARTS, "sheetView", "sheetFormatPr", "drawing"];

/** An XML boolean, as Excel ("1") and LibreOffice ("true") write one. */
const flagOn = (value: string | undefined): boolean => value === "1" || value === "true";

/** What a sheet's rows need beside them to settle which it sets aside (`setAsideRows`). */
interface RowFacts {
  /** Rows hidden by hand or by a filter, not by a collapsed group. */
  hidden: readonly number[];
  /** Rows some of whose cells are struck through: the columns of those that aren't. */
  partlyStruck: ReadonlyMap<number, readonly number[]>;
  /** Rows every cell of which is struck through: the columns that hold a value. */
  struckColumns: ReadonlyMap<number, readonly number[]>;
  /** The sheet says a filter hides some of its rows (`<sheetPr filterMode>`). */
  filterMode: boolean;
  /** The sheet's AutoFilter and its Tables', each with a criterion: the ranges they filter. */
  filters: readonly XmlElement[];
}

/**
 * Settles the rows a sheet sets aside, once its merges and filters are read (they follow its
 * rows). A row struck through but for its revision's label is struck through: the label is
 * merged down beside the rows, or written once above struck rows that leave its column empty. A
 * row a filter hides is a current row the filter doesn't match: one inside a filter's range, or
 * any hidden row when the sheet says a filter is on but no range with a criterion is known.
 */
function setAsideRows(sheet: Sheet, facts: RowFacts): void {
  const labels = new Set<string>();
  for (const merge of sheet.merges) {
    const [from, to] = merge.split(":").map((ref) => parseCellRef(ref));
    if (from && to && to.row > from.row) labels.add(`${from.row}:${from.column}`);
  }
  const labelAbove = (row: number, column: number) => {
    const below = facts.struckColumns.get(row + 1);
    return below !== undefined && !below.includes(column);
  };
  for (const [row, plain] of facts.partlyStruck)
    if (plain.every((column) => labels.has(`${row}:${column}`) || labelAbove(row, column)))
      sheet.struckRows?.add(row);
  const ranges = facts.filters.flatMap((filter) => {
    if (descendants(filter, "filterColumn").length === 0) return [];
    const [from, to] = (filter.attrs.ref ?? "").split(":").map((ref) => parseCellRef(ref));
    return from && to ? [{ header: from.row, last: to.row }] : [];
  });
  const filtered = (row: number) =>
    ranges.length === 0
      ? facts.filterMode
      : ranges.some((range) => row > range.header && row <= range.last);
  for (const row of facts.hidden) if (!filtered(row)) sheet.hiddenRows?.add(row);
}

/** The AutoFilters of a sheet's Tables, which their own parts hold (`xl/tables/table1.xml`). */
async function tableFilters(pkg: OfficePackage, part: string): Promise<XmlElement[]> {
  const { zip } = pkg;
  const filters: XmlElement[] = [];
  for (const { target, type } of (await pkg.internalRelationships(part)).values()) {
    const xml = type.endsWith("/table") && zip.has(target) ? await zip.readText(target) : undefined;
    const filter = xml ? child(parseXml(xml), "autoFilter") : undefined;
    if (filter) filters.push(filter);
  }
  return filters;
}

const isHiddenSheet = (entry: XmlElement) =>
  entry.attrs.state === "hidden" || entry.attrs.state === "veryHidden";

/** The sheets the workbook part lists (#2458), and how many of them are hidden; null for none. */
export async function workbookSheets(
  bytes: Uint8Array,
): Promise<{ count: number; hidden: number } | null> {
  const pkg = new OfficePackage(openPackage(bytes));
  const xml = await pkg.zip.readText(await pkg.mainPart("xl/workbook.xml"));
  const entries = xml === undefined ? [] : descendants(parseXml(xml), "sheet");
  if (entries.length === 0) return null;
  return { count: entries.length, hidden: entries.filter(isHiddenSheet).length };
}

/**
 * Reads a workbook's visible sheets, and with `readHidden`, its hidden and very
 * hidden ones too. With `layout`, it also reads how they look, for the sheet
 * preview (see the file's comment). Hidden sheets are read after the visible
 * ones, under a budget of their own, so the Units a Citation already points at
 * keep their numbers (#740).
 */
export async function readWorkbook(
  bytes: Uint8Array,
  limits: Limits = { rows: MAX_ROWS, cells: MAX_CELLS },
  layout?: LayoutOptions,
  readHidden = false,
): Promise<Workbook> {
  const zip = openPackage(bytes);
  const pkg = new OfficePackage(zip);
  const workbookPart = await pkg.mainPart("xl/workbook.xml");
  const workbook = mainRootOf(
    await zip.readText(workbookPart),
    workbookPart,
    "workbook",
    "Not an Excel workbook",
  );
  const date1904 = ["1", "true"].includes(child(workbook, "workbookPr")?.attrs.date1904 ?? "");
  const calc = child(workbook, "calcPr")?.attrs ?? {};

  const rels = await pkg.internalRelationships(workbookPart);
  const themePart = relationshipOfType(rels, "/theme")?.target;

  // The number format of each cell style (by its index in cellXfs).
  const formats: (string | undefined)[] = [];
  const stylesXml = await zip.readText(partOfType(rels, "/styles", "xl/styles.xml"));
  const styles = stylesXml ? parseXml(stylesXml) : undefined;
  if (styles) {
    const custom = new Map<number, string>();
    for (const format of descendants(styles, "numFmt")) {
      custom.set(Number(format.attrs.numFmtId), format.attrs.formatCode ?? "");
    }
    const xfs = child(styles, "cellXfs");
    for (const xf of xfs ? elements(xfs) : []) {
      const id = Number(xf.attrs.numFmtId ?? 0);
      formats.push(custom.get(id) ?? builtInFormat(id));
    }
  }
  const struck = struckStyles(styles);
  let looks: WorkbookStyles | undefined;
  if (layout) {
    const themeXml = themePart && zip.has(themePart) ? await zip.readText(themePart) : undefined;
    looks = readStyles(styles, themeXml ? parseXml(themeXml) : undefined);
  }

  const shared: string[] = [];
  const sharedRuns = new Map<number, TextRun[]>();
  const sharedPart = partOfType(rels, "/sharedStrings", "xl/sharedStrings.xml");
  if (zip.has(sharedPart)) {
    const chunks = zip.textChunks(sharedPart, MAX_STREAMED_BYTES);
    for await (const si of streamElements(chunks, ["si"])) {
      if (looks) {
        const runs = stringRuns(si, looks);
        if (runs) sharedRuns.set(shared.length, runs);
      }
      shared.push(stringItem(si));
    }
  }

  const sheets: Sheet[] = [];
  const parts: string[] = [];
  const drawingIds: (string | undefined)[] = [];
  const hiddenSheets: string[] = [];
  const rowsCut: { sheet: string; from: number }[] = [];
  const sheetsNotRead: string[] = [];
  const entries = descendants(workbook, "sheet");
  const ordered = readHidden
    ? [...entries.filter((entry) => !isHiddenSheet(entry)), ...entries.filter(isHiddenSheet)]
    : entries;
  const positions = new Map(entries.map((entry, position) => [entry, position]));
  const active = Number(descendants(workbook, "workbookView")[0]?.attrs.activeTab ?? 0);
  const activeEntry = entries[active];
  const activeIndex = readHidden && activeEntry ? ordered.indexOf(activeEntry) : active;
  let activeSheet = 0;
  let rowsLeft = limits.rows;
  let cellsLeft = limits.cells;
  let truncated = false;
  let visibleTruncated = false;
  let hiddenPass = false;
  for (const [index, entry] of ordered.entries()) {
    const part = rels.get(entry.attrs["r:id"] ?? "")?.target;
    if (!part || !zip.has(part)) continue;
    const name = entry.attrs.name ?? `Sheet${(positions.get(entry) ?? 0) + 1}`;
    const hidden = isHiddenSheet(entry);
    if (!readHidden && hidden) {
      hiddenSheets.push(name);
      continue;
    }
    // The hidden sheets' pass: the visible pass's cut is kept, and the limits start again, so
    // the sheets a Citation points at keep their Unit numbers and the hidden ones still read.
    if (readHidden && hidden && !hiddenPass) {
      hiddenPass = true;
      visibleTruncated = truncated;
      truncated = false;
      rowsLeft = limits.rows;
      cellsLeft = limits.cells;
    }
    if (index === activeIndex) activeSheet = sheets.length;
    const sheet: Sheet = {
      name,
      cells: [],
      merges: [],
      rowCount: 0,
      columnCount: 0,
      columnWidths: [],
      formulas: new Map(),
      saved: new Map(),
      formats: new Map(),
      struckRows: new Set(),
      hiddenRows: new Set(),
    };
    const formulas = new SheetFormulas(sheet, formats);
    const look = looks ? emptyLayout() : undefined;
    if (look) sheet.layout = look;
    sheets.push(sheet);
    parts.push(part);
    drawingIds.push(undefined);
    if (truncated) {
      sheetsNotRead.push(name);
      continue;
    }
    let rowNumber = 0;
    let filterMode = false;
    let filter: XmlElement | undefined;
    const hiddenRows: number[] = [];
    const partlyStruck = new Map<number, number[]>();
    const struckColumns = new Map<number, number[]>();
    const chunks = zip.textChunks(part, MAX_STREAMED_BYTES);
    for await (const element of streamElements(chunks, look ? LAYOUT_PARTS : SHEET_PARTS)) {
      if (is(element, "sheetPr")) filterMode = flagOn(element.attrs.filterMode);
      // The sheet's own AutoFilter comes first; a custom view's comes after it, and isn't the one on.
      if (is(element, "autoFilter")) filter ??= element;
      if (is(element, "col")) {
        readColumns(element, sheet, look);
        continue;
      }
      if (is(element, "mergeCell")) {
        if (element.attrs.ref) sheet.merges.push(element.attrs.ref);
        continue;
      }
      if (!is(element, "row")) {
        if (look && looks) readSheetPart(element, look, looks);
        if (is(element, "drawing")) drawingIds[drawingIds.length - 1] = element.attrs["r:id"];
        continue;
      }
      rowNumber = element.attrs.r ? Number(element.attrs.r) : rowNumber + 1;
      if (look) readRow(element, rowNumber, look);
      const cells = elements(element).filter((each) => is(each, "c"));
      if (cells.length === 0) continue;
      if (rowsLeft <= 0 || cellsLeft < cells.length) {
        if (sheet.cells.length === 0 && (sheet.formulas?.size ?? 0) === 0) sheetsNotRead.push(name);
        else rowsCut.push({ sheet: name, from: rowNumber });
        truncated = true;
        break;
      }
      rowsLeft--;
      let column = -1;
      const plain: number[] = [];
      const valued: number[] = [];
      for (const c of cells) {
        const ref = c.attrs.r ? parseCellRef(c.attrs.r) : null;
        column = ref ? ref.column : column + 1;
        const cell = readCell(c, shared, formats, date1904);
        if (look && looks) {
          lookOfCell(c, cell, rowNumber, column, look, looks, sharedRuns, { ...layout, date1904 });
        }
        formulas.read(c, cell, rowNumber, column);
        if (!cell) continue;
        cellsLeft--;
        valued.push(column);
        if (!struck.has(Number(c.attrs.s ?? 0))) plain.push(column);
        sheet.cells.push({
          row: rowNumber,
          column,
          value: cell.value,
          numeric: cell.numeric,
          ...(cell.raw !== undefined ? { raw: cell.raw } : {}),
        });
        sheet.rowCount = Math.max(sheet.rowCount, rowNumber);
        sheet.columnCount = Math.max(sheet.columnCount, column + 1);
      }
      if (valued.length === 0) continue;
      if (plain.length === 0) {
        sheet.struckRows?.add(rowNumber);
        struckColumns.set(rowNumber, valued);
      } else if (plain.length < valued.length) partlyStruck.set(rowNumber, plain);
      // A collapsed group hides its detail rows, which are current rows out of view.
      const grouped = Number(element.attrs.outlineLevel ?? 0) > 0;
      if (flagOn(element.attrs.hidden) && !grouped) hiddenRows.push(rowNumber);
    }
    setAsideRows(sheet, {
      hidden: hiddenRows,
      partlyStruck,
      struckColumns,
      filterMode,
      filters: [
        ...(filter ? [filter] : []),
        ...(hiddenRows.length > 0 ? await tableFilters(pkg, part) : []),
      ],
    });
  }
  // Merged ranges stretch the grid even where they hold nothing.
  for (const sheet of sheets) {
    for (const merge of sheet.merges) {
      const end = parseCellRef(merge.split(":")[1] ?? "");
      if (!end) continue;
      sheet.rowCount = Math.max(sheet.rowCount, end.row);
      sheet.columnCount = Math.max(sheet.columnCount, end.column + 1);
    }
  }
  const unreadSet = new Set(sheetsNotRead);
  const sheetList = sheets.map((sheet) => ({
    name: sheet.name,
    ...(sheet.cells.length === 0 && (sheet.formulas?.size ?? 0) === 0 && !unreadSet.has(sheet.name)
      ? { empty: true as const }
      : {}),
  }));
  const facts: WorkbookFacts = {
    ...(date1904 ? { date1904: true as const } : {}),
    ...(["1", "true"].includes(calc.iterate ?? "") ? { iterate: true as const } : {}),
    ...(calc.calcMode === "manual" ? { manual: true as const } : {}),
    ...(rowsCut.length > 0 ? { cut: rowsCut } : {}),
    ...(hiddenSheets.length + sheetsNotRead.length > 0
      ? { unread: [...hiddenSheets, ...sheetsNotRead] }
      : {}),
    ...(sheetList.length > 0 ? { sheets: sheetList } : {}),
  };
  const names = definedNames(workbook, entries);
  if (names.length > 0) facts.names = names;
  const read = {
    sheets,
    truncated: visibleTruncated || truncated,
    hiddenSheets,
    rowsCut,
    sheetsNotRead,
    facts,
    unreadable: pkg.unreadable,
  };
  if (!looks) return read;
  const budget: ImageBudget = { left: MAX_WORKBOOK_IMAGE_BYTES };
  for (const [index, sheet] of sheets.entries()) {
    if (sheet.layout)
      await readSheetExtras(pkg, parts[index] as string, drawingIds[index], sheet.layout, budget);
  }
  return {
    ...read,
    layout: { styles: looks.cells, defaultFont: looks.defaultFont, activeSheet },
  };
}

/** A `<col>` element: widths for the indexed sheet, and hidden columns and styles for the look. */
function readColumns(element: XmlElement, sheet: Sheet, look: SheetLayout | undefined): void {
  const width = Number(element.attrs.width);
  const min = Number(element.attrs.min);
  const max = Math.min(Number(element.attrs.max), min + MAX_LAYOUT_COLUMNS);
  if (!(min >= 1)) return;
  const hidden = element.attrs.hidden === "1" || element.attrs.hidden === "true";
  const style = Number(element.attrs.style ?? 0);
  for (let column = min; column <= max; column++) {
    if (Number.isFinite(width)) sheet.columnWidths[column - 1] = widthToPixels(width);
    if (!look) continue;
    look.columns.set(column - 1, {
      ...(Number.isFinite(width) ? { width: widthToPixels(width) } : {}),
      ...(hidden ? { hidden } : {}),
      ...(style > 0 ? { style } : {}),
    });
  }
}

/** A sheet's properties, view and default sizes. */
function readSheetPart(element: XmlElement, look: SheetLayout, styles: WorkbookStyles): void {
  if (is(element, "sheetPr")) {
    const tab = styles.color(child(element, "tabColor"));
    if (tab) look.tabColor = tab;
  } else if (is(element, "sheetView")) {
    // A sheet has a view for each window; the first is the one shown.
    if (element.attrs.showGridLines === "0" || element.attrs.showGridLines === "false") {
      look.showGridLines = false;
    }
    const pane = child(element, "pane");
    if (pane && (pane.attrs.state === "frozen" || pane.attrs.state === "frozenSplit")) {
      const rows = Math.max(0, Math.floor(Number(pane.attrs.ySplit ?? 0)));
      const columns = Math.max(0, Math.floor(Number(pane.attrs.xSplit ?? 0)));
      if (rows > 0 || columns > 0) look.frozen = { rows, columns };
    }
  } else if (is(element, "sheetFormatPr")) {
    const height = Number(element.attrs.defaultRowHeight);
    if (height > 0) look.defaultRowHeight = pointsToPixels(height);
    const width = Number(element.attrs.defaultColWidth);
    const base = Number(element.attrs.baseColWidth);
    if (width > 0) look.defaultColumnWidth = widthToPixels(width);
    else if (base > 0) look.defaultColumnWidth = Math.round((base + 0.43) * 7 + 5);
  }
}

/** A row's height, whether it is hidden, and its style. */
function readRow(element: XmlElement, row: number, look: SheetLayout): void {
  const { ht, hidden, s, customFormat } = element.attrs;
  const height = Number(ht);
  const styled = (customFormat === "1" || customFormat === "true") && Number(s) > 0;
  if (!(height >= 0 && ht !== undefined) && hidden !== "1" && hidden !== "true" && !styled) return;
  look.rows.set(row, {
    ...(ht !== undefined && height >= 0 ? { height: pointsToPixels(height) } : {}),
    ...(hidden === "1" || hidden === "true" ? { hidden: true } : {}),
    ...(styled ? { style: Number(s) } : {}),
  });
}

/** A cell's look: its style, what it shows as Excel shows it, its runs, its alignment. */
function lookOfCell(
  c: XmlElement,
  cell: ReadCell | null,
  row: number,
  column: number,
  look: SheetLayout,
  styles: WorkbookStyles,
  sharedRuns: ReadonlyMap<number, TextRun[]>,
  options: LayoutOptions & { date1904: boolean },
): void {
  const at = cellIndex(row, column);
  const s = Number(c.attrs.s ?? 0);
  const style = styles.cells[s];
  if (s > 0 && style) {
    look.styles.set(at, s);
    if (style.fill || Object.keys(style.border).length > 0) {
      look.extent.rows = Math.max(look.extent.rows, row);
      look.extent.columns = Math.min(MAX_LAYOUT_COLUMNS, Math.max(look.extent.columns, column + 1));
    }
  }
  if (!cell) {
    if (savedNoResult(c)) look.noValue.add(at);
    return;
  }
  const format = style?.numberFormat;
  if (cell.number !== undefined) {
    const width = look.columns.get(column)?.width ?? look.defaultColumnWidth;
    const shown = displayNumber(cell.number, format?.code, {
      date1904: options.date1904,
      ...(format?.builtIn !== undefined ? { builtIn: format.builtIn } : {}),
      ...(options.shortDate ? { shortDate: options.shortDate } : {}),
      // General takes at most 11 characters, and fewer in a narrow column.
      generalWidth: Math.min(11, Math.max(1, Math.floor((width - 5) / 7))),
    });
    if (shown.text !== cell.value || shown.color || shown.fill !== undefined)
      look.shown.set(at, shown);
  } else if (cell.type === "b" || cell.type === "e") {
    look.centred.add(at);
  } else {
    const shown = displayText(cell.value, format?.code);
    if (shown.text !== cell.value || shown.color || shown.fill !== undefined)
      look.shown.set(at, shown);
    const runs =
      cell.shared !== undefined
        ? sharedRuns.get(cell.shared)
        : cell.type === "inlineStr"
          ? stringRuns(child(c, "is") ?? c, styles)
          : undefined;
    if (runs) look.runs.set(at, runs);
  }
}

/** A sheet's pictures, charts and notes, through its relationships. */
async function readSheetExtras(
  pkg: OfficePackage,
  part: string,
  drawingId: string | undefined,
  look: SheetLayout,
  budget: ImageBudget,
): Promise<void> {
  const rels = await pkg.internalRelationships(part);
  const drawing = drawingId ? rels.get(drawingId) : undefined;
  if (drawing) {
    look.drawings = await readDrawings(pkg, drawing.target, budget);
    for (const each of look.drawings) {
      const end = each.to ?? each.from;
      look.extent.rows = Math.max(look.extent.rows, end.row);
      look.extent.columns = Math.min(
        MAX_LAYOUT_COLUMNS,
        Math.max(look.extent.columns, end.column + 1),
      );
    }
  }
  for (const rel of rels.values()) {
    if (!rel.type.endsWith("/comments")) continue;
    for (const [ref, text] of await readNotes(pkg.zip, rel.target)) {
      const cell = parseCellRef(ref);
      if (cell) look.notes.set(cellIndex(cell.row, cell.column), text);
    }
  }
}

/**
 * A formula the file saved no result for, as a script that writes formulas (openpyxl) leaves it:
 * no number to show, which isn't 0.
 */
function savedNoResult(c: XmlElement): boolean {
  if (!child(c, "f") || (c.attrs.t !== undefined && c.attrs.t !== "n")) return false;
  const v = child(c, "v");
  return !v || textOf(v).trim() === "";
}

/** A cell's value as shown, or null for an empty one. */
function readCell(
  c: XmlElement,
  shared: readonly string[],
  formats: readonly (string | undefined)[],
  date1904: boolean,
): ReadCell | null {
  const type = c.attrs.t ?? "n";
  const v = child(c, "v");
  const raw = v ? textOf(v) : "";
  let value: string;
  let numeric = false;
  let number: number | undefined;
  let stored: number | undefined;
  let sharedIndex: number | undefined;
  let date: true | undefined;
  if (type === "s") {
    sharedIndex = Number(raw);
    value = shared[sharedIndex] ?? "";
  } else if (type === "inlineStr") value = stringItem(child(c, "is") ?? c);
  else if (type === "b") value = raw === "1" ? "TRUE" : "FALSE";
  else if (savedNoResult(c)) return null;
  else if (!v) return null;
  else if (type === "n") {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) value = raw;
    else {
      number = parsed;
      const format = formats[Number(c.attrs.s ?? 0)];
      value = format ? formatNumber(parsed, format, date1904) : generalNumber(parsed);
      const isDate = format !== undefined && isDateFormat(format);
      numeric = !isDate;
      if (isDate) date = true;
      // Excel computes with the stored number; a date stays its ISO text.
      if (!isDate && value.trim() !== generalNumber(parsed)) stored = parsed;
    }
    numeric = numeric || /^\d{4}-\d\d-\d\d/.test(value);
  } else value = raw; // str (a formula's text), e (an error), d (an ISO date)
  value = value.trim();
  if (value === "") return null;
  return {
    value,
    numeric,
    type,
    ...(stored !== undefined ? { raw: stored } : {}),
    ...(number !== undefined ? { number } : {}),
    ...(sharedIndex !== undefined ? { shared: sharedIndex } : {}),
    ...(date ? { date } : {}),
  };
}

export interface XlsxResult {
  units: TextUnit[];
  workbook: Workbook;
}

export async function extractXlsx(
  bytes: Uint8Array,
  readHidden = false,
  limits?: Limits,
): Promise<XlsxResult> {
  const workbook = await readWorkbook(bytes, limits, undefined, readHidden);
  const units = gridUnits(workbook.sheets, true, 1, workbook.facts);
  await putWorkedValues(units, async () => {
    if (readHidden || workbook.hiddenSheets.length === 0) return [];
    const whole = await readWorkbook(bytes, limits, undefined, true);
    const hidden = new Set(workbook.hiddenSheets);
    return gridUnits(
      whole.sheets.filter((sheet) => hidden.has(sheet.name)),
      true,
    );
  });
  return { units, workbook };
}

/** The parts of the workbook that weren't read, for the unread list (#740); null when all of it was. */
export function unreadPartsOf(workbook: Workbook): UnreadParts | null {
  const { hiddenSheets, rowsCut, sheetsNotRead } = workbook;
  return hiddenSheets.length === 0 && rowsCut.length === 0 && sheetsNotRead.length === 0
    ? null
    : { hiddenSheets, rowsCut, sheetsNotRead };
}

/** Text a cell holds that its shown text alone would read as a number, TRUE or an error. */
const READS_AS_OTHER = new RegExp(
  `^(?:-?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?|TRUE|FALSE|${ERROR_CODES.map((code) =>
    code.replace(/[/?!]/g, "\\$&"),
  ).join("|")})$`,
);

/**
 * A sheet's formulas as its cells are read (#2347): a shared formula is
 * written once and filled across its range, so each cell's own is worked
 * out from its first cell's; an array formula and a data table cover a
 * block, every cell of which gets it, in braces.
 */
class SheetFormulas {
  private readonly shared = new Map<string, { formula: string; row: number; column: number }>();
  private readonly blocks: {
    top: number;
    left: number;
    bottom: number;
    right: number;
    formula: string;
  }[] = [];

  constructor(
    private readonly sheet: Sheet,
    private readonly formats: readonly (string | undefined)[],
  ) {}

  read(c: XmlElement, cell: ReadCell | null, row: number, column: number): void {
    const ref = cellName(row, column);
    const formula = this.formulaOf(c, row, column);
    if (formula === null) {
      if (
        cell &&
        cell.type !== "n" &&
        cell.type !== "b" &&
        cell.type !== "e" &&
        READS_AS_OTHER.test(cell.value)
      )
        this.sheet.saved?.set(ref, cell.value);
      if (cell?.date && cell.number !== undefined) this.sheet.saved?.set(ref, cell.number);
      // General shows 15 digits; an input worked from keeps every digit the file stores.
      else if (
        cell?.number !== undefined &&
        cell.raw === undefined &&
        Number(cell.value) !== cell.number
      )
        this.sheet.saved?.set(ref, cell.number);
      return;
    }
    this.sheet.formulas?.set(ref, formula);
    if (cell) {
      if (cell.date && cell.number !== undefined) this.sheet.saved?.set(ref, cell.number);
      else if (cell.type === "str" && READS_AS_OTHER.test(cell.value))
        this.sheet.saved?.set(ref, cell.value);
      return;
    }
    if (savedNoResult(c)) {
      // What the formula works out to shows as the file would show it (#3412).
      const format = this.formats[Number(c.attrs.s ?? 0)];
      if (format && !/^general$/i.test(format.trim())) this.sheet.formats?.set(ref, format);
      return;
    }
    const v = child(c, "v");
    if (!v) return;
    const raw = textOf(v);
    const type = c.attrs.t ?? "n";
    if (type === "n" && Number.isFinite(Number(raw)) && raw.trim() !== "")
      this.sheet.saved?.set(ref, Number(raw));
    else if (type === "b") this.sheet.saved?.set(ref, raw === "1");
    else if (type === "str" || type === "inlineStr") this.sheet.saved?.set(ref, raw.trim());
  }

  private formulaOf(c: XmlElement, row: number, column: number): string | null {
    const f = child(c, "f");
    if (!f) {
      const block = this.blocks.find(
        (each) =>
          row >= each.top && row <= each.bottom && column >= each.left && column <= each.right,
      );
      return block ? block.formula : null;
    }
    const kind = f.attrs.t ?? "normal";
    const text = textOf(f).trim();
    if (kind === "shared") {
      const id = f.attrs.si ?? "";
      if (text !== "") {
        this.shared.set(id, { formula: text, row, column });
        return text;
      }
      const first = this.shared.get(id);
      return first ? moveFormula(first.formula, row - first.row, column - first.column) : null;
    }
    if (kind === "array" || kind === "dataTable") {
      const formula =
        kind === "dataTable" ? `{TABLE(${f.attrs.r1 ?? ""},${f.attrs.r2 ?? ""})}` : `{${text}}`;
      const range = parseFormula(f.attrs.ref ?? "");
      if (range.kind === "reference") {
        const { top, left, bottom, right } = range.range;
        if (top !== bottom || left !== right)
          this.blocks.push({ top, left, bottom, right, formula });
      }
      return formula;
    }
    return text === "" ? null : text;
  }
}

/** A workbook's defined names, but Excel's own (print areas, filters: "_xlnm."). */
function definedNames(
  workbook: XmlElement,
  sheets: readonly XmlElement[],
): NonNullable<WorkbookFacts["names"]> {
  return descendants(workbook, "definedName").flatMap((each) => {
    const name = each.attrs.name ?? "";
    const refersTo = textOf(each).trim();
    if (name === "" || refersTo === "" || /^_xlnm\./i.test(name)) return [];
    const local = each.attrs.localSheetId;
    const sheet = local === undefined ? null : (sheets[Number(local)]?.attrs.name ?? null);
    return [{ name, sheet, refersTo }];
  });
}
