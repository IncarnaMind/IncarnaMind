import type { NodeJSON } from "../../../shared/blockJson";
import { readProposalAttribute } from "../../../shared/proposals";
import { PROPOSAL_ATTRIBUTE } from "../../api";
import { wordAuthor } from "../../documents/formats/wordRowChanges";
import { child, type XmlElement } from "../../documents/formats/xml";
import { type TableCell, tableLayout } from "../../mindText";
import { endOf, type Splice, sliceOf, startOf } from "../packagePatch/text";
import { Properties } from "./properties";
import type { CellOrigin } from "./tableChanges";
import { CELL_ORDER, ROW_ORDER } from "./tableSize";
import { ownProposalResolved } from "./wholeChanges";

export type CellTrackTag = "w:cellIns" | "w:cellDel";
export type RowTrackTag = "w:ins" | "w:del";

export interface ResolvedTableMarks {
  rows: Map<XmlElement, Set<RowTrackTag>>;
  cells: Map<XmlElement, Set<CellTrackTag>>;
  resolvedCols: Map<number, CellTrackTag>;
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
export interface TableResolvedFlags {
  del?: { id: string; author: string | null };
  ins?: { id: string; author: string | null };
  waitingDel?: boolean;
  waitingIns?: boolean;
  hasTyped?: (row: NodeJSON, cell: NodeJSON) => boolean;
}

const matchesResolvedAuthor = (
  mark: XmlElement | undefined,
  flag: { author: string | null } | undefined,
): boolean =>
  Boolean(flag && mark && wordAuthor(mark.attrs["w:author"]) === wordAuthor(flag.author));

export function resolvedTableMarks(
  entries: readonly {
    tr: XmlElement | null;
    baseRow: NodeJSON | undefined;
    row: NodeJSON;
    cells: readonly {
      col: number;
      span: number;
      tc: XmlElement | null;
      continued?: readonly XmlElement[];
      baseCell?: NodeJSON;
      cell: NodeJSON;
    }[];
  }[],
  tableResolved?: TableResolvedFlags,
): ResolvedTableMarks {
  const rows = new Map<XmlElement, Set<RowTrackTag>>();
  const cells = new Map<XmlElement, Set<CellTrackTag>>();
  const colTrack = new Map<number, CellTrackTag | null>();
  const colTcs = new Map<number, { tc: XmlElement; continued?: readonly XmlElement[] }[]>();
  const colResolved = new Map<number, CellTrackTag | "any">();

  for (const entry of entries) {
    let rowDeletedAndWaiting = false;
    let rowInsertedAndWaiting = false;
    let rowResolvedDel: { author: string | null } | undefined;
    let rowResolvedIns: { author: string | null } | undefined;
    const typedByCell = new Map<NodeJSON, boolean>();
    const cellTyped = (cell: NodeJSON): boolean => {
      const cached = typedByCell.get(cell);
      if (cached !== undefined) return cached;
      const result = Boolean(tableResolved?.hasTyped?.(entry.row, cell));
      typedByCell.set(cell, result);
      return result;
    };
    let rowTypedCache: boolean | undefined;
    const rowTyped = () => (rowTypedCache ??= (entry.row.content ?? []).some(cellTyped));
    const curRowProp = readProposalAttribute(entry.row.attrs?.[PROPOSAL_ATTRIBUTE]);
    const tableFlag = (kind: "delete" | "insert") => {
      const flag = kind === "delete" ? tableResolved?.del : tableResolved?.ins;
      return curRowProp?.kind === kind && curRowProp.id === flag?.id ? undefined : flag;
    };
    const [tableDel, tableIns] = [tableFlag("delete"), tableFlag("insert")];
    const trPr = entry.tr && entry.baseRow ? child(entry.tr, "w:trPr") : undefined;
    if (entry.tr && entry.baseRow && trPr) {
      const trDel = child(trPr, "w:del");
      if (trDel) {
        if (
          matchesResolvedAuthor(trDel, tableDel) ||
          ownProposalResolved(
            entry.baseRow,
            entry.row,
            "delete",
            Boolean(tableResolved?.waitingDel),
          ) ||
          rowTyped()
        ) {
          addTag(rows, entry.tr, "w:del");
          rowResolvedDel = { author: wordAuthor(trDel.attrs["w:author"]) };
        } else rowDeletedAndWaiting = true;
      }
      const trIns = child(trPr, "w:ins");
      if (trIns) {
        if (
          matchesResolvedAuthor(trIns, tableIns) ||
          ownProposalResolved(
            entry.baseRow,
            entry.row,
            "insert",
            Boolean(tableResolved?.waitingIns),
          ) ||
          rowTyped()
        ) {
          addTag(rows, entry.tr, "w:ins");
          rowResolvedIns = { author: wordAuthor(trIns.attrs["w:author"]) };
        } else rowInsertedAndWaiting = true;
      }
    }
    const waitingDel = rowDeletedAndWaiting || Boolean(tableResolved?.waitingDel);
    const waitingIns = rowInsertedAndWaiting || Boolean(tableResolved?.waitingIns);
    for (const each of entry.cells) {
      if (!each.tc || !each.baseCell) {
        if (each.span === 1 && cellTyped(each.cell) && !colResolved.has(each.col))
          colResolved.set(each.col, "w:cellDel");
        continue;
      }
      const tcPr = child(each.tc, "w:tcPr");
      const cellDel = tcPr && child(tcPr, "w:cellDel");
      const cellIns = tcPr && child(tcPr, "w:cellIns");
      const [hasDel, hasIns] = [Boolean(cellDel), Boolean(cellIns)];
      let cellResolved = false;
      if (
        hasDel &&
        (matchesResolvedAuthor(cellDel, tableDel) ||
          matchesResolvedAuthor(cellDel, rowResolvedDel) ||
          ownProposalResolved(each.baseCell, each.cell, "delete", waitingDel) ||
          cellTyped(each.cell))
      ) {
        addCellWithContinued(cells, each.tc, each.continued, "w:cellDel");
        cellResolved = true;
      }
      if (
        hasIns &&
        (matchesResolvedAuthor(cellIns, tableIns) ||
          matchesResolvedAuthor(cellIns, rowResolvedIns) ||
          ownProposalResolved(each.baseCell, each.cell, "insert", waitingIns) ||
          cellTyped(each.cell))
      ) {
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
        if (cellResolved) colResolved.set(each.col, "any");
      }
    }
  }

  const resolvedCols = new Map<number, CellTrackTag>();
  for (const [col, only] of colResolved) {
    const tag = colTrack.get(col);
    if (!tag || (only !== "any" && tag !== only)) continue;
    resolvedCols.set(col, tag);
    for (const item of colTcs.get(col) ?? [])
      addCellWithContinued(cells, item.tc, item.continued, tag);
  }
  return { rows, cells, resolvedCols };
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
  tableResolved?: TableResolvedFlags,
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
    tableResolved,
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
  merged: ReadonlyMap<NodeJSON, readonly XmlElement[]>,
  tableResolved?: TableResolvedFlags,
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
        const cell = slot.cell && !slot.continued ? nodeOf.get(slot.cell) : undefined;
        if (!cell) return [];
        const origin = originOf(cell);
        return [
          origin
            ? {
                col: start,
                span,
                tc: origin.tc,
                continued: merged.get(origin.node),
                baseCell: origin.node,
                cell,
              }
            : { col: start, span, tc: null, cell },
        ];
      });
      return { tr, baseRow, row: rows[r] as NodeJSON, cells };
    }),
    tableResolved,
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
