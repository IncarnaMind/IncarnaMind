/**
 * Keeps `Y.UndoManager` clean after a staged Proposal rollback (#4392):
 * 1. Prunes rolled-back AI / staged items from `undoStack` and `redoStack` deletions so Undo
 *    never revives an AI word (even in AI style) or a pending paragraph whose request has ended.
 * 2. Drops emptied kept AI-shell blocks (paragraphs, lists, tables) when Undo empties them, and
 *    merges those deletions into the top Redo step so Redo still restores the User's own edits.
 */
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { ySyncPluginKey, yUndoPluginKey } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../../core/api";
import { keyedMarkOf } from "../../../shared/markKeys";
import { CONTAINER_ELEMENTS } from "../../../shared/proposalRollback";
import {
  isInRolledBackRanges,
  MIND_ROLLED_BACK_STAGED_FIELD,
  type RolledBackStagedInfo,
  readRolledBackStaged,
  shellItemKey,
} from "../../../shared/proposalRollbackRecord";
import {
  pendingProposals,
  readProposalAttribute,
  readProposalRef,
  resolveProposals,
  TEXT_BLOCKS,
} from "../../../shared/proposals";

const ROLLBACK_CLEANUP_ORIGIN = Symbol("proposalRollbackUndoCleanup");
const LIST_CONTAINERS: ReadonlySet<string> = new Set(["bulletList", "orderedList", "taskList"]);

const attachedManagers = new WeakSet<Y.UndoManager>();

function keepDeletedItem(item: Y.Item | null): void {
  let cur = item;
  while (cur !== null && !cur.keep) {
    cur.keep = true;
    cur = cur.parent instanceof Y.AbstractType ? cur.parent._item : null;
  }
}

function insertionsOf(tr: Y.Transaction): Y.DeleteSet {
  const ds = Y.createDeleteSet();
  tr.afterState.forEach((endClock, client) => {
    const startClock = tr.beforeState.get(client) ?? 0;
    if (endClock > startClock) {
      ds.clients.set(client, [{ clock: startClock, len: endClock - startClock }]);
    }
  });
  return ds;
}

function elementHasRolledBackInsertProposal(
  element: Y.XmlElement,
  requests: ReadonlySet<string>,
): boolean {
  if (requests.size === 0) return false;
  for (let cur = element._map.get(PROPOSAL_ATTRIBUTE) ?? null; cur !== null; cur = cur.left) {
    if (!(cur.content instanceof Y.ContentAny)) continue;
    for (const value of cur.content.arr) {
      const attr = readProposalAttribute(value);
      if (attr?.kind === "insert" && requests.has(attr.request)) return true;
    }
  }
  return false;
}

function hasRolledBackInsertAncestor(
  type: Y.AbstractType<unknown>,
  requests: ReadonlySet<string>,
): boolean {
  if (requests.size === 0) return false;
  let cur: Y.AbstractType<unknown> | null = type;
  while (cur !== null) {
    if (cur instanceof Y.XmlElement && elementHasRolledBackInsertProposal(cur, requests)) {
      return true;
    }
    cur = cur.parent instanceof Y.AbstractType ? cur.parent : null;
  }
  return false;
}

function formatStateAtItem(item: Y.Item, key: string): { active: boolean; value: unknown } {
  for (let cur = item.left; cur !== null; cur = cur.left) {
    if (cur.content instanceof Y.ContentFormat && cur.content.key === key) {
      return { active: cur.content.value != null, value: cur.content.value };
    }
  }
  return { active: false, value: null };
}

function hasRolledBackProposalMarkAt(item: Y.Item, requests: ReadonlySet<string>): boolean {
  if (requests.size === 0) return false;
  const seenKeys = new Set<string>();
  for (let cur = item.left; cur !== null; cur = cur.left) {
    if (!(cur.content instanceof Y.ContentFormat)) continue;
    const { key, value } = cur.content;
    if (seenKeys.has(key) || keyedMarkOf(key) !== PROPOSAL_INSERT_MARK) continue;
    seenKeys.add(key);
    const ref = readProposalRef(value);
    if (ref && requests.has(ref.request)) return true;
  }
  return false;
}

function isRolledBackProposalFormat(item: Y.Item, requests: ReadonlySet<string>): boolean {
  if (requests.size === 0 || !(item.content instanceof Y.ContentFormat)) return false;
  const mark = keyedMarkOf(item.content.key);
  if (mark !== PROPOSAL_INSERT_MARK && mark !== PROPOSAL_DELETE_MARK) return false;
  const ref = readProposalRef(item.content.value);
  if (ref) return requests.has(ref.request);
  if (item.content.value === null) {
    const opener = formatStateAtItem(item, item.content.key);
    const openRef = readProposalRef(opener.value);
    return opener.active && openRef !== null && requests.has(openRef.request);
  }
  return false;
}

function shouldPruneDeletedItem(item: Y.Item, info: RolledBackStagedInfo): boolean {
  if (isInRolledBackRanges(item, info.ranges)) return true;
  if (item.parentSub === PROPOSAL_ATTRIBUTE && item.content instanceof Y.ContentAny) {
    if (
      item.content.arr.some((value) => {
        const attr = readProposalAttribute(value);
        return attr !== null && info.requests.has(attr.request);
      })
    ) {
      return true;
    }
  }
  if (item.content instanceof Y.ContentType) {
    const { type } = item.content;
    if (type instanceof Y.XmlElement && elementHasRolledBackInsertProposal(type, info.requests)) {
      return true;
    }
    if (
      (type instanceof Y.XmlText ||
        (type instanceof Y.XmlElement && CONTAINER_ELEMENTS.has(type.nodeName))) &&
      item.parent instanceof Y.AbstractType &&
      hasRolledBackInsertAncestor(item.parent, info.requests)
    ) {
      return true;
    }
  }
  if (isRolledBackProposalFormat(item, info.requests)) return true;
  if (item.parent instanceof Y.XmlText) {
    const inRolledBackBlock = hasRolledBackInsertAncestor(item.parent, info.requests);
    if (item.content instanceof Y.ContentFormat && item.content.key === GENERATED_MARK) {
      if (inRolledBackBlock || hasRolledBackProposalMarkAt(item, info.requests)) return true;
    } else if (
      formatStateAtItem(item, GENERATED_MARK).active &&
      (inRolledBackBlock || hasRolledBackProposalMarkAt(item, info.requests))
    ) {
      return true;
    }
  }
  return (
    item.parentSub !== null &&
    item.parent instanceof Y.XmlElement &&
    elementHasRolledBackInsertProposal(item.parent, info.requests) &&
    item.parent._item?.deleted === true
  );
}

function pruneDeleteSet(
  store: Y.StructStore,
  ds: Y.DeleteSet,
  info: RolledBackStagedInfo,
): void {
  for (const [client, items] of [...ds.clients.entries()]) {
    const structs = store.clients.get(client);
    const last = structs?.[structs.length - 1];
    if (!structs || !last) continue;
    const maxClock = last.id.clock + last.length;
    const kept: { clock: number; len: number }[] = [];
    for (const di of items) {
      const rangeStart = di.clock;
      const rangeEnd = di.clock + di.len;
      if (rangeStart >= maxClock) continue;
      for (let idx = Y.findIndexSS(structs, rangeStart); idx < structs.length; idx++) {
        const struct = structs[idx];
        if (!struct || struct.id.clock >= rangeEnd) break;
        const segStart = Math.max(rangeStart, struct.id.clock);
        const segEnd = Math.min(rangeEnd, struct.id.clock + struct.length);
        if (segEnd <= segStart) continue;
        if (struct instanceof Y.Item && shouldPruneDeletedItem(struct, info)) continue;
        const prev = kept.at(-1);
        if (prev && prev.clock + prev.len === segStart) prev.len += segEnd - segStart;
        else kept.push({ clock: segStart, len: segEnd - segStart });
      }
    }
    if (kept.length === 0) ds.clients.delete(client);
    else ds.clients.set(client, kept);
  }
}

function hasLiveInsertion(store: Y.StructStore, ds: Y.DeleteSet): boolean {
  for (const [client, items] of ds.clients) {
    const structs = store.clients.get(client);
    const last = structs?.[structs.length - 1];
    if (!structs || !last) continue;
    const maxClock = last.id.clock + last.length;
    for (const di of items) {
      if (di.clock >= maxClock) continue;
      const rangeEnd = di.clock + di.len;
      for (let idx = Y.findIndexSS(structs, di.clock); idx < structs.length; idx++) {
        const struct = structs[idx];
        if (!struct || struct.id.clock >= rangeEnd) break;
        if (!(struct instanceof Y.Item)) continue;
        let current: Y.Item | null = struct;
        while (current?.redone) {
          const next = Y.getItem(store, current.redone);
          current = next instanceof Y.Item ? next : null;
        }
        if (current && !current.deleted) return true;
      }
    }
  }
  return false;
}

function pruneStack(
  doc: Y.Doc,
  stack: Y.UndoManager["undoStack"],
  info: RolledBackStagedInfo,
): void {
  for (let i = stack.length - 1; i >= 0; i--) {
    const entry = stack[i];
    if (!entry) continue;
    pruneDeleteSet(doc.store, entry.deletions, info);
    if (entry.deletions.clients.size === 0 && !hasLiveInsertion(doc.store, entry.insertions)) {
      stack.splice(i, 1);
    }
  }
}

function pruneUndoManager(doc: Y.Doc, undoManager: Y.UndoManager): void {
  const info = readRolledBackStaged(doc);
  if (info.requests.size === 0 && info.ranges.size === 0) return;
  pruneStack(doc, undoManager.undoStack, info);
  pruneStack(doc, undoManager.redoStack, info);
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

  let cleanupDeletes: Y.DeleteSet | null = null;
  let cleanupInserts: Y.DeleteSet | null = null;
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
    cleanupDeletes = tr.deleteSet;
    cleanupInserts = insertionsOf(tr);
    Y.iterateDeletedStructs(tr, tr.deleteSet, (struct) => {
      if (struct instanceof Y.Item) keepDeletedItem(struct);
    });
  }, ROLLBACK_CLEANUP_ORIGIN);

  const topRedo = undoManager.redoStack.at(-1);
  if (!topRedo) return;
  if (cleanupDeletes && (cleanupDeletes as Y.DeleteSet).clients.size > 0) {
    topRedo.deletions = Y.mergeDeleteSets([topRedo.deletions, cleanupDeletes]);
  }
  if (cleanupInserts && (cleanupInserts as Y.DeleteSet).clients.size > 0) {
    topRedo.insertions = Y.mergeDeleteSets([topRedo.insertions, cleanupInserts]);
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
