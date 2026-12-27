import type { NodeJSON } from "../../../shared/blockJson";
import { spanOf } from "../../../shared/tableRows";
import type { XmlElement } from "../../documents/formats/xml";
import type { WordIds } from "../wordml";
import { changedBy, type Tracking } from "../wordReview";
import { Properties } from "./properties";
import type { CellOrigin } from "./tableChanges";
import { CELL_ORDER } from "./tableSize";

export interface RemovedBaseColumn {
  at: number;
  width: number;
  byRow: Map<XmlElement, { tc: XmlElement; node: NodeJSON }>;
}

/** Finds base columns deleted across every surviving row so `trackChanges` can emit `<w:cellDel>`. */
export function removedBaseColumns(
  baseRows: readonly { tr: XmlElement; node: NodeJSON }[],
  rows: readonly NodeJSON[],
  rowOrigins: readonly { tr: XmlElement | null }[],
  originOf: (cell: NodeJSON) => CellOrigin | null,
  origins: ReadonlyMap<NodeJSON, XmlElement>,
  baseWidths: readonly number[],
  fallbackWidth: number,
  currentColumns: number,
): RemovedBaseColumn[] {
  const surviving = rowOrigins.flatMap((each) =>
    each.tr ? baseRows.filter((b) => b.tr === each.tr) : [],
  );
  if (surviving.length === 0) return [];
  const usedTcs = new Set<XmlElement>();
  for (const row of rows) {
    for (const cell of row.content ?? []) {
      const origin = originOf(cell);
      if (!origin) continue;
      if (spanOf(cell.attrs?.colspan) > spanOf(origin.node.attrs?.colspan)) return [];
      usedTcs.add(origin.tc);
    }
  }
  const baseByRow = new Map<XmlElement, Map<number, { tc: XmlElement; node: NodeJSON }>>();
  let maxCols = 0;
  for (const baseRow of surviving) {
    const map = new Map<number, { tc: XmlElement; node: NodeJSON }>();
    let col = 0;
    for (const cell of baseRow.node.content ?? []) {
      const tc = origins.get(cell);
      const across = spanOf(cell.attrs?.colspan);
      if (tc && across === 1 && spanOf(cell.attrs?.rowspan) === 1) map.set(col, { tc, node: cell });
      col += across;
    }
    maxCols = Math.max(maxCols, col);
    baseByRow.set(baseRow.tr, map);
  }
  const removed: RemovedBaseColumn[] = [];
  let keptSoFar = 0;
  for (let c = 0; c < maxCols; c++) {
    const byRow = new Map<XmlElement, { tc: XmlElement; node: NodeJSON }>();
    if (
      surviving.every((baseRow) => {
        const entry = baseByRow.get(baseRow.tr)?.get(c);
        if (!entry || usedTcs.has(entry.tc)) return false;
        byRow.set(baseRow.tr, entry);
        return true;
      })
    ) {
      removed.push({
        at: Math.min(keptSoFar, currentColumns),
        width: baseWidths[c] || fallbackWidth,
        byRow,
      });
    } else keptSoFar++;
  }
  return removed;
}

/** Emits `<w:tc>` deletions for every User-deleted column positioned at `at` in row `tr`. */
export function deletedColumnsAt(
  removed: readonly RemovedBaseColumn[],
  tr: XmlElement | null,
  at: number,
  userDelete: Tracking | null,
  ids: WordIds,
  removeCell: (tc: XmlElement, node: NodeJSON) => string,
): string {
  if (!userDelete || removed.length === 0) return "";
  let out = "";
  for (const each of removed) {
    if (each.at !== at) continue;
    const entry = tr ? each.byRow.get(tr) : undefined;
    const removedTcXml = entry ? removeCell(entry.tc, entry.node) : null;
    const cellDel = `<w:cellDel w:id="${ids.take("annotation")}"${changedBy(userDelete)}/>`;
    if (!removedTcXml) {
      out += `<w:tc><w:tcPr><w:tcW w:w="${Math.max(1, each.width)}" w:type="dxa"/>${cellDel}</w:tcPr><w:p/></w:tc>`;
      continue;
    }
    const tcPrMatch = removedTcXml.match(/<w:tcPr\b[^>]*>[\s\S]*?<\/w:tcPr>|<w:tcPr\b[^>]*\/>/);
    if (tcPrMatch) {
      const props = Properties.ofOrder("w:tcPr", tcPrMatch[0], CELL_ORDER);
      props.set("w:cellDel", cellDel);
      out += removedTcXml.replace(tcPrMatch[0], props.toXml());
    } else {
      out += removedTcXml.replace(/<w:tc\b[^>]*>/, (open) => `${open}<w:tcPr>${cellDel}</w:tcPr>`);
    }
  }
  return out;
}

/** Inserts `<w:gridCol>` entries for User-deleted columns into `columnWidths`. */
export function gridXmlWithDeleted(
  columnWidths: readonly number[],
  removed: readonly RemovedBaseColumn[],
): string {
  const widths: number[] = [];
  for (let col = 0; col <= columnWidths.length; col++) {
    for (const each of removed) if (each.at === col) widths.push(each.width);
    const w = columnWidths[col];
    if (w !== undefined) widths.push(w);
  }
  return `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>`;
}
