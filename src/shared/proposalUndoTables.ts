import * as Y from "yjs";
import { PROPOSAL_ATTRIBUTE, type ProposalAttribute } from "../core/api";
import { gridOf } from "./proposals";
import { layoutGrid, spanOf } from "./tableRows";

export interface RowCellEdit {
  added: number[];
  removed: { liveIdx: number; span: number }[];
}

export interface TableUndoTracker {
  restored: Map<Y.XmlElement, Set<Y.XmlElement>>;
  rowEdits: Map<Y.XmlElement, Map<Y.XmlElement, RowCellEdit>>;
}

export const createTableUndoTracker = (): TableUndoTracker => ({
  restored: new Map(),
  rowEdits: new Map(),
});

const xmlChildren = (el: Y.XmlElement) =>
  el.toArray().filter((each): each is Y.XmlElement => each instanceof Y.XmlElement);

const isCellInsert = (
  row: ProposalAttribute | null,
  cell: ProposalAttribute | null,
): cell is ProposalAttribute =>
  cell?.kind === "insert" && !(row?.id === cell.id && row.kind === "insert");

const wasInsertedIn = (item: Y.Item | null, beforeState: ReadonlyMap<number, number>) =>
  item !== null && item.id.clock >= (beforeState.get(item.id.client) ?? 0);

function emptyCell(tag: "tableHeader" | "tableCell", ref?: ProposalAttribute): Y.XmlElement {
  const cell = new Y.XmlElement(tag);
  const attrs = cell as unknown as Y.XmlElement<Record<string, object | number | string | null>>;
  attrs.setAttribute("colspan", 1);
  attrs.setAttribute("rowspan", 1);
  if (ref) attrs.setAttribute(PROPOSAL_ATTRIBUTE, { ...ref });
  cell.insert(0, [new Y.XmlElement("paragraph")]);
  return cell;
}

/** Records table row restorations and per-row cell additions/removals from one Undo/Redo step. */
export function recordTableUndo(tr: Y.Transaction, tracker: TableUndoTracker): void {
  for (const [target, keys] of tr.changed) {
    if (!(target instanceof Y.XmlElement)) continue;
    if (target.nodeName === "table") {
      const rows = tracker.restored.get(target) ?? new Set<Y.XmlElement>();
      for (const child of target.toArray()) {
        if (
          child instanceof Y.XmlElement &&
          child.nodeName === "tableRow" &&
          wasInsertedIn(child._item, tr.beforeState)
        ) {
          rows.add(child);
        }
      }
      if (rows.size > 0) tracker.restored.set(target, rows);
      continue;
    }
    if (
      target.nodeName !== "tableRow" ||
      !keys.has(null) ||
      !(target.parent instanceof Y.XmlElement) ||
      target.parent.nodeName !== "table" ||
      target._item?.deleted ||
      wasInsertedIn(target._item, tr.beforeState)
    ) {
      continue;
    }
    const added: number[] = [];
    const removed: { liveIdx: number; span: number }[] = [];
    let liveIdx = 0;
    for (let item = target._start; item !== null; item = item.right) {
      if (!(item.content instanceof Y.ContentType) || !(item.content.type instanceof Y.XmlElement))
        continue;
      const cellEl = item.content.type;
      if (item.deleted) {
        if (Y.isDeleted(tr.deleteSet, item.id)) {
          removed.push({ liveIdx, span: spanOf(cellEl.getAttribute("colspan")) });
        }
        continue;
      }
      if (wasInsertedIn(item, tr.beforeState)) added.push(liveIdx);
      liveIdx++;
    }
    if (added.length === 0 && removed.length === 0) continue;
    const byRow = tracker.rowEdits.get(target.parent) ?? new Map<Y.XmlElement, RowCellEdit>();
    byRow.set(target, { added, removed });
    tracker.rowEdits.set(target.parent, byRow);
  }
}

/** Keeps table rows restored by Undo/Redo aligned with open or resolved suggested columns. */
function alignRestoredRows(doc: Y.Doc, touched: ReadonlyMap<Y.XmlElement, Set<Y.XmlElement>>) {
  const live = [...touched].filter(
    ([table, rows]) => table.doc === doc && !table._item?.deleted && rows.size > 0,
  );
  if (live.length === 0) return;
  doc.transact(() => {
    for (const [table, restored] of live) {
      const rows = xmlChildren(table);
      const base = rows.flatMap((row, r) => (restored.has(row) ? [] : [r]));
      if (base.length === 0) continue;
      const grid = gridOf(table);
      const { starts, widths } = layoutGrid(grid);
      const baseWidth = widths[base[0] as number] ?? 0;
      if (baseWidth === 0 || !base.every((r) => widths[r] === baseWidth)) continue;
      const baseIds = new Set<string>();
      const cols = new Map<number, ProposalAttribute>();
      for (const r of base) {
        const row = grid[r];
        row?.cells.forEach((cell, c) => {
          if (cell.ref) baseIds.add(cell.ref.id);
          const col = starts[r]?.[c];
          if (col !== undefined && cell.span === 1 && isCellInsert(row.ref, cell.ref))
            cols.set(col, cols.get(col) ?? cell.ref);
        });
      }
      const open = [...cols.entries()].sort(([a], [b]) => a - b);
      for (const [r, rowEl] of rows.entries()) {
        const rowGrid = grid[r];
        if (!rowGrid || !restored.has(rowEl)) continue;
        const width = widths[r] ?? 0;
        const drop = rowGrid.cells.flatMap((cell, c) =>
          cell.span === 1 && isCellInsert(rowGrid.ref, cell.ref) && !baseIds.has(cell.ref.id)
            ? [c]
            : [],
        );
        const present = new Set(
          rowGrid.cells.flatMap((cell, c) => (!drop.includes(c) && cell.ref ? [cell.ref.id] : [])),
        );
        const missing = open.filter(([, ref]) => !present.has(ref.id));
        const toDrop = width - drop.length + missing.length >= baseWidth ? drop : [];
        const afterWidth = width - toDrop.length + missing.length;
        if (
          toDrop.length === 0 &&
          drop.length === 0 &&
          missing.length === 0 &&
          afterWidth === baseWidth
        )
          continue;
        const cells = xmlChildren(rowEl);
        if (toDrop.length === 0) {
          // Suggested column was accepted while this row was undone; clear the stale mark.
          for (const c of drop) cells[c]?.removeAttribute(PROPOSAL_ATTRIBUTE);
        } else {
          for (const c of [...toDrop].reverse()) {
            const at = cells[c] ? rowEl.toArray().indexOf(cells[c]) : -1;
            if (at >= 0) rowEl.delete(at, 1);
          }
        }
        const tag = xmlChildren(rowEl)[0]?.nodeName === "tableHeader" ? "tableHeader" : "tableCell";
        for (const [col, ref] of missing) {
          const at = (layoutGrid(gridOf(table)).starts[r] ?? []).findIndex((s) => s >= col);
          const before = at === -1 ? null : xmlChildren(rowEl)[at];
          rowEl.insert(before ? rowEl.toArray().indexOf(before) : rowEl.length, [
            emptyCell(tag, ref),
          ]);
        }
        if (afterWidth < baseWidth) {
          for (let i = 0; i < baseWidth - afterWidth; i++) {
            rowEl.insert(rowEl.length, [emptyCell(tag)]);
          }
        } else if (afterWidth > baseWidth) {
          let excess = afterWidth - baseWidth;
          const liveCells = xmlChildren(rowEl);
          for (let c = liveCells.length - 1; c >= 0 && excess > 0; c--) {
            const cell = liveCells[c] as Y.XmlElement;
            if (spanOf(cell.getAttribute("colspan")) !== 1) continue;
            if (spanOf(cell.getAttribute("rowspan")) !== 1) continue;
            const at = rowEl.toArray().indexOf(cell);
            if (at >= 0) {
              rowEl.delete(at, 1);
              excess--;
            }
          }
        }
      }
    }
  }, "agent");
}

function removeColumnFromRow(table: Y.XmlElement, r: number, rowEl: Y.XmlElement, col: number) {
  const curGrid = gridOf(table);
  const rowStarts = layoutGrid(curGrid).starts[r] ?? [];
  const c = rowStarts.findLastIndex((s) => s <= col);
  const cellGrid = c >= 0 ? curGrid[r]?.cells[c] : undefined;
  const cellStart = rowStarts[c];
  if (c < 0 || !cellGrid || cellStart === undefined || col >= cellStart + cellGrid.span) return;
  const cellEl = xmlChildren(rowEl)[c];
  if (!cellEl) return;
  if (cellGrid.span > 1) {
    (cellEl as unknown as Y.XmlElement<Record<string, number>>).setAttribute(
      "colspan",
      cellGrid.span - 1,
    );
  } else if ((cellGrid.rowspan ?? 1) === 1) {
    const at = rowEl.toArray().indexOf(cellEl);
    if (at >= 0) rowEl.delete(at, 1);
  }
}

function insertColumnInRow(
  table: Y.XmlElement,
  r: number,
  rowEl: Y.XmlElement,
  col: number,
  tag: "tableHeader" | "tableCell",
  ref?: ProposalAttribute,
) {
  const curGrid = gridOf(table);
  const rowStarts = layoutGrid(curGrid).starts[r] ?? [];
  const covering = rowStarts.findLastIndex((s) => s < col);
  const coverCell = covering >= 0 ? curGrid[r]?.cells[covering] : undefined;
  const coverStart = rowStarts[covering];
  if (covering >= 0 && coverCell && coverStart !== undefined && col < coverStart + coverCell.span) {
    const cellEl = xmlChildren(rowEl)[covering];
    if (cellEl) {
      (cellEl as unknown as Y.XmlElement<Record<string, number>>).setAttribute(
        "colspan",
        coverCell.span + 1,
      );
      return;
    }
  }
  const at = rowStarts.findIndex((s) => s >= col);
  const before = at === -1 ? null : xmlChildren(rowEl)[at];
  rowEl.insert(before ? rowEl.toArray().indexOf(before) : rowEl.length, [emptyCell(tag, ref)]);
}

/** Keeps untouched rows (e.g. an AI-suggested row) aligned when Undo/Redo changes a column. */
function alignUndoneColumns(
  doc: Y.Doc,
  rowEdits: ReadonlyMap<Y.XmlElement, Map<Y.XmlElement, RowCellEdit>>,
) {
  const live = [...rowEdits].filter(
    ([table, edited]) => table.doc === doc && !table._item?.deleted && edited.size > 0,
  );
  if (live.length === 0) return;
  doc.transact(() => {
    for (const [table, editedMap] of live) {
      const rows = xmlChildren(table);
      const editedIndices = rows.flatMap((row, r) => (editedMap.has(row) ? [r] : []));
      if (editedIndices.length === 0 || editedIndices.length === rows.length) continue;
      const grid = gridOf(table);
      const { starts, widths } = layoutGrid(grid);
      const baseWidth = widths[editedIndices[0] as number] ?? 0;
      if (baseWidth === 0 || !editedIndices.every((r) => widths[r] === baseWidth)) continue;

      const deltaOf = (r: number) => {
        const edit = editedMap.get(rows[r] as Y.XmlElement) as RowCellEdit;
        const rowStarts = starts[r] ?? [];
        const rowCells = grid[r]?.cells ?? [];
        const addedCols: number[] = [];
        for (const idx of edit.added) {
          const start = rowStarts[idx];
          const span = rowCells[idx]?.span ?? 1;
          if (start !== undefined) for (let c = 0; c < span; c++) addedCols.push(start + c);
        }
        const removedCols: number[] = [];
        let shift = 0;
        for (const { liveIdx, span } of edit.removed) {
          const baseCol = (rowStarts[liveIdx] ?? widths[r] ?? 0) + shift;
          for (let c = 0; c < span; c++) removedCols.push(baseCol + c);
          shift += span;
        }
        return { addedCols, removedCols };
      };

      const first = deltaOf(editedIndices[0] as number);
      if (first.addedCols.length === 0 && first.removedCols.length === 0) continue;
      const addedKey = first.addedCols.join(",");
      const removedKey = first.removedCols.join(",");
      if (
        !editedIndices.every((r) => {
          const d = deltaOf(r);
          return d.addedCols.join(",") === addedKey && d.removedCols.join(",") === removedKey;
        })
      ) {
        continue;
      }

      const addedColRef = new Map<number, ProposalAttribute>();
      for (const col of first.addedCols) {
        let common: ProposalAttribute | null | undefined;
        for (const r of editedIndices) {
          const idx = (starts[r] ?? []).indexOf(col);
          const cell = idx >= 0 ? grid[r]?.cells[idx] : undefined;
          const ref =
            cell && cell.span === 1 && isCellInsert(grid[r]?.ref ?? null, cell.ref)
              ? cell.ref
              : null;
          if (common === undefined) common = ref;
          else if (common?.id !== ref?.id) common = null;
        }
        if (common) addedColRef.set(col, common);
      }

      const removedDesc = [...first.removedCols].sort((a, b) => b - a);
      const addedAsc = [...first.addedCols].sort((a, b) => a - b);
      for (const [r, rowEl] of rows.entries()) {
        if (editedMap.has(rowEl)) continue;
        const width = widths[r] ?? 0;
        if (width === baseWidth || width - removedDesc.length + addedAsc.length !== baseWidth) {
          continue;
        }
        for (const col of removedDesc) removeColumnFromRow(table, r, rowEl, col);
        const tag = xmlChildren(rowEl)[0]?.nodeName === "tableHeader" ? "tableHeader" : "tableCell";
        for (const col of addedAsc)
          insertColumnInRow(table, r, rowEl, col, tag, addedColRef.get(col));
      }
    }
  }, "agent");
}

export function alignUndoneTables(doc: Y.Doc, tracker: TableUndoTracker): void {
  if (tracker.restored.size > 0) alignRestoredRows(doc, tracker.restored);
  if (tracker.rowEdits.size > 0) alignUndoneColumns(doc, tracker.rowEdits);
}
