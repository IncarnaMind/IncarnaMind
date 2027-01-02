import * as Y from "yjs";
import { COMMENT_MARK } from "../core/api";
import { hasUserCellContent } from "./cellContent";
import { keyedMarkOf } from "./markKeys";
import { gridOf } from "./proposals";
import { layoutGrid, spanOf } from "./tableRows";
import {
  type ColumnStepPlan,
  collectColumnStepPlans,
  isInsertRow,
  xmlChildren,
} from "./tableUndoColumnPlan";
import {
  populateXmlElement,
  snapshotXmlElement,
  type XmlElementSnapshot,
} from "./xmlBlockSnapshot";

export type { ColumnStepPlan };

type StackItem = Y.UndoManager["undoStack"][number];

interface StashedCell {
  table: Y.XmlElement;
  row: Y.XmlElement;
  col: number;
  colIndex: number;
  snapshot: XmlElementSnapshot;
}

interface PadColumn {
  table: Y.XmlElement;
  cells: { row: Y.XmlElement; cell: Y.XmlElement }[];
}

interface StackMemory {
  stashed: StashedCell[];
  pads: PadColumn[];
}

const memoryByStep = new WeakMap<StackItem, StackMemory>();
const isLive = (doc: Y.Doc, el: Y.XmlElement) => el.doc === doc && !el._item?.deleted;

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

const cellProtected = (cell: Y.XmlElement) =>
  hasUserCellContent(cell, true) || hasCommentMark(cell);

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

function insertCellAtCol(
  table: Y.XmlElement,
  row: Y.XmlElement,
  col: number,
  makeCell: () => Y.XmlElement,
): Y.XmlElement | null {
  const r = xmlChildren(table).indexOf(row);
  if (r < 0) return null;
  const rowStarts = layoutGrid(gridOf(table)).starts[r] ?? [];
  const cells = xmlChildren(row);
  const at = rowStarts.findIndex((s) => s >= col);
  const prevIdx = at === -1 ? cells.length - 1 : at - 1;
  const prev = prevIdx >= 0 ? cells[prevIdx] : undefined;
  const prevStart = prevIdx >= 0 ? rowStarts[prevIdx] : undefined;
  if (prev && prevStart !== undefined) {
    const span = spanOf(prev.getAttribute("colspan"));
    if (span > 1 && prevStart + span > col) {
      (prev as unknown as Y.XmlElement<Record<string, number>>).setAttribute("colspan", span + 1);
      return null;
    }
  }
  const before = at === -1 ? null : cells[at];
  const insertAt = before ? row.toArray().indexOf(before) : row.length;
  const created = makeCell();
  row.insert(insertAt, [created]);
  return created;
}

/** Records tables whose Undo/Redo step removed or restored the same 1-span column(s) across base rows. */
export function recordColumnStep(
  tr: Y.Transaction,
  nextStep: StackItem | undefined,
  plans: Map<Y.XmlElement, ColumnStepPlan>,
): void {
  const stashedRows = new Set(
    nextStep ? (memoryByStep.get(nextStep)?.stashed.map((each) => each.row) ?? []) : [],
  );
  collectColumnStepPlans(tr, stashedRows, plans);
}

function applyRemovals(
  doc: Y.Doc,
  plans: ReadonlyMap<Y.XmlElement, ColumnStepPlan>,
  stashed: StashedCell[],
  pads: PadColumn[],
): void {
  const toDelete: { row: Y.XmlElement; cell: Y.XmlElement }[] = [];
  const toPad: { table: Y.XmlElement; col: number; rows: Y.XmlElement[] }[] = [];
  for (const [table, plan] of plans) {
    if (plan.kind !== "remove" || !isLive(doc, table)) continue;
    const allRows = xmlChildren(table);
    const insertRows = allRows.filter((row) => !plan.editedRows.has(row) && isInsertRow(row));
    if (insertRows.length === 0) continue;
    const trimmedCols: number[] = [];
    const keptCols: number[] = [];
    for (let colIndex = 0; colIndex < plan.cols.length; colIndex++) {
      const col = plan.cols[colIndex] as number;
      const hits: { row: Y.XmlElement; cell: Y.XmlElement }[] = [];
      let merged = false;
      for (const row of insertRows) {
        const hit = plan.preStarts
          .get(row)
          ?.find((c) => c.col === col && c.span === 1 && c.rowspan === 1);
        if (!hit) {
          merged = true;
          break;
        }
        hits.push({ row, cell: hit.cell });
      }
      if (merged) continue;
      const snaps = hits.map(({ row, cell }) => ({
        row,
        cell,
        snapshot: cellProtected(cell) ? null : snapshotXmlElement(cell),
      }));
      if (snaps.some((each) => each.snapshot === null)) {
        keptCols.push(col);
      } else {
        trimmedCols.push(col);
        for (const each of snaps) {
          if (!each.snapshot) continue;
          stashed.push({ table, row: each.row, col, colIndex, snapshot: each.snapshot });
          toDelete.push({ row: each.row, cell: each.cell });
        }
      }
    }
    const baseRows = allRows.filter((row) => plan.editedRows.has(row));
    for (const col of keptCols) {
      const targetCol = col - trimmedCols.filter((c) => c < col).length;
      toPad.push({ table, col: targetCol, rows: baseRows });
    }
  }
  if (toDelete.length === 0 && toPad.length === 0) return;
  doc.transact(() => {
    for (const { row, cell } of toDelete.reverse()) {
      const idx = row.toArray().indexOf(cell);
      if (idx >= 0) row.delete(idx, 1);
    }
    for (const { table, col, rows } of toPad) {
      const cells: { row: Y.XmlElement; cell: Y.XmlElement }[] = [];
      for (const row of rows) {
        const created = insertCellAtCol(table, row, col, () => emptyCellOf(row));
        if (created) cells.push({ row, cell: created });
      }
      if (cells.length > 0) pads.push({ table, cells });
    }
  }, "agent");
}

function cellVisualCol(table: Y.XmlElement, row: Y.XmlElement, cell: Y.XmlElement): number {
  const r = xmlChildren(table).indexOf(row);
  if (r < 0) return -1;
  const c = xmlChildren(row).indexOf(cell);
  if (c < 0) return -1;
  return layoutGrid(gridOf(table)).starts[r]?.[c] ?? -1;
}

const rebaseCol = (col: number, deleted: readonly number[]) =>
  col - deleted.filter((d) => d < col).length;

function applyRestorations(
  doc: Y.Doc,
  incoming: StackMemory | undefined,
  plans: ReadonlyMap<Y.XmlElement, ColumnStepPlan>,
): void {
  const restorePlans = [...plans].filter(
    ([table, plan]) => plan.kind === "restore" && isLive(doc, table),
  );
  if (restorePlans.length === 0) return;
  const byRow = new Map<Y.XmlElement, StashedCell[]>();
  for (const each of incoming?.stashed ?? []) {
    const list = byRow.get(each.row) ?? [];
    list.push(each);
    byRow.set(each.row, list);
  }
  doc.transact(() => {
    const deletedPadsByTable = new Map<Y.XmlElement, number[]>();
    const retainedPadsByTable = new Map<Y.XmlElement, number[]>();
    const toDeletePads: { row: Y.XmlElement; cell: Y.XmlElement }[] = [];
    for (const pad of incoming?.pads ?? []) {
      if (plans.get(pad.table)?.kind !== "restore" || !isLive(doc, pad.table)) continue;
      const live = pad.cells.filter(
        ({ row, cell }) => isLive(doc, row) && isLive(doc, cell) && cell.parent === row,
      );
      if (live.length === 0) continue;
      const first = live[0] as { row: Y.XmlElement; cell: Y.XmlElement };
      const col = cellVisualCol(pad.table, first.row, first.cell);
      const target = live.some(({ cell }) => cellProtected(cell))
        ? retainedPadsByTable
        : deletedPadsByTable;
      if (col >= 0) target.set(pad.table, [...(target.get(pad.table) ?? []), col]);
      if (target === deletedPadsByTable) toDeletePads.push(...live);
    }
    for (const { row, cell } of toDeletePads) {
      const idx = row.toArray().indexOf(cell);
      if (idx >= 0) row.delete(idx, 1);
    }
    const effectiveColsOf = (table: Y.XmlElement, cols: readonly number[]) => {
      const deleted = deletedPadsByTable.get(table) ?? [];
      return deleted.length === 0 ? [...cols] : cols.map((c) => rebaseCol(c, deleted));
    };
    const retainedColsOf = (table: Y.XmlElement) => {
      const deleted = deletedPadsByTable.get(table) ?? [];
      return (retainedPadsByTable.get(table) ?? [])
        .map((c) => rebaseCol(c, deleted))
        .sort((a, b) => a - b);
    };
    // Insert empty counterparts for any retained base-row padding columns before restoring stashed
    // cells so protected AI-row cells shift right to stay aligned under their restored headings.
    for (const [table, plan] of restorePlans) {
      const retained = retainedColsOf(table);
      if (retained.length === 0) continue;
      const rows = xmlChildren(table);
      for (const row of rows) {
        if (plan.editedRows.has(row) || !isInsertRow(row)) continue;
        for (const col of retained) insertCellAtCol(table, row, col, () => emptyCellOf(row));
      }
    }
    for (const [row, items] of byRow) {
      const table = items[0]?.table;
      const plan = table ? plans.get(table) : undefined;
      if (
        !table ||
        plan?.kind !== "restore" ||
        !isLive(doc, table) ||
        !isLive(doc, row) ||
        row.parent !== table
      )
        continue;
      if (plan.editedRows.has(row) || items.length > plan.cols.length) continue;
      const effectiveCols = effectiveColsOf(table, plan.cols);
      const ordered = [...items].sort((a, b) => a.colIndex - b.colIndex);
      for (const each of ordered) {
        const r = xmlChildren(table).indexOf(row);
        if (r < 0) break;
        const { widths } = layoutGrid(gridOf(table));
        if ((widths[r] ?? 0) >= Math.max(...widths)) break;
        const col = effectiveCols[each.colIndex] ?? each.col;
        const created = insertCellAtCol(table, row, col, () =>
          isInsertRow(row) ? new Y.XmlElement(each.snapshot.name) : emptyCellOf(row),
        );
        if (created && isInsertRow(row)) populateXmlElement(created, each.snapshot);
      }
    }
    for (const [table, plan] of restorePlans) {
      const rows = xmlChildren(table);
      const { widths } = layoutGrid(gridOf(table));
      const baseWidths = rows.flatMap((row, r) =>
        plan.editedRows.has(row) ? [widths[r] ?? 0] : [],
      );
      const baseWidth = baseWidths[0] ?? 0;
      if (baseWidths.length === 0 || !baseWidths.every((w) => w === baseWidth)) continue;
      const effectiveCols = effectiveColsOf(table, plan.cols);
      for (let r = 0; r < rows.length; r++) {
        const row = rows[r] as Y.XmlElement;
        if (plan.editedRows.has(row) || !isInsertRow(row)) continue;
        if ((widths[r] ?? 0) + effectiveCols.length !== baseWidth) continue;
        for (const col of effectiveCols) insertCellAtCol(table, row, col, () => emptyCellOf(row));
      }
    }
  }, "agent");
}

/**
 * Keeps AI-inserted rows aligned across column Undo and Redo: trimming untouched AI cells when a
 * column is removed (or padding the other rows with empty cells if an AI row holds User words or a
 * comment), and padding or restoring AI cells when a column is restored.
 */
export function finishColumnUndo(
  doc: Y.Doc,
  manager: Y.UndoManager,
  isUndo: boolean,
  applied: StackItem | null,
  prevOppositeTop: StackItem | undefined,
  plans: ReadonlyMap<Y.XmlElement, ColumnStepPlan>,
): void {
  if (!applied || plans.size === 0) return;
  const incoming = memoryByStep.get(applied);
  const stashed: StashedCell[] = [];
  const pads: PadColumn[] = [];
  applyRestorations(doc, incoming, plans);
  applyRemovals(doc, plans, stashed, pads);
  const oppositeStep = (isUndo ? manager.redoStack : manager.undoStack).at(-1);
  if ((stashed.length > 0 || pads.length > 0) && oppositeStep && oppositeStep !== prevOppositeTop) {
    memoryByStep.set(oppositeStep, { stashed, pads });
  }
}
