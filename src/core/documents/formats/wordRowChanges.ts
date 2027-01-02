import type { NodeJSON } from "../../../shared/blockJson";
import { recordedTarget, type TargetReading, targetTextIn } from "../../../shared/proposals";
import { spanOf } from "../../../shared/tableRows";
import {
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  WORD_CHANGE_ID,
  type WordChangeRequest,
} from "../../api";
import { child, type XmlElement } from "./xml";

/** Normalized Word revision author: empty or whitespace-only attributes compare equal to missing (`null`). */
export const wordAuthor = (value: string | null | undefined): string | null =>
  value?.trim() || null;

const JSON_READING: TargetReading<NodeJSON> = {
  text: (node) => (node.type === "text" ? (node.text ?? "") : null),
  name: (node) => node.type,
  children: (node) => node.content ?? [],
};

/** A Block's text as a Proposal's target reads it, matching `outOfDateProposals` and `proposalsIn`. */
export const nodeTargetText = (node: NodeJSON): string => targetTextIn(node, JSON_READING);

interface TrackedMark {
  mark: XmlElement;
  kind: "delete" | "insert";
}

function trackMarkOf(
  parent: XmlElement,
  prTag: "w:trPr" | "w:tcPr",
  delTag: "w:del" | "w:cellDel",
  insTag: "w:ins" | "w:cellIns",
): TrackedMark | null {
  const pr = child(parent, prTag);
  if (!pr) return null;
  const del = child(pr, delTag);
  if (del) return { mark: del, kind: "delete" };
  const ins = child(pr, insTag);
  return ins ? { mark: ins, kind: "insert" } : null;
}

const rowMarkOf = (tr: XmlElement) => trackMarkOf(tr, "w:trPr", "w:del", "w:ins");
const cellMarkOf = (tc: XmlElement) => trackMarkOf(tc, "w:tcPr", "w:cellDel", "w:cellIns");

/** Strips redundant inner marks of `kind` by `author` inside `roots`, keeping replacement pairs and other authors. */
function stripInnerMarks(
  roots: readonly NodeJSON[],
  kind: "delete" | "insert",
  author: string | null,
  changes: Map<string, WordChangeRequest>,
): string[] {
  const targetMark = kind === "delete" ? PROPOSAL_DELETE_MARK : PROPOSAL_INSERT_MARK;
  const oppositeMark = kind === "delete" ? PROPOSAL_INSERT_MARK : PROPOSAL_DELETE_MARK;
  const oppositeKind = kind === "delete" ? "insert" : "delete";
  const opposite = new Set<string>();
  const walkNodes = (nodes: readonly NodeJSON[], fn: (node: NodeJSON) => void) => {
    for (const node of nodes) {
      if (node.type === "table") continue;
      fn(node);
      if (node.content) walkNodes(node.content, fn);
    }
  };
  walkNodes(roots, (node) => {
    const attr = node.attrs?.[PROPOSAL_ATTRIBUTE] as Record<string, unknown> | undefined;
    if (attr?.kind === oppositeKind && typeof attr.request === "string") opposite.add(attr.request);
    for (const mark of node.marks ?? []) {
      if (mark.type === oppositeMark && typeof mark.attrs?.request === "string") {
        opposite.add(mark.attrs.request);
      }
    }
  });
  const removed = new Set<string>();
  const canStrip = (req: string | null) =>
    req !== null && !opposite.has(req) && changes.get(req)?.author === author;
  walkNodes(roots, (node) => {
    if (node.type === "text" && node.marks) {
      const rest = node.marks.filter((mark) => {
        if (mark.type !== targetMark) return true;
        const req = typeof mark.attrs?.request === "string" ? mark.attrs.request : null;
        if (!canStrip(req)) return true;
        removed.add(req as string);
        return false;
      });
      if (rest.length > 0) node.marks = rest;
      else delete node.marks;
    } else if (node.attrs?.[PROPOSAL_ATTRIBUTE]) {
      const attr = node.attrs[PROPOSAL_ATTRIBUTE] as Record<string, unknown> | undefined;
      const req = typeof attr?.request === "string" ? attr.request : null;
      if (attr?.kind === kind && canStrip(req)) {
        removed.add(req as string);
        delete node.attrs[PROPOSAL_ATTRIBUTE];
      }
    }
  });
  if (removed.size === 0) return [];
  const stillUsed = new Set<string>();
  const scanAll = (nodes: readonly NodeJSON[]) => {
    for (const node of nodes) {
      const attr = node.attrs?.[PROPOSAL_ATTRIBUTE] as Record<string, unknown> | undefined;
      if (typeof attr?.request === "string" && removed.has(attr.request))
        stillUsed.add(attr.request);
      for (const mark of node.marks ?? []) {
        if (typeof mark.attrs?.request === "string" && removed.has(mark.attrs.request))
          stillUsed.add(mark.attrs.request);
      }
      if (node.content) scanAll(node.content);
    }
  };
  scanAll(roots);
  const dropped: string[] = [];
  for (const req of removed) {
    if (!stillUsed.has(req)) {
      changes.delete(req);
      dropped.push(req);
    }
  }
  return dropped;
}

interface CellEntry {
  row: number;
  rowspan: number;
  cellNode: NodeJSON;
  mark: XmlElement;
  kind: "delete" | "insert";
  req: WordChangeRequest;
}

/**
 * Turns a Word table's structural tracked changes (`w:trPr/w:del`, `w:trPr/w:ins`,
 * `w:tcPr/w:cellDel`, `w:tcPr/w:cellIns`) into table-, row-, column-, or cell-level Proposals on
 * the imported table nodes, stripping redundant inner marks by the same author (#5192).
 */
export function absorbTableChanges(input: {
  tableNode: NodeJSON;
  rows: readonly { element: XmlElement }[];
  tableRows: readonly NodeJSON[];
  origins: ReadonlyMap<NodeJSON, XmlElement>;
  merged: ReadonlyMap<NodeJSON, readonly XmlElement[]>;
  place: (element: XmlElement) => string;
  changes: Map<string, WordChangeRequest>;
  requestOf: (element: XmlElement) => WordChangeRequest;
  absorbed: Set<XmlElement>;
  absorbedChanges?: Map<string, string[]>;
}): void {
  const { tableNode, rows, tableRows, origins, merged, place, changes, requestOf, absorbed } =
    input;
  if (tableRows.length === 0) return;
  const absorbCell = (cellNode: NodeJSON, kind: "delete" | "insert", author: string | null) => {
    const tc = origins.get(cellNode);
    for (const each of tc ? [tc, ...(merged.get(cellNode) ?? [])] : []) {
      const cm = cellMarkOf(each);
      if (cm && cm.kind === kind && requestOf(cm.mark).author === author) absorbed.add(cm.mark);
    }
  };
  const attach = (
    nodes: readonly NodeJSON[],
    roots: readonly NodeJSON[],
    mark: XmlElement,
    kind: "delete" | "insert",
    req: WordChangeRequest,
  ) => {
    const id = `${WORD_CHANGE_ID}${place(mark)}`;
    const dropped = stripInnerMarks(roots, kind, req.author, changes);
    if (input.absorbedChanges && dropped.length > 0) input.absorbedChanges.set(id, dropped);
    changes.set(id, req);
    const target = recordedTarget(kind === "delete" ? nodes.map(nodeTargetText).join("") : "");
    for (const node of nodes) {
      node.attrs = { ...node.attrs, [PROPOSAL_ATTRIBUTE]: { id, request: id, target, kind } };
    }
  };

  const rowMarks = rows.map((row) => rowMarkOf(row.element));
  const firstRow = rowMarks[0];
  if (
    firstRow &&
    rowMarks.every(
      (mark) =>
        mark !== null &&
        mark.kind === firstRow.kind &&
        requestOf(mark.mark).author === requestOf(firstRow.mark).author,
    )
  ) {
    const req = requestOf(firstRow.mark);
    attach([tableNode], tableRows, firstRow.mark, firstRow.kind, req);
    for (const mark of rowMarks) if (mark) absorbed.add(mark.mark);
    for (const row of tableRows) {
      for (const cell of row.content ?? []) absorbCell(cell, firstRow.kind, req.author);
    }
    return;
  }

  const absorbedRows = new Set<number>();
  rowMarks.forEach((mark, r) => {
    const rowNode = tableRows[r];
    if (!mark || !rowNode) return;
    const req = requestOf(mark.mark);
    attach([rowNode], rowNode.content ?? [], mark.mark, mark.kind, req);
    absorbed.add(mark.mark);
    absorbedRows.add(r);
    for (const cell of rowNode.content ?? []) absorbCell(cell, mark.kind, req.author);
  });

  const taken = tableRows.map(() => new Set<number>());
  const colSlots = new Map<
    number,
    { rows: Set<number>; wide: boolean; entries: CellEntry[]; absorbedRowCells: CellEntry[] }
  >();
  const allCells: CellEntry[] = [];
  const liveRows = tableRows.length - absorbedRows.size;
  for (let r = 0; r < tableRows.length; r++) {
    let col = 0;
    for (const cellNode of tableRows[r]?.content ?? []) {
      while (taken[r]?.has(col)) col++;
      const across = spanOf(cellNode.attrs?.colspan);
      const down = Math.min(spanOf(cellNode.attrs?.rowspan), tableRows.length - r);
      for (let rr = r; rr < r + down; rr++)
        for (let cc = col; cc < col + across; cc++) taken[rr]?.add(cc);
      const tc = origins.get(cellNode);
      const cm = tc ? cellMarkOf(tc) : null;
      const entry: CellEntry | null = cm
        ? {
            row: r,
            rowspan: down,
            cellNode,
            mark: cm.mark,
            kind: cm.kind,
            req: requestOf(cm.mark),
          }
        : null;
      if (!absorbedRows.has(r)) {
        if (entry) allCells.push(entry);
        for (let cc = col; cc < col + across; cc++) {
          let slot = colSlots.get(cc);
          if (!slot) {
            slot = { rows: new Set(), wide: false, entries: [], absorbedRowCells: [] };
            colSlots.set(cc, slot);
          }
          if (across > 1) slot.wide = true;
          for (let rr = r; rr < r + down; rr++) if (!absorbedRows.has(rr)) slot.rows.add(rr);
          if (entry && across === 1) slot.entries.push(entry);
        }
      } else if (entry && across === 1) {
        const rowMark = rowMarks[r];
        const sameAsRow =
          rowMark !== null &&
          rowMark !== undefined &&
          rowMark.kind === entry.kind &&
          requestOf(rowMark.mark).author === entry.req.author;
        if (!sameAsRow) {
          let slot = colSlots.get(col);
          if (!slot) {
            slot = { rows: new Set(), wide: false, entries: [], absorbedRowCells: [] };
            colSlots.set(col, slot);
          }
          slot.absorbedRowCells.push(entry);
        }
      }
      col += across;
    }
  }

  const handled = new Set<NodeJSON>();
  for (const slot of colSlots.values()) {
    if (slot.wide || slot.rows.size < liveRows || slot.entries.length === 0) continue;
    const first = slot.entries[0] as CellEntry;
    const covered = new Set<number>();
    for (const entry of slot.entries) {
      if (entry.kind !== first.kind || entry.req.author !== first.req.author) {
        covered.clear();
        break;
      }
      for (let rr = entry.row; rr < entry.row + entry.rowspan; rr++) {
        if (!absorbedRows.has(rr)) covered.add(rr);
      }
    }
    if (covered.size !== liveRows) continue;
    const extra = slot.absorbedRowCells.filter(
      (entry) => entry.kind === first.kind && entry.req.author === first.req.author,
    );
    const cells = [...slot.entries, ...extra]
      .sort((a, b) => a.row - b.row)
      .map((entry) => entry.cellNode);
    attach(
      cells,
      cells.flatMap((cell) => cell.content ?? []),
      first.mark,
      first.kind,
      first.req,
    );
    for (const cell of cells) {
      absorbCell(cell, first.kind, first.req.author);
      handled.add(cell);
    }
  }

  for (const entry of allCells) {
    if (handled.has(entry.cellNode)) continue;
    attach([entry.cellNode], entry.cellNode.content ?? [], entry.mark, entry.kind, entry.req);
    absorbCell(entry.cellNode, entry.kind, entry.req.author);
  }
}
