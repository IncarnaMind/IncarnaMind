import * as Y from "yjs";
import { PROPOSAL_ATTRIBUTE } from "../core/api";

type StackItem = Y.UndoManager["undoStack"][number];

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
    try {
      return action();
    } finally {
      manager.ignoreRemoteMapChanges = previous;
    }
  };
  manager.undo = () => run(manager.undoStack, undo);
  manager.redo = () => run(manager.redoStack, redo);
  return manager;
}
