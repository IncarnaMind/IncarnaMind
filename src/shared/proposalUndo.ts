import * as Y from "yjs";
import { PROPOSAL_ATTRIBUTE, type ProposalAttribute } from "../core/api";
import { gridOf } from "./proposals";
import { layoutGrid } from "./tableRows";

type StackItem = Y.UndoManager["undoStack"][number];

const xmlChildren = (el: Y.XmlElement) =>
  el.toArray().filter((each): each is Y.XmlElement => each instanceof Y.XmlElement);

const isCellInsert = (
  row: ProposalAttribute | null,
  cell: ProposalAttribute | null,
): cell is ProposalAttribute =>
  cell?.kind === "insert" && !(row?.id === cell.id && row.kind === "insert");

function emptyProposedCell(tag: "tableHeader" | "tableCell", ref: ProposalAttribute): Y.XmlElement {
  const cell = new Y.XmlElement(tag);
  const attrs = cell as unknown as Y.XmlElement<Record<string, object | number | string | null>>;
  attrs.setAttribute("colspan", 1);
  attrs.setAttribute("rowspan", 1);
  attrs.setAttribute(PROPOSAL_ATTRIBUTE, { ...ref });
  cell.insert(0, [new Y.XmlElement("paragraph")]);
  return cell;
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
      for (const [r, rowEl] of rows.entries()) {
        const rowGrid = grid[r];
        if (!rowGrid || !restored.has(rowEl)) continue;
        const drop = rowGrid.cells.flatMap((cell, c) =>
          !cell.filled &&
          cell.span === 1 &&
          isCellInsert(rowGrid.ref, cell.ref) &&
          !baseIds.has(cell.ref.id)
            ? [c]
            : [],
        );
        const present = new Set(
          rowGrid.cells.flatMap((cell, c) => (!drop.includes(c) && cell.ref ? [cell.ref.id] : [])),
        );
        const missing = open.filter(([, ref]) => !present.has(ref.id));
        if (
          (drop.length === 0 && missing.length === 0) ||
          (widths[r] ?? 0) - drop.length + missing.length !== baseWidth
        )
          continue;
        const cells = xmlChildren(rowEl);
        for (const c of drop.reverse()) {
          const at = cells[c] ? rowEl.toArray().indexOf(cells[c]) : -1;
          if (at >= 0) rowEl.delete(at, 1);
        }
        const tag = xmlChildren(rowEl)[0]?.nodeName === "tableHeader" ? "tableHeader" : "tableCell";
        for (const [col, ref] of missing) {
          const at = (layoutGrid(gridOf(table)).starts[r] ?? []).findIndex((s) => s >= col);
          const before = at === -1 ? null : xmlChildren(rowEl)[at];
          rowEl.insert(before ? rowEl.toArray().indexOf(before) : rowEl.length, [
            emptyProposedCell(tag, ref),
          ]);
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

/** Lets a Note's Undo and Redo restore a Block or row's Proposal across a later agent Proposal. */
export function withProposalUndo(manager: Y.UndoManager): Y.UndoManager {
  const undo = manager.undo.bind(manager);
  const redo = manager.redo.bind(manager);
  const run = <T>(stack: readonly StackItem[], action: () => T): T => {
    const previous = manager.ignoreRemoteMapChanges;
    if (!previous && shouldRestoreProposal(stack.at(-1), manager)) {
      manager.ignoreRemoteMapChanges = true;
    }
    const touched = new Map<Y.XmlElement, Set<Y.XmlElement>>();
    const onAfter = (tr: Y.Transaction) => {
      for (const target of tr.changed.keys()) {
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
    try {
      return action();
    } finally {
      manager.doc.off("afterTransaction", onAfter);
      manager.ignoreRemoteMapChanges = previous;
      if (touched.size > 0) alignRestoredRows(manager.doc, touched);
    }
  };
  manager.undo = () => run(manager.undoStack, undo);
  manager.redo = () => run(manager.redoStack, redo);
  return manager;
}
