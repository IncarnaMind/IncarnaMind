import type { NodeJSON } from "../../../shared/blockJson";
import { pxToTwips } from "../../../shared/lengthUnits";
import { child, type XmlElement } from "../../documents/formats/xml";
import { endOf, type Splice, sliceOf, startOf } from "../packagePatch/text";
import { Properties } from "./properties";

/** CT_TblPr's children, in OOXML schema order (ECMA-376 §17.4.60). */
export const TABLE_ORDER = [
  "w:tblStyle",
  "w:tblpPr",
  "w:tblOverlap",
  "w:bidiVisual",
  "w:tblStyleRowBandSize",
  "w:tblStyleColBandSize",
  "w:tblW",
  "w:jc",
  "w:tblCellSpacing",
  "w:tblInd",
  "w:tblBorders",
  "w:shd",
  "w:tblLayout",
  "w:tblCellMar",
  "w:tblLook",
  "w:tblCaption",
  "w:tblDescription",
  "w:tblPrChange",
];

/** CT_TrPr's children, in OOXML schema order (ECMA-376 §17.4.82). */
export const ROW_ORDER = [
  "w:cnfStyle",
  "w:divId",
  "w:gridBefore",
  "w:gridAfter",
  "w:wBefore",
  "w:wAfter",
  "w:cantSplit",
  "w:trHeight",
  "w:tblHeader",
  "w:tblCellSpacing",
  "w:jc",
  "w:hidden",
  "w:ins",
  "w:del",
  "w:trPrChange",
];

/** CT_TcPr's children, in OOXML schema order (ECMA-376 §17.4.67). */
const CELL_ORDER = [
  "w:cnfStyle",
  "w:tcW",
  "w:gridSpan",
  "w:hMerge",
  "w:vMerge",
  "w:tcBorders",
  "w:shd",
  "w:noWrap",
  "w:tcMar",
  "w:textDirection",
  "w:tcFitText",
  "w:vAlign",
  "w:hideMark",
  "w:headers",
  "w:cellIns",
  "w:cellDel",
  "w:cellMerge",
  "w:tcPrChange",
];

/** Extracts canonical 96-DPI column widths from a table's `NodeJSON` rows, or null if not all columns are sized. */
export function extractNodeColumnWidths(rows: readonly NodeJSON[]): number[] | null {
  if (rows.length === 0) return null;
  const occupied: boolean[][] = rows.map(() => []);
  const widths: (number | null)[] = [];
  let maxCols = 0;

  rows.forEach((row, r) => {
    let col = 0;
    for (const cell of row.content ?? []) {
      while (occupied[r]?.[col]) col++;
      const colspan = Math.max(Math.trunc(Number(cell.attrs?.colspan)) || 1, 1);
      const rowspan = Math.max(Math.trunc(Number(cell.attrs?.rowspan)) || 1, 1);
      for (let dr = 0; dr < rowspan; dr++) {
        const line = occupied[r + dr];
        if (!line) continue;
        for (let dc = 0; dc < colspan; dc++) line[col + dc] = true;
      }
      const cw: unknown = cell.attrs?.colwidth;
      if (Array.isArray(cw)) {
        for (let j = 0; j < colspan; j++) {
          const w = cw[j];
          if (widths[col + j] == null && typeof w === "number" && Number.isFinite(w) && w > 0) {
            widths[col + j] = w;
          }
        }
      }
      col += colspan;
    }
    if (col > maxCols) maxCols = col;
  });

  if (maxCols === 0 || widths.length < maxCols) return null;
  const slice = widths.slice(0, maxCols);
  return slice.every((w): w is number => typeof w === "number" && w > 0)
    ? (slice as number[])
    : null;
}

export function rowHeightOf(row: NodeJSON): number | null {
  const raw = row.attrs?.height;
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : null;
}

export function sameColumnWidths(
  a: readonly number[] | null,
  b: readonly number[] | null,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((v, i) => v === b[i]);
}

/** Splices `w:tblPr` (`w:tblW` + `w:tblLayout`) and `w:tblGrid` in place when column widths changed. */
export function patchTableWidths(
  text: string,
  tableEl: XmlElement,
  colWidthsPx: readonly number[],
): { splices: Splice[]; colTwips: number[] } {
  const colTwips = colWidthsPx.map((w) => Math.max(1, pxToTwips(w)));
  const totalTwips = colTwips.reduce((sum, w) => sum + w, 0);
  const splices: Splice[] = [];

  const tblPr = child(tableEl, "w:tblPr");
  const props = Properties.ofOrder("w:tblPr", tblPr ? sliceOf(text, tblPr) : "", TABLE_ORDER);
  props.set("w:tblW", `<w:tblW w:w="${totalTwips}" w:type="dxa"/>`);
  props.set("w:tblLayout", '<w:tblLayout w:type="fixed"/>');
  if (tblPr) {
    splices.push({ from: startOf(tblPr), to: endOf(tblPr), text: props.toXml() });
  } else {
    const at = tableEl.openEnd ?? startOf(tableEl);
    splices.push({ from: at, to: at, text: props.toXml() });
  }

  const gridXml = `<w:tblGrid>${colTwips.map((w) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>`;
  const tblGrid = child(tableEl, "w:tblGrid");
  if (tblGrid) {
    splices.push({ from: startOf(tblGrid), to: endOf(tblGrid), text: gridXml });
  } else {
    const at = tblPr ? endOf(tblPr) : (tableEl.openEnd ?? startOf(tableEl));
    splices.push({ from: at, to: at, text: gridXml });
  }

  return { splices, colTwips };
}

/** Splices a single cell's `w:tcPr` to set its updated `w:tcW` in twips. */
export function patchCellWidth(text: string, tc: XmlElement, widthTwips: number): Splice[] {
  const tcPr = child(tc, "w:tcPr");
  const props = Properties.ofOrder("w:tcPr", tcPr ? sliceOf(text, tcPr) : "", CELL_ORDER);
  props.set("w:tcW", `<w:tcW w:w="${widthTwips}" w:type="dxa"/>`);
  if (!props.changed) return [];
  if (tcPr) return [{ from: startOf(tcPr), to: endOf(tcPr), text: props.toXml() }];
  const at = tc.openEnd ?? startOf(tc);
  return [{ from: at, to: at, text: props.toXml() }];
}

/** Splices a row's `w:trPr` to update `w:tblHeader` and/or `w:trHeight` in schema order. */
export function patchRowProperties(
  text: string,
  tr: XmlElement,
  header: boolean,
  baseHeader: boolean,
  heightPx: number | null,
  baseHeightPx: number | null,
): Splice[] {
  const headerChanged = header !== baseHeader;
  const heightChanged = heightPx !== baseHeightPx;
  if (!headerChanged && !heightChanged) return [];

  const trPr = child(tr, "w:trPr");
  const props = Properties.ofOrder("w:trPr", trPr ? sliceOf(text, trPr) : "", ROW_ORDER);
  if (headerChanged) {
    if (header) props.set("w:tblHeader", "<w:tblHeader/>");
    else props.remove("w:tblHeader");
  }
  if (heightChanged) {
    if (heightPx !== null && heightPx > 0) {
      props.set(
        "w:trHeight",
        `<w:trHeight w:val="${Math.max(1, pxToTwips(heightPx))}" w:hRule="atLeast"/>`,
      );
    } else {
      props.remove("w:trHeight");
    }
  }
  if (!props.changed) return [];
  if (trPr) return [{ from: startOf(trPr), to: endOf(trPr), text: props.toXml() }];
  const before = child(tr, "w:tblPrEx");
  const at = before ? endOf(before) : (tr.openEnd ?? startOf(tr));
  return [{ from: at, to: at, text: props.toXml() }];
}

/** Builds `w:tblPr` XML for a rebuilt table, updating `w:tblW` and `w:tblLayout` when hand-sized. */
export function rebuiltTableProperties(
  text: string,
  tblPr: XmlElement | undefined,
  colTwips: readonly number[],
  explicitWidths: boolean,
): string {
  if (!explicitWidths) return tblPr ? sliceOf(text, tblPr) : "";
  const totalTwips = colTwips.reduce((sum, w) => sum + w, 0);
  const props = Properties.ofOrder("w:tblPr", tblPr ? sliceOf(text, tblPr) : "", TABLE_ORDER);
  props.set("w:tblW", `<w:tblW w:w="${totalTwips}" w:type="dxa"/>`);
  props.set("w:tblLayout", '<w:tblLayout w:type="fixed"/>');
  return props.toXml();
}

/** Builds `w:trPr` XML for a rebuilt row, preserving properties and applying `heightPx` and `header`. */
export function rebuiltRowProperties(
  text: string,
  trPr: XmlElement | undefined,
  heightPx: number | null,
  header: boolean,
): string {
  const props = Properties.ofOrder("w:trPr", trPr ? sliceOf(text, trPr) : "", ROW_ORDER);
  if (header) props.set("w:tblHeader", "<w:tblHeader/>");
  else props.remove("w:tblHeader");
  if (heightPx !== null && heightPx > 0) {
    props.set(
      "w:trHeight",
      `<w:trHeight w:val="${Math.max(1, pxToTwips(heightPx))}" w:hRule="atLeast"/>`,
    );
  } else {
    props.remove("w:trHeight");
  }
  return props.toXml();
}

/**
 * Computes all dimension splices for a `sameShape` table in Word patch export:
 * table/grid/cell widths when `colwidth` changed (handling `colspan`/`rowspan` grid positions),
 * and row properties (`w:tblHeader` and `w:trHeight`).
 */
export function patchSameShapeTableSizes(
  text: string,
  tableEl: XmlElement,
  baseRows: readonly NodeJSON[],
  rows: readonly NodeJSON[],
  originOf: (node: NodeJSON) => XmlElement | undefined,
  isHeader: (row: NodeJSON) => boolean,
): Splice[] {
  const splices: Splice[] = [];
  const baseWidths = extractNodeColumnWidths(baseRows);
  const currentWidths = extractNodeColumnWidths(rows);
  let colTwips: number[] | null = null;
  if (currentWidths && !sameColumnWidths(baseWidths, currentWidths)) {
    const patched = patchTableWidths(text, tableEl, currentWidths);
    splices.push(...patched.splices);
    colTwips = patched.colTwips;
  }

  const occupied: boolean[][] = rows.map(() => []);
  rows.forEach((row, r) => {
    const baseRow = baseRows[r] as NodeJSON;
    const tr = originOf(baseRow);
    if (tr) {
      splices.push(
        ...patchRowProperties(
          text,
          tr,
          isHeader(row),
          isHeader(baseRow),
          rowHeightOf(row),
          rowHeightOf(baseRow),
        ),
      );
    }
    let gridCol = 0;
    (row.content ?? []).forEach((cell, c) => {
      while (occupied[r]?.[gridCol]) gridCol++;
      const colspan = Math.max(Math.trunc(Number(cell.attrs?.colspan)) || 1, 1);
      const rowspan = Math.max(Math.trunc(Number(cell.attrs?.rowspan)) || 1, 1);
      for (let dr = 0; dr < rowspan; dr++) {
        const line = occupied[r + dr];
        if (!line) continue;
        for (let dc = 0; dc < colspan; dc++) line[gridCol + dc] = true;
      }
      if (colTwips) {
        const baseCell = (baseRow.content ?? [])[c] as NodeJSON;
        const tc = originOf(baseCell);
        if (tc) {
          const width = colTwips
            .slice(gridCol, gridCol + colspan)
            .reduce((sum, each) => sum + each, 0);
          if (width > 0) splices.push(...patchCellWidth(text, tc, width));
        }
      }
      gridCol += colspan;
    });
  });
  return splices;
}
