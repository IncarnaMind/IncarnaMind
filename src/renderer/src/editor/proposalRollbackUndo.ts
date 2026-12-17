/**
 * Keeps `Y.UndoManager` clean after a staged Proposal rollback (#4392):
 * 1. Observes `MIND_ROLLED_BACK_STAGED_FIELD` to prune rolled-back AI / staged items from
 *    `undoStack` and `redoStack` deletions (`pruneUndoManager`).
 * 2. Drops emptied kept AI-shell blocks (paragraphs, lists, tables) when Undo empties them, and
 *    merges those deletions into the top Redo step so Redo still restores the User's own edits.
 */
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { ySyncPluginKey, yUndoPluginKey } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { BLOCK_ID_ATTRIBUTE, MIND_CONTENT_FIELD } from "../../../core/api";
import { CONTAINER_ELEMENTS } from "../../../shared/proposalRollback";
import {
  MIND_ROLLED_BACK_STAGED_FIELD,
  type RolledBackStagedInfo,
  readRolledBackStaged,
  shellItemKey,
} from "../../../shared/proposalRollbackRecord";
import { pendingProposals, resolveProposals, TEXT_BLOCKS } from "../../../shared/proposals";
import { keepDeletedItem, pruneUndoManager } from "./proposalRollbackUndoStack";

type YDeleteSet = ReturnType<typeof Y.createDeleteSet>;

const ROLLBACK_CLEANUP_ORIGIN = Symbol("proposalRollbackUndoCleanup");
const LIST_CONTAINERS: ReadonlySet<string> = new Set(["bulletList", "orderedList", "taskList"]);

const attachedManagers = new WeakSet<Y.UndoManager>();

function insertionsOf(tr: Y.Transaction): YDeleteSet {
  const ds = Y.createDeleteSet();
  tr.afterState.forEach((endClock, client) => {
    const startClock = tr.beforeState.get(client) ?? 0;
    if (endClock > startClock) {
      ds.clients.set(client, [{ clock: startClock, len: endClock - startClock }]);
    }
  });
  return ds;
}

function isEmptyShell(element: Y.XmlElement): boolean {
  if (!CONTAINER_ELEMENTS.has(element.nodeName)) return false;
  for (const child of element.toArray()) {
    if (child instanceof Y.XmlText) {
      if (child.length > 0) return false;
      continue;
    }
    if (child instanceof Y.XmlElement) {
      if (TEXT_BLOCKS.has(element.nodeName)) return false;
      if (!isEmptyShell(child)) return false;
    }
  }
  return true;
}

function isTrackedShell(element: Y.XmlElement, info: RolledBackStagedInfo): boolean {
  const blockId = element.getAttribute(BLOCK_ID_ATTRIBUTE);
  if (typeof blockId === "string" && info.shellIds.has(blockId)) return true;
  if (
    element._item &&
    info.shellItemKeys.has(shellItemKey(element._item.id.client, element._item.id.clock))
  ) {
    return true;
  }
  return false;
}

function hasEmptiedShell(blocks: Y.XmlFragment, info: RolledBackStagedInfo): boolean {
  for (const child of blocks.toArray()) {
    if (!(child instanceof Y.XmlElement) || !isTrackedShell(child, info)) continue;
    if (isEmptyShell(child)) {
      if (blocks.length > 1 || child.nodeName !== "paragraph") return true;
      continue;
    }
    if ((LIST_CONTAINERS.has(child.nodeName) || child.nodeName === "table") && child.length > 1) {
      for (const part of child.toArray()) {
        if (part instanceof Y.XmlElement && isEmptyShell(part)) return true;
      }
    }
  }
  return false;
}

function cleanupEmptiedShells(
  doc: Y.Doc,
  undoManager: Y.UndoManager,
  info: RolledBackStagedInfo,
): void {
  if (info.shellIds.size === 0 && info.shellItemKeys.size === 0) return;
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  if (!hasEmptiedShell(blocks, info)) return;

  const cleanup: { deletes: YDeleteSet | null; inserts: YDeleteSet | null } = {
    deletes: null,
    inserts: null,
  };
  doc.transact((tr) => {
    for (let i = blocks.length - 1; i >= 0; i--) {
      const child = blocks.get(i);
      if (!(child instanceof Y.XmlElement) || !isTrackedShell(child, info)) continue;
      if (isEmptyShell(child)) {
        if (blocks.length > 1) {
          blocks.delete(i, 1);
        } else if (child.nodeName !== "paragraph") {
          blocks.delete(i, 1);
          blocks.insert(0, [new Y.XmlElement("paragraph")]);
        }
        continue;
      }
      if (LIST_CONTAINERS.has(child.nodeName) || child.nodeName === "table") {
        for (let inner = child.length - 1; inner >= 0 && child.length > 1; inner--) {
          const part = child.get(inner);
          if (part instanceof Y.XmlElement && isEmptyShell(part)) child.delete(inner, 1);
        }
      }
    }
    cleanup.deletes = tr.deleteSet;
    cleanup.inserts = insertionsOf(tr);
    Y.iterateDeletedStructs(tr, tr.deleteSet, (struct) => {
      if (struct instanceof Y.Item) keepDeletedItem(struct);
    });
  }, ROLLBACK_CLEANUP_ORIGIN);

  const topRedo = undoManager.redoStack.at(-1);
  if (!topRedo) return;
  if (cleanup.deletes && cleanup.deletes.clients.size > 0) {
    topRedo.deletions = Y.mergeDeleteSets([topRedo.deletions, cleanup.deletes]);
  }
  if (cleanup.inserts && cleanup.inserts.clients.size > 0) {
    topRedo.insertions = Y.mergeDeleteSets([topRedo.insertions, cleanup.inserts]);
  }
}

function attachRollbackUndo(doc: Y.Doc, undoManager: Y.UndoManager): void {
  if (attachedManagers.has(undoManager)) return;
  attachedManagers.add(undoManager);

  const map = doc.getMap<unknown>(MIND_ROLLED_BACK_STAGED_FIELD);
  const onRollbacksChanged = () => pruneUndoManager(doc, undoManager);
  map.observe(onRollbacksChanged);

  const onPopped = (event: { type: "undo" | "redo" }) => {
    const info = readRolledBackStaged(doc);
    if (info.requests.size > 0) {
      const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
      if (pendingProposals(blocks).some((ref) => info.requests.has(ref.request))) {
        doc.transact(() => {
          resolveProposals(blocks, (ref) => info.requests.has(ref.request), "reject");
        }, ROLLBACK_CLEANUP_ORIGIN);
      }
    }
    if (event.type === "undo") cleanupEmptiedShells(doc, undoManager, info);
  };
  undoManager.on("stack-item-popped", onPopped);

  if (map.size > 0) pruneUndoManager(doc, undoManager);

  doc.on("destroy", () => {
    map.unobserve(onRollbacksChanged);
    undoManager.off("stack-item-popped", onPopped);
  });
}

/** Keeps Undo/Redo clean across staged Proposal rollbacks for any Yjs-bound Mind editor (#4392). */
export function proposalRollbackUndoPlugin(): Plugin {
  return new Plugin({
    key: new PluginKey("proposalRollbackUndo"),
    state: {
      init: () => null,
      apply(_tr, _prev, _oldState, state) {
        const doc: Y.Doc | undefined = ySyncPluginKey.getState(state)?.binding?.doc;
        const undoManager: Y.UndoManager | undefined = yUndoPluginKey.getState(state)?.undoManager;
        if (doc && undoManager) attachRollbackUndo(doc, undoManager);
        return null;
      },
    },
  });
}
