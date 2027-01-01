import type { NodeJSON } from "../../../shared/blockJson";
import { pxToTwips } from "../../../shared/lengthUnits";
import { child, walk, type XmlElement } from "../../documents/formats/xml";
import type { RowHeightRule } from "../../tableDimensions";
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
export const CELL_ORDER = [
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

export function rowHeightRuleOf(row: NodeJSON): RowHeightRule | null {
  return row.attrs?.heightRule === "exact" ? "exact" : null;
}

function trHeightXml(heightPx: number, rule: RowHeightRule | null): string {
  const hRule = rule === "exact" ? "exact" : "atLeast";
  return `<w:trHeight w:val="${Math.max(1, pxToTwips(heightPx))}" w:hRule="${hRule}"/>`;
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
  heightRule: RowHeightRule | null = null,
  baseHeightRule: RowHeightRule | null = null,
): Splice[] {
  const headerChanged = header !== baseHeader;
  const heightChanged = heightPx !== baseHeightPx || heightRule !== baseHeightRule;
  if (!headerChanged && !heightChanged) return [];

  const trPr = child(tr, "w:trPr");
  const props = Properties.ofOrder("w:trPr", trPr ? sliceOf(text, trPr) : "", ROW_ORDER);
  if (headerChanged) {
    if (header) props.set("w:tblHeader", "<w:tblHeader/>");
    else props.remove("w:tblHeader");
  }
  if (heightChanged) {
    if (heightPx !== null && heightPx > 0) {
      props.set("w:trHeight", trHeightXml(heightPx, heightRule));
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

/**
 * Builds `w:trPr` XML for a rebuilt row: keeps the original `w:trHeight` element untouched
 * (including `w:hRule="exact"`) when the row's height did not change, and writes a new one only
 * when the row is new or its height/rule changed.
 */
export function rebuiltRowProperties(
  text: string,
  tr: XmlElement | null,
  row: NodeJSON,
  baseRow: NodeJSON | undefined,
  header: boolean,
  stripMarks?: ReadonlySet<"w:ins" | "w:del">,
): string {
  const trPr = tr ? child(tr, "w:trPr") : undefined;
  const props = Properties.ofOrder("w:trPr", trPr ? sliceOf(text, trPr) : "", ROW_ORDER);
  props.remove("w:gridBefore", "w:gridAfter", "w:wBefore", "w:wAfter");
  if (stripMarks && stripMarks.size > 0) props.remove(...stripMarks);
  if (header) props.set("w:tblHeader", "<w:tblHeader/>");
  else props.remove("w:tblHeader");
  const heightPx = rowHeightOf(row);
  const baseHeightPx = baseRow ? rowHeightOf(baseRow) : null;
  const heightRule = rowHeightRuleOf(row);
  const baseHeightRule = baseRow ? rowHeightRuleOf(baseRow) : null;
  const heightChanged = !trPr || heightPx !== baseHeightPx || heightRule !== baseHeightRule;
  if (heightChanged) {
    if (heightPx !== null && heightPx > 0) {
      props.set("w:trHeight", trHeightXml(heightPx, heightRule));
    } else {
      props.remove("w:trHeight");
    }
  }
  return props.toXml();
}

/** Whether a table has the rows, cells and merges it had. */
export function sameTableShape(baseRows: readonly NodeJSON[], rows: readonly NodeJSON[]): boolean {
  const span = (cell: NodeJSON | undefined, name: string) =>
    Math.max(Math.trunc(Number(cell?.attrs?.[name])) || 1, 1);
  return (
    rows.length === baseRows.length &&
    rows.every((row, r) => {
      const baseCells = baseRows[r]?.content ?? [];
      const cells = row.content ?? [];
      return (
        cells.length === baseCells.length &&
        cells.every((cell, c) =>
          ["colspan", "rowspan"].every((name) => span(cell, name) === span(baseCells[c], name)),
        )
      );
    })
  );
}

/**
 * Computes all dimension splices for a `sameShape` table in Word patch export:
 * table/grid/cell widths when `colwidth` changed (including vertically merged continuation cells
 * whose `<w:tc>` carries `<w:vMerge/>`), and row properties (`w:tblHeader` and `w:trHeight`).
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

  rows.forEach((row, r) => {
    const baseRow = baseRows[r] as NodeJSON;
    const tr = originOf(baseRow);
    if (!tr) return;
    splices.push(
      ...patchRowProperties(
        text,
        tr,
        isHeader(row),
        isHeader(baseRow),
        rowHeightOf(row),
        rowHeightOf(baseRow),
        rowHeightRuleOf(row),
        rowHeightRuleOf(baseRow),
      ),
    );
    if (!colTwips) return;
    const trPr = child(tr, "w:trPr");
    let xmlCol = Math.max(
      0,
      Math.trunc(Number(trPr && child(trPr, "w:gridBefore")?.attrs["w:val"])) || 0,
    );
    for (const el of walk(tr, (node) => node.name !== "w:tc")) {
      if (el.name !== "w:tc") continue;
      const tcPr = child(el, "w:tcPr");
      const span = Math.max(
        1,
        Math.trunc(Number(tcPr && child(tcPr, "w:gridSpan")?.attrs["w:val"])) || 1,
      );
      const width = colTwips.slice(xmlCol, xmlCol + span).reduce((sum, each) => sum + each, 0);
      if (width > 0) splices.push(...patchCellWidth(text, el, width));
      xmlCol += span;
    }
  });
  return splices;
}
