import type { NodeJSON } from "../../../shared/blockJson";
import { readProposalAttribute } from "../../../shared/proposals";
import { readWordAtom, wordAtomText } from "../../../shared/wordFiles";
import {
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  WORD_CHANGE_ID,
} from "../../api";
import { child, type XmlElement } from "../../documents/formats/xml";
import { type ReviewReading, type TableCell, tableLayout } from "../../mindText";
import { endOf, type Splice, sliceOf, startOf } from "../packagePatch/text";
import type { Review } from "../wordReview";
import { importedChangesWithin, nodePendings } from "./mind";
import { Properties } from "./properties";
import { type CellOrigin, hasCellLevelTableChanges } from "./tableChanges";
import { CELL_ORDER, patchSameShapeTableSizes, ROW_ORDER, sameTableShape } from "./tableSize";

export type CellTrackTag = "w:cellIns" | "w:cellDel";
export type RowTrackTag = "w:ins" | "w:del";

export interface ResolvedTableMarks {
  rows: Map<XmlElement, Set<RowTrackTag>>;
  cells: Map<XmlElement, Set<CellTrackTag>>;
}

function wordChangeKeys(node: NodeJSON, kind: "insert" | "delete"): Set<string> {
  const suffix = ` ${kind}`;
  const found = new Set<string>();
  for (const key of importedChangesWithin(node).keys()) {
    if (key.startsWith(WORD_CHANGE_ID) && key.endsWith(suffix)) found.add(key);
  }
  return found;
}

const INLINE_LEAVES = /^(?:citation|calculatedFigure|inlineMath|wordAtom|footnote|image)$/;

function hasLiveContent(node: NodeJSON, skipKind: "insert" | "delete"): boolean {
  const skipMark = skipKind === "delete" ? PROPOSAL_DELETE_MARK : PROPOSAL_INSERT_MARK;
  if (node.type === "text") {
    return (
      typeof node.text === "string" &&
      node.text.length > 0 &&
      !(node.marks ?? []).some((mark) => mark.type === skipMark)
    );
  }
  if (node.type && INLINE_LEAVES.test(node.type)) {
    if (readProposalAttribute(node.attrs?.[PROPOSAL_ATTRIBUTE])?.kind === skipKind) return false;
    if (node.type !== "wordAtom") return true;
    const atom = readWordAtom(node.attrs ?? {});
    return (
      atom.kind !== "deletion" &&
      !(atom.kind === "insertion" && (skipKind === "insert" || wordAtomText(atom) === ""))
    );
  }
  return (node.content ?? []).some((each) => hasLiveContent(each, skipKind));
}

/**
 * Whether an imported Word revision mark (`w:cellDel`, `w:cellIns`, or `w:trPr`'s `w:del`/`w:ins`)
 * was resolved in the Note (accepted or refused) or superseded by live User edits.
 */
function importedChangeResolved(
  baseNode: NodeJSON,
  currentNode: NodeJSON,
  kind: "insert" | "delete",
): boolean {
  const baseKeys = wordChangeKeys(baseNode, kind);
  if (baseKeys.size > 0) {
    const currentKeys = wordChangeKeys(currentNode, kind);
    for (const key of baseKeys) {
      if (!currentKeys.has(key)) return true;
    }
  }
  return !hasLiveContent(baseNode, kind) && hasLiveContent(currentNode, kind);
}

const addTag = <T extends string>(map: Map<XmlElement, Set<T>>, el: XmlElement, tag: T) => {
  const set = map.get(el) ?? new Set<T>();
  set.add(tag);
  map.set(el, set);
};

const hasCellTag = (tc: XmlElement, tag: CellTrackTag): boolean => {
  const tcPr = child(tc, "w:tcPr");
  return Boolean(tcPr && child(tcPr, tag));
};

const addCellWithContinued = (
  cells: Map<XmlElement, Set<CellTrackTag>>,
  tc: XmlElement,
  continued: readonly XmlElement[] | undefined,
  tag: CellTrackTag,
) => {
  if (hasCellTag(tc, tag)) addTag(cells, tc, tag);
  for (const each of continued ?? []) {
    if (hasCellTag(each, tag)) addTag(cells, each, tag);
  }
};

/**
 * Finds imported table row (`w:trPr/w:ins`, `w:trPr/w:del`) and cell (`w:tcPr/w:cellIns`,
 * `w:tcPr/w:cellDel`) revision marks that the User resolved or edited past in the Note.
 * When a uniform imported `<w:cellDel>` or `<w:cellIns>` column has any resolved cell, every
 * remaining cell in that column drops the mark too so Word's table widths stay uniform.
 */
export function resolvedTableMarks(
  entries: readonly {
    tr: XmlElement | null;
    baseRow: NodeJSON | undefined;
    row: NodeJSON;
    cells: readonly {
      col: number;
      span: number;
      tc: XmlElement;
      continued?: readonly XmlElement[];
      baseCell: NodeJSON;
      cell: NodeJSON;
    }[];
  }[],
): ResolvedTableMarks {
  const rows = new Map<XmlElement, Set<RowTrackTag>>();
  const cells = new Map<XmlElement, Set<CellTrackTag>>();
  const colTrack = new Map<number, CellTrackTag | null>();
  const colTcs = new Map<number, { tc: XmlElement; continued?: readonly XmlElement[] }[]>();
  const colResolved = new Set<number>();

  for (const entry of entries) {
    let rowDeletedAndWaiting = false;
    if (entry.tr && entry.baseRow) {
      const trPr = child(entry.tr, "w:trPr");
      if (trPr) {
        if (child(trPr, "w:del")) {
          if (importedChangeResolved(entry.baseRow, entry.row, "delete")) {
            addTag(rows, entry.tr, "w:del");
          } else {
            rowDeletedAndWaiting = true;
          }
        }
        if (child(trPr, "w:ins") && importedChangeResolved(entry.baseRow, entry.row, "insert")) {
          addTag(rows, entry.tr, "w:ins");
        }
      }
    }
    for (const each of entry.cells) {
      const hasDel = hasCellTag(each.tc, "w:cellDel");
      const hasIns = hasCellTag(each.tc, "w:cellIns");
      let cellResolved = false;
      if (hasDel && importedChangeResolved(each.baseCell, each.cell, "delete")) {
        addCellWithContinued(cells, each.tc, each.continued, "w:cellDel");
        cellResolved = true;
      }
      if (hasIns && importedChangeResolved(each.baseCell, each.cell, "insert")) {
        addCellWithContinued(cells, each.tc, each.continued, "w:cellIns");
        cellResolved = true;
      }
      if (rowDeletedAndWaiting || each.span !== 1) continue;
      const tag: CellTrackTag | null =
        hasDel && !hasIns ? "w:cellDel" : hasIns && !hasDel ? "w:cellIns" : null;
      const prev = colTrack.get(each.col);
      if (prev === undefined) colTrack.set(each.col, tag);
      else if (prev !== tag) colTrack.set(each.col, null);
      if (tag) {
        const list = colTcs.get(each.col) ?? [];
        list.push({ tc: each.tc, continued: each.continued });
        colTcs.set(each.col, list);
        if (cellResolved) colResolved.add(each.col);
      }
    }
  }

  for (const col of colResolved) {
    const tag = colTrack.get(col);
    if (!tag) continue;
    for (const item of colTcs.get(col) ?? [])
      addCellWithContinued(cells, item.tc, item.continued, tag);
  }
  return { rows, cells };
}

/** Splices `<w:trPr>` and `<w:tcPr>` in place on a `sameShape` table to strip resolved marks. */
export function patchResolvedTableMarks(text: string, resolved: ResolvedTableMarks): Splice[] {
  const splices: Splice[] = [];
  for (const [tr, tags] of resolved.rows) {
    const trPr = child(tr, "w:trPr");
    if (!trPr) continue;
    const props = Properties.ofOrder("w:trPr", sliceOf(text, trPr), ROW_ORDER);
    props.remove(...tags);
    if (props.changed) splices.push({ from: startOf(trPr), to: endOf(trPr), text: props.toXml() });
  }
  for (const [tc, tags] of resolved.cells) {
    const tcPr = child(tc, "w:tcPr");
    if (!tcPr) continue;
    const props = Properties.ofOrder("w:tcPr", sliceOf(text, tcPr), CELL_ORDER);
    props.remove(...tags);
    if (props.changed) splices.push({ from: startOf(tcPr), to: endOf(tcPr), text: props.toXml() });
  }
  return splices;
}

/** Computes resolved marks for a `sameShape` table with layout-aware column coordinates. */
export function sameShapeResolvedMarks(
  baseRows: readonly NodeJSON[],
  rows: readonly NodeJSON[],
  origins: ReadonlyMap<NodeJSON, XmlElement>,
  merged: ReadonlyMap<NodeJSON, readonly XmlElement[]>,
): ResolvedTableMarks {
  const cellIndex = new Map<TableCell, number>();
  const shapes: TableCell[][] = rows.map((row) =>
    (row.content ?? []).map((node, idx) => {
      const cell: TableCell = {
        header: node.type === "tableHeader",
        colspan: Math.max(Math.trunc(Number(node.attrs?.colspan)) || 1, 1),
        rowspan: Math.max(Math.trunc(Number(node.attrs?.rowspan)) || 1, 1),
        align: null,
        content: [],
      };
      cellIndex.set(cell, idx);
      return cell;
    }),
  );
  const layout = tableLayout(shapes);
  return resolvedTableMarks(
    layout.rows.map((slots, r) => {
      const baseRow = baseRows[r] as NodeJSON;
      const row = rows[r] as NodeJSON;
      let col = 0;
      const cells = slots.flatMap((slot) => {
        const span = slot.cell?.colspan ?? 1;
        const start = col;
        col += span;
        if (!slot.cell || slot.continued) return [];
        const c = cellIndex.get(slot.cell);
        const cell = c !== undefined ? (row.content ?? [])[c] : undefined;
        const baseCell =
          c !== undefined ? ((baseRow.content ?? [])[c] as NodeJSON | undefined) : undefined;
        const tc = baseCell ? origins.get(baseCell) : undefined;
        return tc && baseCell && cell
          ? [{ col: start, span, tc, continued: merged.get(baseCell), baseCell, cell }]
          : [];
      });
      return { tr: origins.get(baseRow) ?? null, baseRow, row, cells };
    }),
  );
}

/** Computes resolved imported row/cell marks for a rebuilt table. */
export function rebuiltResolvedMarks(
  layoutRows: readonly (readonly { cell: TableCell | null; continued: boolean }[])[],
  rowOrigins: readonly { tr: XmlElement | null }[],
  baseRows: readonly { tr: XmlElement; node: NodeJSON }[],
  rows: readonly NodeJSON[],
  nodeOf: ReadonlyMap<TableCell, NodeJSON>,
  originOf: (node: NodeJSON) => CellOrigin | null,
): ResolvedTableMarks {
  return resolvedTableMarks(
    layoutRows.map((slots, r) => {
      const tr = rowOrigins[r]?.tr ?? null;
      const baseRow = tr ? baseRows.find((each) => each.tr === tr)?.node : undefined;
      let col = 0;
      const cells = slots.flatMap((slot) => {
        const span = slot.cell?.colspan ?? 1;
        const start = col;
        col += span;
        if (!slot.cell || slot.continued) return [];
        const cell = nodeOf.get(slot.cell);
        const origin = cell ? originOf(cell) : null;
        return cell && origin
          ? [{ col: start, span, tc: origin.tc, baseCell: origin.node, cell }]
          : [];
      });
      return { tr, baseRow, row: rows[r] as NodeJSON, cells };
    }),
  );
}

export const splicesClash = (
  a: readonly Splice[],
  b: readonly Splice[],
  c: readonly Splice[] = [],
): boolean => {
  const hit = (x: Splice, y: Splice) => x.from <= y.to && y.from <= x.to;
  return (
    a.some((x) => b.some((y) => hit(x, y))) ||
    c.some((x) => a.some((y) => hit(x, y)) || b.some((y) => hit(x, y)))
  );
};

/** Returns in-place table splices when the table can be patched in place, or null if it must rebuild. */
export function sameShapeTableSplices(
  text: string,
  element: XmlElement,
  baseRows: readonly NodeJSON[],
  rows: readonly NodeJSON[],
  origins: ReadonlyMap<NodeJSON, XmlElement>,
  merged: ReadonlyMap<NodeJSON, readonly XmlElement[]>,
  reading: ReviewReading | undefined,
  review: Review,
  isHeader: (row: NodeJSON) => boolean,
): Splice[] | null {
  if (!sameTableShape(baseRows, rows)) return null;
  const sizes = patchSameShapeTableSizes(
    text,
    element,
    baseRows,
    rows,
    (node) => origins.get(node),
    isHeader,
  );
  const pendings = rows.map((row) => nodePendings(row, reading));
  if (pendings.some((each) => each.inserted) || hasCellLevelTableChanges(rows, reading))
    return null;
  const resolvedMarks = sameShapeResolvedMarks(baseRows, rows, origins, merged);
  // If a row's imported `w:del` was refused and a new Proposal now deletes that same row, rebuild
  // so the old `w:del` is replaced by the new pending deletion instead of silently stripped.
  if (
    baseRows.some((row, r) => {
      const tr = origins.get(row);
      return Boolean(pendings[r]?.deleted && tr && resolvedMarks.rows.get(tr)?.has("w:del"));
    })
  ) {
    return null;
  }
  const taken = baseRows.flatMap((row, r) =>
    review.rowTakenOut(origins.get(row), pendings[r] ?? {}),
  );
  const resolved = patchResolvedTableMarks(text, resolvedMarks);
  if (splicesClash(taken, sizes, resolved)) return null;
  return [...sizes, ...taken, ...resolved];
}
