import * as Y from "yjs";
import { COMMENT_MARK, PROPOSAL_ATTRIBUTE } from "../core/api";
import { keyedMarkOf } from "./markKeys";
import { hasUserCellContent } from "./omittedColumns";
import { gridOf, readProposalAttribute } from "./proposals";
import { layoutGrid, spanOf } from "./tableRows";
import {
  populateXmlElement,
  snapshotXmlElement,
  type XmlElementSnapshot,
} from "./xmlBlockSnapshot";

type StackItem = Y.UndoManager["undoStack"][number];
type PreCell = { cell: Y.XmlElement; col: number; span: number; rowspan: number };
type ColHit = { col: number; span: number; rowspan: number };

interface StashedCell {
  table: Y.XmlElement;
  row: Y.XmlElement;
  col: number;
  snapshot: XmlElementSnapshot;
}

export interface ColumnStepPlan {
  cols: number[];
  editedRows: Set<Y.XmlElement>;
  preStarts: Map<Y.XmlElement, PreCell[]>;
}

const stashedByRedo = new WeakMap<StackItem, StashedCell[]>();
const xmlChildren = (el: Y.XmlElement) =>
  el.toArray().filter((each): each is Y.XmlElement => each instanceof Y.XmlElement);
const itemXml = (item: Y.Item): Y.XmlElement | null =>
  item.content instanceof Y.ContentType && item.content.type instanceof Y.XmlElement
    ? item.content.type
    : null;
const isInsertRow = (row: Y.XmlElement) =>
  readProposalAttribute(row.getAttribute(PROPOSAL_ATTRIBUTE))?.kind === "insert";
const existedBefore = (tr: Y.Transaction, item: Y.Item) =>
  item.id.clock < (tr.beforeState.get(item.id.client) ?? 0);
const isLive = (doc: Y.Doc, el: Y.XmlElement) => el.doc === doc && !el._item?.deleted;
const cellSpan = (el: Y.XmlElement) => ({
  span: spanOf(el.getAttribute("colspan")),
  rowspan: spanOf(el.getAttribute("rowspan")),
});

function hasCommentMark(el: Y.XmlElement): boolean {
  for (const child of el.toArray()) {
    if (child instanceof Y.XmlText) {
      for (const run of child.toDelta() as { attributes?: Record<string, unknown> }[]) {
        if (
          Object.entries(run.attributes ?? {}).some(
            ([k, v]) => v != null && keyedMarkOf(k) === COMMENT_MARK,
          )
        )
          return true;
      }
    } else if (child instanceof Y.XmlElement && hasCommentMark(child)) return true;
  }
  return false;
}

function emptyCellOf(row: Y.XmlElement): Y.XmlElement {
  const cell = new Y.XmlElement(
    xmlChildren(row)[0]?.nodeName === "tableHeader" ? "tableHeader" : "tableCell",
  );
  const attrs = cell as unknown as Y.XmlElement<Record<string, number>>;
  attrs.setAttribute("colspan", 1);
  attrs.setAttribute("rowspan", 1);
  cell.insert(0, [new Y.XmlElement("paragraph")]);
  return cell;
}

function touchedTablesOf(tr: Y.Transaction): Set<Y.XmlElement> {
  const tables = new Set<Y.XmlElement>();
  const spanChanged = new Set<Y.XmlElement>();
  for (const [target, keys] of tr.changed) {
    if (!(target instanceof Y.XmlElement) || !(target.parent instanceof Y.XmlElement)) continue;
    const parent = target.parent;
    const grand = parent.parent instanceof Y.XmlElement ? parent.parent : null;
    if (
      (keys.has("colspan") || keys.has("rowspan")) &&
      parent.nodeName === "tableRow" &&
      grand?.nodeName === "table"
    ) {
      spanChanged.add(grand);
    }
    if (
      target.nodeName === "tableRow" &&
      keys.has(null) &&
      !target._item?.deleted &&
      parent.nodeName === "table" &&
      !parent._item?.deleted
    ) {
      tables.add(parent);
    }
  }
  for (const table of spanChanged) tables.delete(table);
  return tables;
}

function recordUniformCols(
  list: readonly ColHit[],
  state: { key: string | null; cols: number[] },
): boolean {
  if (list.some((d) => d.col < 0 || d.span !== 1 || d.rowspan !== 1)) return false;
  const cols = list.map((d) => d.col).sort((a, b) => a - b);
  const key = cols.join(",");
  if (state.key === null) {
    state.key = key;
    state.cols = cols;
    return true;
  }
  return state.key === key;
}

function recordRestorations(tr: Y.Transaction, table: Y.XmlElement): ColumnStepPlan | null {
  const rows = xmlChildren(table);
  if (rows.length === 0) return null;
  const { starts } = layoutGrid(gridOf(table));
  const editedRows = new Set<Y.XmlElement>();
  const state = { key: null as string | null, cols: [] as number[] };
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r] as Y.XmlElement;
    const rowStarts = starts[r] ?? [];
    const inserted: ColHit[] = [];
    let cellIdx = 0;
    for (let cItem = row._start; cItem !== null; cItem = cItem.right) {
      const cellEl = itemXml(cItem);
      if (!cellEl) continue;
      if (cItem.deleted && Y.isDeleted(tr.deleteSet, cItem.id)) return null;
      if (cItem.deleted) continue;
      if (!existedBefore(tr, cItem)) {
        inserted.push({ col: rowStarts[cellIdx] ?? -1, ...cellSpan(cellEl) });
      }
      cellIdx++;
    }
    if (inserted.length === 0) continue;
    if (!recordUniformCols(inserted, state)) return null;
    editedRows.add(row);
  }
  return state.cols.length > 0 && editedRows.size > 0
    ? { cols: state.cols, editedRows, preStarts: new Map() }
    : null;
}

function recordRemovals(tr: Y.Transaction, table: Y.XmlElement): ColumnStepPlan | null {
  const preRows: {
    row: Y.XmlElement;
    cells: (PreCell & { justDeleted: boolean })[];
    hasInserted: boolean;
  }[] = [];
  for (let rItem = table._start; rItem !== null; rItem = rItem.right) {
    const rowEl = itemXml(rItem);
    if (rowEl?.nodeName !== "tableRow") continue;
    const rJustDeleted = rItem.deleted && Y.isDeleted(tr.deleteSet, rItem.id);
    if (!existedBefore(tr, rItem) || (rItem.deleted && !rJustDeleted)) continue;
    const cells: (PreCell & { justDeleted: boolean })[] = [];
    let hasInserted = false;
    for (let cItem = rowEl._start; cItem !== null; cItem = cItem.right) {
      const cellEl = itemXml(cItem);
      if (!cellEl) continue;
      const existed = existedBefore(tr, cItem);
      const justDeleted = cItem.deleted && Y.isDeleted(tr.deleteSet, cItem.id);
      if (!cItem.deleted && !existed) hasInserted = true;
      else if (existed && (!cItem.deleted || justDeleted))
        cells.push({ cell: cellEl, col: 0, ...cellSpan(cellEl), justDeleted });
    }
    preRows.push({ row: rowEl, cells, hasInserted });
  }
  if (preRows.length === 0) return null;
  const { starts } = layoutGrid(
    preRows.map((each) => ({
      ref: null,
      cells: each.cells.map((c) => ({
        ref: null,
        filled: false,
        span: c.span,
        rowspan: c.rowspan,
      })),
    })),
  );
  const preStarts = new Map<Y.XmlElement, PreCell[]>();
  const editedRows = new Set<Y.XmlElement>();
  const state = { key: null as string | null, cols: [] as number[] };
  for (let r = 0; r < preRows.length; r++) {
    const entry = preRows[r];
    if (!entry || entry.row._item?.deleted) continue;
    const rowStarts = starts[r] ?? [];
    const positioned = entry.cells.map((c, i) => ({ ...c, col: rowStarts[i] ?? i }));
    preStarts.set(entry.row, positioned);
    const deleted = positioned.filter((c) => c.justDeleted);
    if (deleted.length === 0 && !entry.hasInserted) {
      if (!isInsertRow(entry.row)) return null;
      continue;
    }
    if (entry.hasInserted || !recordUniformCols(deleted, state)) return null;
    editedRows.add(entry.row);
  }
  return state.cols.length > 0 && editedRows.size > 0
    ? { cols: state.cols, editedRows, preStarts }
    : null;
}

/** Records tables whose Undo/Redo step removed or restored the same 1-span column(s) across base rows. */
export function recordColumnStep(
  tr: Y.Transaction,
  isUndo: boolean,
  plans: Map<Y.XmlElement, ColumnStepPlan>,
): void {
  for (const table of touchedTablesOf(tr)) {
    const plan = isUndo ? recordRemovals(tr, table) : recordRestorations(tr, table);
    if (plan) plans.set(table, plan);
  }
}

function restoreStashedOnRedo(
  doc: Y.Doc,
  stashed: readonly StashedCell[],
  plans: ReadonlyMap<Y.XmlElement, ColumnStepPlan>,
): void {
  const byRow = new Map<Y.XmlElement, StashedCell[]>();
  for (const each of stashed) {
    const list = byRow.get(each.row) ?? [];
    list.push(each);
    byRow.set(each.row, list);
  }
  doc.transact(() => {
    for (const [row, items] of byRow) {
      const table = items[0]?.table;
      const plan = table ? plans.get(table) : undefined;
      if (!table || !plan || !isLive(doc, table) || !isLive(doc, row) || row.parent !== table)
        continue;
      if (plan.editedRows.has(row) || plan.cols.length !== items.length) continue;
      const ordered = [...items].sort((a, b) => a.col - b.col);
      for (let i = 0; i < ordered.length; i++) {
        const each = ordered[i] as StashedCell;
        const r = xmlChildren(table).indexOf(row);
        if (r < 0) break;
        const { starts, widths } = layoutGrid(gridOf(table));
        if ((widths[r] ?? 0) >= Math.max(...widths)) break;
        const at = (starts[r] ?? []).findIndex((s) => s >= (plan.cols[i] as number));
        const before = at === -1 ? null : xmlChildren(row)[at];
        const insertAt = before ? row.toArray().indexOf(before) : row.length;
        if (isInsertRow(row)) {
          const restored = new Y.XmlElement(each.snapshot.name);
          row.insert(insertAt, [restored]);
          populateXmlElement(restored, each.snapshot);
        } else {
          row.insert(insertAt, [emptyCellOf(row)]);
        }
      }
    }
  }, "agent");
}

/**
 * Aligns untouched AI-inserted rows when Undo removes a known column across all base rows
 * (never removing a cell with User content or a merged cell), and restores the stashed AI cells
 * at the Redo step's current restored column position(s).
 */
export function finishColumnUndo(
  doc: Y.Doc,
  manager: Y.UndoManager,
  isUndo: boolean,
  applied: StackItem | null,
  prevRedoTop: StackItem | undefined,
  plans: ReadonlyMap<Y.XmlElement, ColumnStepPlan>,
): void {
  if (!applied) return;
  if (!isUndo) {
    const stashed = stashedByRedo.get(applied);
    if (stashed && stashed.length > 0) restoreStashedOnRedo(doc, stashed, plans);
    return;
  }
  if (plans.size === 0) return;
  const redoStep = manager.redoStack.at(-1);
  const stashed: StashedCell[] = [];
  const toDelete: { row: Y.XmlElement; cell: Y.XmlElement }[] = [];
  for (const [table, plan] of plans) {
    if (!isLive(doc, table)) continue;
    for (const row of xmlChildren(table)) {
      if (plan.editedRows.has(row) || !isInsertRow(row)) continue;
      const cells = plan.preStarts.get(row);
      if (!cells) continue;
      const picked: { col: number; cell: Y.XmlElement; snapshot: XmlElementSnapshot }[] = [];
      for (const col of plan.cols) {
        const hit = cells.find((c) => c.col === col && c.span === 1 && c.rowspan === 1);
        const snapshot =
          hit && !hasUserCellContent(hit.cell, true) && !hasCommentMark(hit.cell)
            ? snapshotXmlElement(hit.cell)
            : null;
        if (!hit || !snapshot) {
          picked.length = 0;
          break;
        }
        picked.push({ col, cell: hit.cell, snapshot });
      }
      for (const each of picked) {
        stashed.push({ table, row, col: each.col, snapshot: each.snapshot });
        toDelete.push({ row, cell: each.cell });
      }
    }
  }
  if (toDelete.length === 0) return;
  doc.transact(() => {
    for (const { row, cell } of toDelete.reverse()) {
      const idx = row.toArray().indexOf(cell);
      if (idx >= 0) row.delete(idx, 1);
    }
  }, "agent");
  if (redoStep && redoStep !== prevRedoTop) stashedByRedo.set(redoStep, stashed);
}
