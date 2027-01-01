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

interface StashedCell {
  table: Y.XmlElement;
  row: Y.XmlElement;
  col: number;
  snapshot: XmlElementSnapshot;
}

interface RemovedColumnPlan {
  removedCols: number[];
  editedRows: Set<Y.XmlElement>;
  preStarts: Map<
    Y.XmlElement,
    { cell: Y.XmlElement; col: number; span: number; rowspan: number }[]
  >;
}

const stashedByRedo = new WeakMap<StackItem, StashedCell[]>();

const xmlChildren = (el: Y.XmlElement) =>
  el.toArray().filter((each): each is Y.XmlElement => each instanceof Y.XmlElement);

const isInsertRow = (row: Y.XmlElement) =>
  readProposalAttribute(row.getAttribute(PROPOSAL_ATTRIBUTE))?.kind === "insert";

function hasCommentMark(el: Y.XmlElement): boolean {
  for (const child of el.toArray()) {
    if (child instanceof Y.XmlText) {
      for (const run of child.toDelta() as { attributes?: Record<string, unknown> }[]) {
        for (const [k, v] of Object.entries(run.attributes ?? {})) {
          if (v != null && keyedMarkOf(k) === COMMENT_MARK) return true;
        }
      }
    } else if (child instanceof Y.XmlElement && hasCommentMark(child)) {
      return true;
    }
  }
  return false;
}

function emptyCellOf(row: Y.XmlElement): Y.XmlElement {
  const tag = xmlChildren(row)[0]?.nodeName === "tableHeader" ? "tableHeader" : "tableCell";
  const cell = new Y.XmlElement(tag);
  const attrs = cell as unknown as Y.XmlElement<Record<string, object | number | string | null>>;
  attrs.setAttribute("colspan", 1);
  attrs.setAttribute("rowspan", 1);
  cell.insert(0, [new Y.XmlElement("paragraph")]);
  return cell;
}

/** Records tables whose Undo step removed the same 1-span column(s) across every base row. */
export function recordColumnRemovals(
  tr: Y.Transaction,
  plans: Map<Y.XmlElement, RemovedColumnPlan>,
): void {
  const tables = new Set<Y.XmlElement>();
  const spanChangedTables = new Set<Y.XmlElement>();
  for (const [target, keys] of tr.changed) {
    if (
      target instanceof Y.XmlElement &&
      (keys.has("colspan") || keys.has("rowspan")) &&
      target.parent instanceof Y.XmlElement &&
      target.parent.nodeName === "tableRow" &&
      target.parent.parent instanceof Y.XmlElement &&
      target.parent.parent.nodeName === "table"
    ) {
      spanChangedTables.add(target.parent.parent);
    }
    if (
      target instanceof Y.XmlElement &&
      target.nodeName === "tableRow" &&
      keys.has(null) &&
      !target._item?.deleted &&
      target.parent instanceof Y.XmlElement &&
      target.parent.nodeName === "table" &&
      !target.parent._item?.deleted
    ) {
      tables.add(target.parent);
    }
  }
  for (const table of tables) {
    if (spanChangedTables.has(table)) continue;
    const preRows: {
      row: Y.XmlElement;
      cells: { cell: Y.XmlElement; span: number; rowspan: number; justDeleted: boolean }[];
      hasInserted: boolean;
    }[] = [];
    for (let rItem = table._start; rItem !== null; rItem = rItem.right) {
      if (
        !(rItem.content instanceof Y.ContentType) ||
        !(rItem.content.type instanceof Y.XmlElement)
      )
        continue;
      const rowEl = rItem.content.type;
      if (rowEl.nodeName !== "tableRow") continue;
      const rExisted = rItem.id.clock < (tr.beforeState.get(rItem.id.client) ?? 0);
      const rJustDeleted = rItem.deleted && Y.isDeleted(tr.deleteSet, rItem.id);
      if (!rExisted || (rItem.deleted && !rJustDeleted)) continue;
      const cells: { cell: Y.XmlElement; span: number; rowspan: number; justDeleted: boolean }[] =
        [];
      let hasInserted = false;
      for (let cItem = rowEl._start; cItem !== null; cItem = cItem.right) {
        if (
          !(cItem.content instanceof Y.ContentType) ||
          !(cItem.content.type instanceof Y.XmlElement)
        )
          continue;
        const cellEl = cItem.content.type;
        const existed = cItem.id.clock < (tr.beforeState.get(cItem.id.client) ?? 0);
        const justDeleted = cItem.deleted && Y.isDeleted(tr.deleteSet, cItem.id);
        if (!cItem.deleted && !existed) {
          hasInserted = true;
          continue;
        }
        if (!existed || (cItem.deleted && !justDeleted)) continue;
        cells.push({
          cell: cellEl,
          span: spanOf(cellEl.getAttribute("colspan")),
          rowspan: spanOf(cellEl.getAttribute("rowspan")),
          justDeleted,
        });
      }
      preRows.push({ row: rowEl, cells, hasInserted });
    }
    if (preRows.length === 0) continue;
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
    const preStarts = new Map<
      Y.XmlElement,
      { cell: Y.XmlElement; col: number; span: number; rowspan: number }[]
    >();
    const editedRows = new Set<Y.XmlElement>();
    let commonKey: string | null = null;
    let commonCols: number[] = [];
    let ok = true;
    for (let r = 0; r < preRows.length; r++) {
      const entry = preRows[r];
      if (!entry || entry.row._item?.deleted) continue;
      const rowStarts = starts[r] ?? [];
      preStarts.set(
        entry.row,
        entry.cells.map((c, i) => ({
          cell: c.cell,
          col: rowStarts[i] ?? i,
          span: c.span,
          rowspan: c.rowspan,
        })),
      );
      const deleted = entry.cells.flatMap((c, i) =>
        c.justDeleted ? [{ col: rowStarts[i] ?? -1, span: c.span, rowspan: c.rowspan }] : [],
      );
      if (deleted.length === 0 && !entry.hasInserted) {
        if (!isInsertRow(entry.row)) {
          ok = false;
          break;
        }
        continue;
      }
      if (entry.hasInserted || deleted.some((d) => d.col < 0 || d.span !== 1 || d.rowspan !== 1)) {
        ok = false;
        break;
      }
      editedRows.add(entry.row);
      const cols = deleted.map((d) => d.col).sort((a, b) => a - b);
      const key = cols.join(",");
      if (commonKey === null) {
        commonKey = key;
        commonCols = cols;
      } else if (commonKey !== key) {
        ok = false;
        break;
      }
    }
    if (ok && commonCols.length > 0 && editedRows.size > 0) {
      plans.set(table, { removedCols: commonCols, editedRows, preStarts });
    }
  }
}

/**
 * Aligns untouched AI-inserted rows when Undo removes a known column across all base rows
 * (never removing a cell with User content or a merged cell), and restores the stashed AI cells
 * when that Undo step is redone.
 */
export function finishColumnUndo(
  doc: Y.Doc,
  manager: Y.UndoManager,
  isUndo: boolean,
  applied: StackItem | null,
  prevRedoTop: StackItem | undefined,
  plans: ReadonlyMap<Y.XmlElement, RemovedColumnPlan>,
): void {
  if (!applied) return;
  if (!isUndo) {
    const stashed = stashedByRedo.get(applied);
    if (!stashed || stashed.length === 0) return;
    doc.transact(() => {
      for (const each of [...stashed].sort((a, b) => a.col - b.col)) {
        if (
          each.table.doc !== doc ||
          each.table._item?.deleted ||
          each.row.doc !== doc ||
          each.row._item?.deleted ||
          each.row.parent !== each.table
        )
          continue;
        const rows = xmlChildren(each.table);
        const r = rows.indexOf(each.row);
        if (r < 0) continue;
        const { starts, widths } = layoutGrid(gridOf(each.table));
        const baseWidth = Math.max(...widths);
        if ((widths[r] ?? 0) >= baseWidth) continue;
        const at = (starts[r] ?? []).findIndex((s) => s >= each.col);
        const before = at === -1 ? null : xmlChildren(each.row)[at];
        const insertAt = before ? each.row.toArray().indexOf(before) : each.row.length;
        if (isInsertRow(each.row)) {
          const restored = new Y.XmlElement(each.snapshot.name);
          each.row.insert(insertAt, [restored]);
          populateXmlElement(restored, each.snapshot);
        } else {
          each.row.insert(insertAt, [emptyCellOf(each.row)]);
        }
      }
    }, "agent");
    return;
  }

  if (plans.size === 0) return;
  const redoStep = manager.redoStack.at(-1);
  const stashed: StashedCell[] = [];
  const toDelete: { row: Y.XmlElement; cell: Y.XmlElement }[] = [];

  for (const [table, plan] of plans) {
    if (table.doc !== doc || table._item?.deleted) continue;
    for (const row of xmlChildren(table)) {
      if (plan.editedRows.has(row) || !isInsertRow(row)) continue;
      const cells = plan.preStarts.get(row);
      if (!cells) continue;
      const picked: { col: number; cell: Y.XmlElement; snapshot: XmlElementSnapshot }[] = [];
      let safe = true;
      for (const col of plan.removedCols) {
        const hit = cells.find((c) => c.col === col && c.span === 1 && c.rowspan === 1);
        if (!hit || hasUserCellContent(hit.cell, true) || hasCommentMark(hit.cell)) {
          safe = false;
          break;
        }
        const snapshot = snapshotXmlElement(hit.cell);
        if (!snapshot) {
          safe = false;
          break;
        }
        picked.push({ col, cell: hit.cell, snapshot });
      }
      if (!safe) continue;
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
