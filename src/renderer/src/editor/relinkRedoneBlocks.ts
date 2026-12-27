/**
 * Keeps a tab's Yjs Redo steps working across a core-side Undo and Redo of an agent-added Block.
 * Yjs's wire updates don't carry in-memory `item.redone` pointers across `Y.Doc` copies, so when
 * core Undo deletes a Block and core Redo later clones it back with the same block id, this links
 * the deleted Block's items to the restored ones so the tab's own Redo puts the User's edits back
 * inside the restored Block instead of silently dropping them into the deleted tombstone.
 */
import * as Y from "yjs";
import { BLOCK_ID_ATTRIBUTE, MIND_CONTENT_FIELD } from "../../../core/api";
import { FROM_CORE } from "../mindCopies";
import type { UndoStack, UndoStep } from "./editorUndo";

type DeleteSet = ReturnType<typeof Y.createDeleteSet>;

interface PreservedBlock {
  element: Y.XmlElement;
  deletedByCore: DeleteSet;
}

interface YTreeType {
  _item: Y.Item | null;
  _map: Map<string, Y.Item>;
  _start: Y.Item | null;
}

function markKeepSubtree(type: YTreeType): void {
  if (type._item) type._item.keep = true;
  for (const item of type._map.values()) {
    for (let at: Y.Item | null = item; at; at = at.left) at.keep = true;
  }
  for (let item = type._start; item; item = item.right) {
    item.keep = true;
    if (item.content instanceof Y.ContentType) markKeepSubtree(item.content.type);
  }
}

function blockIdOf(element: Y.XmlElement): string | null {
  const live = element.getAttribute(BLOCK_ID_ATTRIBUTE);
  if (typeof live === "string" && live !== "") return live;
  const item = element._map.get(BLOCK_ID_ATTRIBUTE);
  if (item && item.content instanceof Y.ContentAny) {
    const value = item.content.arr[item.content.arr.length - 1];
    if (typeof value === "string" && value !== "") return value;
  }
  return null;
}

function redoTargetBlocks(doc: Y.Doc, redoStack: readonly UndoStep[]): Set<Y.XmlElement> {
  const blocks = new Set<Y.XmlElement>();
  if (redoStack.length === 0) return blocks;
  const root = doc.getXmlFragment(MIND_CONTENT_FIELD);
  doc.transact((tr) => {
    for (const step of redoStack) {
      for (const ds of [step.deletions, step.insertions]) {
        Y.iterateDeletedStructs(tr, ds, (struct) => {
          if (!(struct instanceof Y.Item)) return;
          for (let type = struct.parent; type instanceof Y.AbstractType; type = type.parent) {
            if (type instanceof Y.XmlElement && type.parent === root) blocks.add(type);
          }
        });
      }
    }
  });
  return blocks;
}

function linkText(oldText: Y.XmlText, newText: Y.XmlText, deletedByCore: DeleteSet): void {
  if (!oldText._item || !newText._item) return;
  oldText._item.redone = newText._item.id;
  const oldItems: Y.Item[] = [];
  for (let item = oldText._start; item; item = item.right) {
    if (item.content instanceof Y.ContentString && Y.isDeleted(deletedByCore, item.id)) {
      oldItems.push(item);
    }
  }
  const newItems: Y.Item[] = [];
  for (let item = newText._start; item; item = item.right) {
    if (!item.deleted && item.content instanceof Y.ContentString) newItems.push(item);
  }
  let oi = 0;
  let ni = 0;
  let oOff = 0;
  let nOff = 0;
  while (oi < oldItems.length && ni < newItems.length) {
    const oItem = oldItems[oi];
    const nItem = newItems[ni];
    if (!oItem || !nItem) break;
    if (
      !(oItem.content instanceof Y.ContentString) ||
      !(nItem.content instanceof Y.ContentString)
    ) {
      break;
    }
    const oStr = oItem.content.str.slice(oOff);
    const nStr = nItem.content.str.slice(nOff);
    if (oStr === nStr) {
      if (oOff === 0 && oItem.redone === null) {
        oItem.redone = Y.createID(nItem.id.client, nItem.id.clock + nOff);
      }
      oi += 1;
      oOff = 0;
      ni += 1;
      nOff = 0;
    } else if (oStr.startsWith(nStr)) {
      if (oOff === 0 && oItem.redone === null) {
        oItem.redone = Y.createID(nItem.id.client, nItem.id.clock + nOff);
      }
      oOff += nStr.length;
      ni += 1;
      nOff = 0;
    } else if (nStr.startsWith(oStr)) {
      if (oOff === 0 && oItem.redone === null) {
        oItem.redone = Y.createID(nItem.id.client, nItem.id.clock + nOff);
      }
      nOff += oStr.length;
      oi += 1;
      oOff = 0;
    } else {
      break;
    }
  }
}

function linkElement(oldEl: Y.XmlElement, newEl: Y.XmlElement, deletedByCore: DeleteSet): void {
  if (!oldEl._item || !newEl._item || oldEl.nodeName !== newEl.nodeName) return;
  oldEl._item.redone = newEl._item.id;
  const oldChildren: Y.AbstractType<unknown>[] = [];
  for (let item = oldEl._start; item; item = item.right) {
    if (item.content instanceof Y.ContentType && Y.isDeleted(deletedByCore, item.id)) {
      oldChildren.push(item.content.type);
    }
  }
  const newChildren = newEl.toArray();
  for (let i = 0; i < oldChildren.length && i < newChildren.length; i += 1) {
    const oldChild = oldChildren[i];
    const newChild = newChildren[i];
    if (oldChild instanceof Y.XmlText && newChild instanceof Y.XmlText) {
      linkText(oldChild, newChild, deletedByCore);
    } else if (oldChild instanceof Y.XmlElement && newChild instanceof Y.XmlElement) {
      linkElement(oldChild, newChild, deletedByCore);
    }
  }
}

/** Watches `doc` so a core Undo/Redo of a Block preserves `history`'s Redo steps inside it. */
export function relinkRedoneBlocks(doc: Y.Doc, history: UndoStack): () => void {
  const note = doc.getXmlFragment(MIND_CONTENT_FIELD);
  const preserved = new Map<string, PreservedBlock>();
  const dropStale = () => {
    if (history.redoStack.length === 0) preserved.clear();
  };
  const onFragment = (event: Y.YXmlEvent, transaction: Y.Transaction) => {
    if (transaction.origin !== FROM_CORE || history.redoStack.length === 0) return;
    if (event.changes.deleted.size > 0) {
      const targets = redoTargetBlocks(doc, history.redoStack);
      for (const item of event.changes.deleted) {
        if (
          !(item.content instanceof Y.ContentType) ||
          !(item.content.type instanceof Y.XmlElement) ||
          !targets.has(item.content.type)
        ) {
          continue;
        }
        const element = item.content.type;
        markKeepSubtree(element);
        const id = blockIdOf(element);
        if (id) preserved.set(id, { element, deletedByCore: transaction.deleteSet });
      }
    }
    if (event.changes.added.size > 0 && preserved.size > 0) {
      for (const item of event.changes.added) {
        if (
          !(item.content instanceof Y.ContentType) ||
          !(item.content.type instanceof Y.XmlElement)
        ) {
          continue;
        }
        const element = item.content.type;
        const id = blockIdOf(element);
        if (!id) continue;
        const entry = preserved.get(id);
        if (entry && entry.element._item?.redone === null) {
          linkElement(entry.element, element, entry.deletedByCore);
          preserved.delete(id);
        }
      }
    }
  };
  note.observe(onFragment);
  history.on("stack-item-added", dropStale);
  history.on("stack-cleared", dropStale);
  return () => {
    note.unobserve(onFragment);
    history.off("stack-item-added", dropStale);
    history.off("stack-cleared", dropStale);
    preserved.clear();
  };
}
