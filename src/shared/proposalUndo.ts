import * as Y from "yjs";
import {
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type ProposalAttribute,
} from "../core/api";
import { keyedMarkOf } from "./markKeys";
import { gridOf, holdsContent } from "./proposals";
import { type ClockSpan, createPendingGeneratedGuard } from "./proposalUndoMarks";
import { layoutGrid } from "./tableRows";
import { type ColumnStepPlan, finishColumnUndo, recordColumnStep } from "./tableUndoColumn";
import { emptyCellOf, insertCellAtCol, isCellInsert, xmlChildren } from "./tableUndoColumnPlan";
import { alignRestoredMerges, trackRelocatedRows } from "./tableUndoMerge";

type StackItem = Y.UndoManager["undoStack"][number];

/** Keeps table rows restored by Undo/Redo aligned with open or resolved suggested columns. */
function alignRestoredRows(doc: Y.Doc, touched: ReadonlyMap<Y.XmlElement, Set<Y.XmlElement>>) {
  const live = [...touched].filter(
    ([table, rows]) => table.doc === doc && !table._item?.deleted && rows.size > 0,
  );
  if (live.length === 0) return;
  doc.transact(() => {
    for (const [table, restored] of live) {
      alignRestoredMerges(table, restored);
      const rows = xmlChildren(table);
      const base = rows.flatMap((row, r) => (restored.has(row) ? [] : [r]));
      if (base.length === 0) continue;
      const grid = gridOf(table);
      const { starts, widths } = layoutGrid(grid);
      const baseWidth = widths[base[0] as number] ?? 0;
      if (!base.every((r) => widths[r] === baseWidth)) continue;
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
      const coveredColsByRow = new Map<number, Set<number>>();
      let gridChanged = false;
      for (const [r, rowEl] of rows.entries()) {
        const rowGrid = grid[r];
        if (!rowGrid || !restored.has(rowEl)) continue;
        const cells = xmlChildren(rowEl);
        const drop = rowGrid.cells.flatMap((cell, c) =>
          !(cells[c] && holdsContent(cells[c])) &&
          cell.span === 1 &&
          isCellInsert(rowGrid.ref, cell.ref) &&
          !baseIds.has(cell.ref.id)
            ? [c]
            : [],
        );
        const present = new Set(
          rowGrid.cells.flatMap((cell, c) => (!drop.includes(c) && cell.ref ? [cell.ref.id] : [])),
        );
        if (rowGrid.ref) present.add(rowGrid.ref.id);
        const covered = coveredColsByRow.get(r);
        const missing = open.filter(([col, ref]) => !present.has(ref.id) && !covered?.has(col));
        const liveWidth = gridChanged
          ? (layoutGrid(gridOf(table)).widths[r] ?? 0)
          : (widths[r] ?? 0);
        if (
          (drop.length === 0 && missing.length === 0) ||
          liveWidth - drop.length + missing.length !== baseWidth
        )
          continue;
        for (const c of drop.reverse()) {
          const at = cells[c] ? rowEl.toArray().indexOf(cells[c]) : -1;
          if (at >= 0) rowEl.delete(at, 1);
        }
        for (const [col, ref] of missing) {
          insertCellAtCol(
            table,
            rowEl,
            col,
            () => emptyCellOf(rowEl, ref),
            (rowspan) => {
              if (rowspan <= 1) return;
              gridChanged = true;
              for (let rr = r + 1; rr < Math.min(rows.length, r + rowspan); rr++) {
                const colsSet = coveredColsByRow.get(rr) ?? new Set<number>();
                colsSet.add(col);
                coveredColsByRow.set(rr, colsSet);
              }
            },
          );
        }
      }
    }
  }, "agent");
}

const inStack = (stack: readonly StackItem[], id: Y.ID): boolean =>
  stack.some((each) => Y.isDeleted(each.insertions, id));

/** Mirrors Yjs's `redoItem` map-conflict check: true when an untracked write sits right of `item`. */
function hasForeignMapOverwrite(item: Y.Item, step: StackItem, manager: Y.UndoManager): boolean {
  if (item.parentSub === null || item.right === null) return false;
  let at: Y.Item | null = item;
  while (
    at !== null &&
    at.right !== null &&
    (at.right.redone !== null ||
      Y.isDeleted(step.insertions, at.right.id) ||
      inStack(manager.undoStack, at.right.id) ||
      inStack(manager.redoStack, at.right.id))
  ) {
    at = at.right;
    while (at.redone !== null) {
      const next = Y.getItem(manager.doc.store, at.redone);
      if (!(next instanceof Y.Item)) break;
      at = next;
    }
  }
  return at !== null && at.right !== null;
}

/**
 * A Block or table row stores both `insert` and `delete` Proposals on one Yjs attribute
 * (`PROPOSAL_ATTRIBUTE`). If an outside agent later proposes deleting a Block the User accepted,
 * Yjs's default Undo refuses to restore the earlier attribute; enabling `ignoreRemoteMapChanges`
 * for that single step restores it whenever no other map key in the step has a foreign overwrite.
 */
function shouldRestoreProposal(step: StackItem | undefined, manager: Y.UndoManager): boolean {
  if (!step || step.deletions.clients.size === 0) return false;
  let proposalConflict = false;
  let otherConflict = false;
  manager.doc.transact((transaction) => {
    Y.iterateDeletedStructs(transaction, step.deletions, (struct) => {
      if (!(struct instanceof Y.Item) || struct.parentSub === null || struct.right === null) return;
      if (Y.isDeleted(step.insertions, struct.id)) return;
      if (!hasForeignMapOverwrite(struct, step, manager)) return;
      if (struct.parent instanceof Y.XmlElement && struct.parentSub === PROPOSAL_ATTRIBUTE) {
        proposalConflict = true;
      } else {
        otherConflict = true;
      }
    });
  });
  return proposalConflict && !otherConflict;
}

interface Span {
  from: number;
  to: number;
}

interface TextRun {
  insert: unknown;
  attributes?: Record<string, unknown>;
}

function restoredSpansOf(text: Y.XmlText, beforeState: ReadonlyMap<number, number>): Span[] {
  const spans: Span[] = [];
  let pos = 0;
  for (let item = text._start; item !== null; item = item.right) {
    if (item.deleted || !item.countable) continue;
    const end = pos + item.length;
    if (item.id.clock >= (beforeState.get(item.id.client) ?? 0)) {
      const last = spans.at(-1);
      if (last && last.to === pos) last.to = end;
      else spans.push({ from: pos, to: end });
    }
    pos = end;
  }
  return spans;
}

const overlapsAny = (from: number, to: number, spans: readonly Span[]) =>
  spans.some((span) => from < span.to && to > span.from);

/**
 * Strips any Proposal mark that leaked onto text restored by Undo/Redo when an outside Proposal
 * formatted across the deleted gap, so a run never carries both `proposalInsert` and
 * `proposalDelete`.
 */
function separateConflictingProposalMarks(
  doc: Y.Doc,
  touched: ReadonlyMap<Y.XmlText, readonly Span[]>,
): void {
  const pending: { text: Y.XmlText; at: number; length: number; cleared: Record<string, null> }[] =
    [];
  for (const [text, restored] of touched) {
    if (text.doc !== doc || text._item?.deleted) continue;
    const runs = text.toDelta() as TextRun[];
    const parsed: {
      at: number;
      length: number;
      ins: string[];
      del: string[];
    }[] = [];
    let at = 0;
    let anyConflict = false;
    for (const run of runs) {
      const length = typeof run.insert === "string" ? run.insert.length : 1;
      const ins: string[] = [];
      const del: string[] = [];
      for (const [key, value] of Object.entries(run.attributes ?? {})) {
        if (value == null) continue;
        const mark = keyedMarkOf(key);
        if (mark === PROPOSAL_INSERT_MARK) ins.push(key);
        else if (mark === PROPOSAL_DELETE_MARK) del.push(key);
      }
      if (ins.length > 0 && del.length > 0) anyConflict = true;
      parsed.push({ at, length, ins, del });
      at += length;
    }
    if (!anyConflict) continue;
    const preexisting = new Set<string>();
    for (const run of parsed) {
      if (overlapsAny(run.at, run.at + run.length, restored)) continue;
      for (const key of run.ins) preexisting.add(key);
      for (const key of run.del) preexisting.add(key);
    }
    for (const run of parsed) {
      if (run.ins.length === 0 || run.del.length === 0) continue;
      const insPre = run.ins.some((key) => preexisting.has(key));
      const delPre = run.del.some((key) => preexisting.has(key));
      const drop = insPre && !delPre ? run.ins : run.del;
      const cleared: Record<string, null> = {};
      for (const key of drop) cleared[key] = null;
      pending.push({ text, at: run.at, length: run.length, cleared });
    }
  }
  if (pending.length === 0) return;
  doc.transact(() => {
    for (const edit of pending) edit.text.format(edit.at, edit.length, edit.cleared);
  }, "agent");
}

/** Lets a Note's Undo and Redo restore a Block or row's Proposal across a later agent Proposal. */
export function withProposalUndo(manager: Y.UndoManager): Y.UndoManager {
  const undo = manager.undo.bind(manager);
  const redo = manager.redo.bind(manager);
  const generatedGuard = createPendingGeneratedGuard(manager);
  const run = (
    stack: readonly StackItem[],
    isUndo: boolean,
    action: () => StackItem | null,
  ): StackItem | null => {
    const previous = manager.ignoreRemoteMapChanges;
    if (!previous && shouldRestoreProposal(stack.at(-1), manager)) {
      manager.ignoreRemoteMapChanges = true;
    }
    const prevOppositeTop = isUndo ? manager.redoStack.at(-1) : manager.undoStack.at(-1);
    const touched = new Map<Y.XmlElement, Set<Y.XmlElement>>();
    const touchedTexts = new Map<Y.XmlText, Span[]>();
    const lostGenerated = new Map<Y.XmlText, ClockSpan[]>();
    const columnPlans = new Map<Y.XmlElement, ColumnStepPlan>();
    const onAfter = (tr: Y.Transaction) => {
      if (tr.origin === manager) {
        recordColumnStep(tr, manager.currStackItem ?? undefined, columnPlans);
        generatedGuard.recordLost(tr, lostGenerated);
      }
      for (const target of tr.changed.keys()) {
        if (target instanceof Y.XmlText) {
          const spans = restoredSpansOf(target, tr.beforeState);
          const prev = touchedTexts.get(target);
          touchedTexts.set(target, prev ? [...prev, ...spans] : spans);
          continue;
        }
        if (!(target instanceof Y.XmlElement) || target.nodeName !== "table") continue;
        const rows = touched.get(target) ?? new Set<Y.XmlElement>();
        for (const child of target.toArray()) {
          if (!(child instanceof Y.XmlElement) || child.nodeName !== "tableRow" || !child._item)
            continue;
          if (child._item.id.clock >= (tr.beforeState.get(child._item.id.client) ?? 0))
            rows.add(child);
        }
        if (rows.size > 0) touched.set(target, rows);
      }
    };
    manager.doc.on("afterTransaction", onAfter);
    let applied: StackItem | null = null;
    try {
      applied = action();
      return applied;
    } finally {
      manager.doc.off("afterTransaction", onAfter);
      manager.ignoreRemoteMapChanges = previous;
      finishColumnUndo(
        manager.doc,
        manager,
        isUndo,
        applied,
        prevOppositeTop,
        columnPlans,
        touched,
      );
      if (touched.size > 0) alignRestoredRows(manager.doc, touched);
      if (touchedTexts.size > 0) separateConflictingProposalMarks(manager.doc, touchedTexts);
      generatedGuard.restoreLost(isUndo, applied, prevOppositeTop, lostGenerated);
    }
  };
  const stopTracking = trackRelocatedRows(manager);
  const destroy = manager.destroy.bind(manager);
  manager.destroy = () => {
    generatedGuard.stop();
    stopTracking();
    destroy();
  };
  manager.undo = () => run(manager.undoStack, true, undo);
  manager.redo = () => run(manager.redoStack, false, redo);
  return manager;
}
