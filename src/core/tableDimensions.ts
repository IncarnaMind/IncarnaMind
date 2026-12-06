import * as Y from "yjs";
import type { NodeJSON } from "../shared/blockJson";
import { pxToTwips, roundPx, twipsToExactPx } from "../shared/lengthUnits";
import { wordLookOf } from "../shared/wordLook";
import { BLOCK_ID_ATTRIBUTE, WORD_LOOK_ATTRIBUTE } from "./api";
import { child, type XmlElement } from "./documents/formats/xml";

export type TableHorizontalAlign = "left" | "center" | "right";

export interface TableDimensions {
  columnWidths?: number[];
  rowHeights?: (number | null)[];
  tableAlign?: TableHorizontalAlign;
}

/**
 * Reads explicit column widths (canonical 96-DPI px), minimum row heights and table alignment
 * from a Yjs `table` element, falling back to `wordLook` when an imported table hasn't been
 * resized by hand yet (#4045).
 */
export function readTableDimensions(table: Y.XmlElement): TableDimensions {
  const rowElements = table
    .toArray()
    .filter(
      (child): child is Y.XmlElement =>
        child instanceof Y.XmlElement && child.nodeName === "tableRow",
    );
  if (rowElements.length === 0) return {};

  // Track vertical spans so we know the exact grid column of every cell.
  const occupied: boolean[][] = rowElements.map(() => []);
  const widthsByCol: (number | null)[] = [];
  let maxCols = 0;

  rowElements.forEach((row, r) => {
    let col = 0;
    for (const child of row.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      while (occupied[r]?.[col]) col++;
      const colspan = Math.max(Math.trunc(Number(child.getAttribute("colspan"))) || 1, 1);
      const rowspan = Math.max(Math.trunc(Number(child.getAttribute("rowspan"))) || 1, 1);
      for (let dr = 0; dr < rowspan; dr++) {
        const line = occupied[r + dr];
        if (!line) continue;
        for (let dc = 0; dc < colspan; dc++) line[col + dc] = true;
      }
      const cw: unknown = child.getAttribute("colwidth");
      if (Array.isArray(cw)) {
        for (let j = 0; j < colspan; j++) {
          const w = cw[j];
          if (
            widthsByCol[col + j] == null &&
            typeof w === "number" &&
            Number.isFinite(w) &&
            w > 0
          ) {
            widthsByCol[col + j] = w;
          }
        }
      }
      col += colspan;
    }
    if (col > maxCols) maxCols = col;
  });

  const lookKey = table.getAttribute(WORD_LOOK_ATTRIBUTE);
  const lookTable =
    typeof lookKey === "string" && table.doc ? wordLookOf(table.doc)?.tables[lookKey] : undefined;

  let columnWidths: number[] | undefined;
  if (
    maxCols > 0 &&
    widthsByCol.length >= maxCols &&
    widthsByCol.slice(0, maxCols).every((w): w is number => typeof w === "number" && w > 0)
  ) {
    columnWidths = widthsByCol.slice(0, maxCols) as number[];
  } else if (
    lookTable?.columns &&
    lookTable.columns.length === maxCols &&
    lookTable.columns.every((pt) => pt > 0)
  ) {
    columnWidths = lookTable.columns.map((pt) => roundPx((pt * 4) / 3));
  }

  const heights = rowElements.map((row) => {
    const raw: unknown = row.getAttribute("height");
    return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : null;
  });
  const rowHeights = heights.some((h) => h !== null) ? heights : undefined;

  const rawAlign = table.getAttribute("align");
  const tableAlign =
    rawAlign === "center" || rawAlign === "right"
      ? rawAlign
      : lookTable?.align === "center" || lookTable?.align === "right"
        ? lookTable.align
        : undefined;

  return {
    ...(columnWidths && { columnWidths }),
    ...(rowHeights && { rowHeights }),
    ...(tableAlign && { tableAlign }),
  };
}

/**
 * Resolves OOXML column widths in twips for a table export (`docx.ts`):
 * - Explicit `columnWidths` (canonical px): exact `dxa` twips when they fit within `available`,
 *   or scaled proportionally to `available` when wider than the page's text width.
 * - Relative `widths` shares (comparison tables) or none: fills `available` proportionally.
 */
export function resolveDocxColumnTwips(
  columns: number,
  available: number,
  shares?: readonly number[],
  columnWidths?: readonly number[],
): { sizes: number[]; fixed: boolean } {
  if (
    columnWidths &&
    columnWidths.length === columns &&
    columnWidths.every((w) => Number.isFinite(w) && w > 0)
  ) {
    const raw = columnWidths.map((w) => Math.max(1, pxToTwips(w)));
    const total = raw.reduce((sum, size) => sum + size, 0);
    if (total <= available) return { sizes: raw, fixed: true };
    const scaled = raw.map((size) => Math.max(1, Math.floor((available * size) / total)));
    const used = scaled.reduce((sum, size) => sum + size, 0);
    scaled[columns - 1] = Math.max(1, (scaled[columns - 1] ?? 1) + available - used);
    return { sizes: scaled, fixed: true };
  }
  const weights =
    shares && shares.length === columns && shares.every((width) => width > 0) ? shares : null;
  const total = weights ? weights.reduce((sum, width) => sum + width, 0) : columns;
  const sizes = Array.from({ length: columns }, (_unused, at) =>
    Math.max(1, Math.floor((available * (weights?.[at] ?? 1)) / total)),
  );
  if (weights) {
    const used = sizes.reduce((sum, size) => sum + size, 0);
    sizes[columns - 1] = Math.max(1, (sizes[columns - 1] ?? 1) + available - used);
  }
  return { sizes, fixed: false };
}

function cellSingleColWidth(cell: Y.XmlElement | null, edge: "first" | "last"): number | null {
  const cw: unknown = cell?.getAttribute("colwidth");
  if (!Array.isArray(cw) || cw.length === 0) return null;
  const value = edge === "first" ? cw[0] : cw[cw.length - 1];
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Picks a `colwidth` for a column added by the AI from its neighbouring columns (#4045):
 * the average of left and right neighbours when inserted between them, or the adjacent
 * neighbour when added at either edge. Returns undefined when neighbours have no hand-set width.
 */
export function neighbourColwidth(
  left: Y.XmlElement | null,
  right: Y.XmlElement | null,
): number[] | undefined {
  const lw = cellSingleColWidth(left, "last");
  const rw = cellSingleColWidth(right, "first");
  if (lw !== null && rw !== null) return [roundPx((lw + rw) / 2)];
  if (lw !== null) return [lw];
  if (rw !== null) return [rw];
  return undefined;
}

/** Reads `w:trHeight` from `w:trPr` into `{ attrs: { height } }` for `docxImport`. */
export function importedRowAttrs(
  trPr: XmlElement | undefined,
): { attrs: { height: number } } | Record<string, never> {
  const raw = Number(trPr && child(trPr, "w:trHeight")?.attrs["w:val"]) || 0;
  return raw > 0 ? { attrs: { height: twipsToExactPx(raw) } } : {};
}

/** Reads `w:jc` from `w:tbl/w:tblPr` into `{ align }` for `docxImport`. */
export function importedTableAlign(
  tbl: XmlElement,
): { align: "center" | "right" } | Record<string, never> {
  const tblPr = child(tbl, "w:tblPr");
  const jc = tblPr && child(tblPr, "w:jc")?.attrs["w:val"];
  return jc === "center"
    ? { align: "center" }
    : jc === "right" || jc === "end"
      ? { align: "right" }
      : {};
}

/** Resolves column twips and builds `<w:tbl><w:tblPr>...</w:tblPr><w:tblGrid>...</w:tblGrid>`. */
export function docxTableOpen(
  styleXml: string,
  columns: number,
  available: number,
  indent: number,
  dimensions?: TableDimensions & { widths?: readonly number[] },
): { sizes: number[]; openXml: string } {
  const { sizes, fixed } = resolveDocxColumnTwips(
    columns,
    available,
    dimensions?.widths,
    dimensions?.columnWidths,
  );
  return {
    sizes,
    openXml: docxTableStartXml(styleXml, sizes, indent, fixed, dimensions?.tableAlign),
  };
}

/** Builds `<w:tbl><w:tblPr>...</w:tblPr><w:tblGrid>...</w:tblGrid>` in `CT_TblPr` schema order. */
export function docxTableStartXml(
  styleXml: string,
  sizes: readonly number[],
  indent: number,
  fixed: boolean,
  tableAlign?: TableHorizontalAlign,
): string {
  const tableWidth = sizes.reduce((sum, size) => sum + size, 0);
  const jc =
    tableAlign === "center" || tableAlign === "right" ? `<w:jc w:val="${tableAlign}"/>` : "";
  const ind = indent ? `<w:tblInd w:w="${indent}" w:type="dxa"/>` : "";
  const layout = fixed ? '<w:tblLayout w:type="fixed"/>' : "";
  const grid = sizes.map((size) => `<w:gridCol w:w="${size}"/>`).join("");
  return `<w:tbl><w:tblPr>${styleXml}<w:tblW w:w="${tableWidth}" w:type="dxa"/>${jc}${ind}${layout}</w:tblPr><w:tblGrid>${grid}</w:tblGrid>`;
}

/** Builds `<w:trPr>...</w:trPr>` (or "") in `CT_TrPr` schema order for `docx.ts`. */
export function docxRowPrXml(header: boolean, heightPx: number | null | undefined): string {
  const h =
    heightPx != null && heightPx > 0
      ? `<w:trHeight w:val="${Math.max(1, pxToTwips(heightPx))}" w:hRule="atLeast"/>`
      : "";
  const inner = h + (header ? "<w:tblHeader/>" : "");
  return inner ? `<w:trPr>${inner}</w:trPr>` : "";
}

/** Attaches neighbour-derived `colwidth` onto an added column's cell look (`proposals.ts`). */
export function withNeighbourColwidth<T extends { cell: Record<string, unknown> }>(
  look: T,
  left: Y.XmlElement | null,
  right: Y.XmlElement | null,
): T {
  const colwidth = neighbourColwidth(left, right);
  return colwidth ? { ...look, cell: { ...look.cell, colwidth } } : look;
}

/** Builds the imported `table` NodeJSON with its `align` attribute from `w:tblPr/w:jc`. */
export function importedTableNode(
  id: string,
  lookKey: string,
  tbl: XmlElement,
  content: NodeJSON[],
): NodeJSON {
  return {
    type: "table",
    attrs: { [BLOCK_ID_ATTRIBUTE]: id, [WORD_LOOK_ATTRIBUTE]: lookKey, ...importedTableAlign(tbl) },
    content,
  };
}

/** Builds a single `<w:tc>` element for `docx.ts`. */
export function docxTableCellXml(
  content: string,
  sizes: readonly number[],
  at: number,
  colspan: number,
  header: boolean,
  merge: string,
): string {
  const widthTwips = sizes.slice(at, at + colspan).reduce((sum, size) => sum + size, 0);
  const span = colspan > 1 ? `<w:gridSpan w:val="${colspan}"/>` : "";
  const shd = header ? '<w:shd w:val="clear" w:color="auto" w:fill="F3F4F6"/>' : "";
  return `<w:tc><w:tcPr><w:tcW w:w="${widthTwips}" w:type="dxa"/>${span}${merge}${shd}</w:tcPr>${content}</w:tc>`;
}

/** Builds a new column's cell look from its closest existing neighbours in `columns`. */
export function addedColumnLook<T extends { cell: Record<string, unknown> }>(
  columns: readonly { old: number | null }[],
  place: number,
  cellOfCol: (col: number) => Y.XmlElement | null,
  makeLook: (cell: Y.XmlElement | null, sameColumn: boolean) => T,
): T {
  let left: number | null = null;
  for (let i = place - 1; i >= 0 && left === null; i--) left = columns[i]?.old ?? null;
  let right: number | null = null;
  for (let i = place + 1; i < columns.length && right === null; i++)
    right = columns[i]?.old ?? null;
  const leftCell = left === null ? null : cellOfCol(left);
  const rightCell = right === null ? null : cellOfCol(right);
  return withNeighbourColwidth(makeLook(leftCell ?? rightCell, false), leftCell, rightCell);
}
