import type { NodeJSON } from "../../../shared/blockJson";
import { spanOf } from "../../../shared/tableRows";
import { child, parseXml, type XmlElement } from "../../documents/formats/xml";
import { endOf, startOf } from "../packagePatch/text";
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
  const currentEndOfTc = new Map<XmlElement, number>();
  for (const row of rows) {
    let curCol = 0;
    for (const cell of row.content ?? []) {
      const span = spanOf(cell.attrs?.colspan);
      const origin = originOf(cell);
      if (origin) {
        if (span > spanOf(origin.node.attrs?.colspan)) return [];
        usedTcs.add(origin.tc);
        currentEndOfTc.set(origin.tc, curCol + span);
      }
      curCol += span;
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
  let nextAt = 0;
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
      // A refused imported `<w:cellIns>` column is dropped rather than re-deleted by the User,
      // matching Reject All on any removed row that still carries that `<w:cellIns>` (#5192).
      const allImportedIns = [...byRow.values()].every(({ tc }) => {
        const tcPr = child(tc, "w:tcPr");
        return tcPr !== undefined && child(tcPr, "w:cellIns") !== undefined;
      });
      if (!allImportedIns) {
        removed.push({
          at: Math.min(nextAt, currentColumns),
          width: baseWidths[c] || fallbackWidth,
          byRow,
        });
      }
    } else {
      let advanced = nextAt + 1;
      for (const baseRow of surviving) {
        const tc = baseByRow.get(baseRow.tr)?.get(c)?.tc;
        const end = tc ? currentEndOfTc.get(tc) : undefined;
        if (end !== undefined) advanced = Math.max(advanced, end);
      }
      nextAt = advanced;
    }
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
    const tcEl = parseXml(removedTcXml);
    const tcPr = child(tcEl, "w:tcPr");
    if (tcPr) {
      const from = startOf(tcPr);
      const to = endOf(tcPr);
      const props = Properties.ofOrder("w:tcPr", removedTcXml.slice(from, to), CELL_ORDER);
      props.remove("w:cellIns", "w:cellMerge");
      props.set("w:cellDel", cellDel);
      out += removedTcXml.slice(0, from) + props.toXml() + removedTcXml.slice(to);
    } else if (tcEl.openEnd !== undefined) {
      out += `${removedTcXml.slice(0, tcEl.openEnd)}<w:tcPr>${cellDel}</w:tcPr>${removedTcXml.slice(tcEl.openEnd)}`;
    } else {
      out += removedTcXml;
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
