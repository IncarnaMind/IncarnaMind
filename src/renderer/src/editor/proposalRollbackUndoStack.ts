/**
 * Pure Yjs `UndoManager` stack pruning after a staged Proposal rollback (#4392):
 * - Removes rolled-back AI / staged items from `undoStack` and `redoStack` deletions so Undo
 *   never revives AI words (even rewritten under the editor's client) or ended pending blocks.
 * - Recovers pre-existing User text items hijacked by y-tiptap's suffix diff during a cross-line
 *   edit into a pending AI block and later deleted by rollback.
 */
import * as Y from "yjs";
import {
  GENERATED_MARK,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../../core/api";
import { keyedMarkOf } from "../../../shared/markKeys";
import { CONTAINER_ELEMENTS } from "../../../shared/proposalRollback";
import {
  isInRolledBackRanges,
  type RolledBackStagedInfo,
  readRolledBackStaged,
} from "../../../shared/proposalRollbackRecord";
import { readProposalAttribute, readProposalRef } from "../../../shared/proposals";

type YDeleteSet = ReturnType<typeof Y.createDeleteSet>;
type YStructStore = Y.Doc["store"];

/** Marks a deleted `Y.Item` and its parent chain non-GCable so Redo can revive it cleanly. */
export function keepDeletedItem(item: Y.Item | null): void {
  let cur = item;
  while (cur !== null && !cur.keep) {
    cur.keep = true;
    cur = cur.parent instanceof Y.AbstractType ? cur.parent._item : null;
  }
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
  type: Y.Item["parent"],
  requests: ReadonlySet<string>,
): boolean {
  if (requests.size === 0) return false;
  let cur: unknown = type;
  while (cur instanceof Y.AbstractType) {
    if (cur instanceof Y.XmlElement && elementHasRolledBackInsertProposal(cur, requests)) {
      return true;
    }
    cur = cur.parent;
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

function pruneDeleteSet(store: YStructStore, ds: YDeleteSet, info: RolledBackStagedInfo): void {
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

function hasLiveInsertion(store: YStructStore, ds: YDeleteSet): boolean {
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

function isRolledBackFormatOpener(item: Y.Item, requests: ReadonlySet<string>): string | null {
  if (!(item.content instanceof Y.ContentFormat) || item.content.value == null) return null;
  const { key, value } = item.content;
  if (key === GENERATED_MARK) return key;
  if (keyedMarkOf(key) === PROPOSAL_INSERT_MARK) {
    const ref = readProposalRef(value);
    if (ref && requests.has(ref.request)) return key;
  }
  return null;
}

function addClockRange(ds: YDeleteSet, client: number, clock: number, len: number): void {
  const existing = ds.clients.get(client);
  const next = Y.mergeDeleteSets([
    ds,
    Object.assign(Y.createDeleteSet(), {
      clients: new Map([[client, [{ clock, len }]]]),
    }),
  ]);
  const merged = next.clients.get(client);
  if (merged) ds.clients.set(client, merged);
  else if (!existing) ds.clients.delete(client);
}

function recoverHijackedUserItems(
  doc: Y.Doc,
  entry: Y.UndoManager["undoStack"][number],
  allStacks: readonly Y.UndoManager["undoStack"][number][],
  info: RolledBackStagedInfo,
): void {
  const { store } = doc;
  for (const [client, items] of entry.insertions.clients) {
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
        if (!(struct instanceof Y.Item) || !(struct.parent instanceof Y.XmlText)) continue;
        const openerKey = isRolledBackFormatOpener(struct, info.requests);
        if (!openerKey || hasRolledBackInsertAncestor(struct.parent, info.requests)) continue;
        for (let cur = struct.right; cur !== null; cur = cur.right) {
          if (cur.content instanceof Y.ContentFormat && cur.content.key === openerKey) {
            if (cur.content.value == null) break;
            continue;
          }
          if (
            !(cur.content instanceof Y.ContentString) &&
            !(cur.content instanceof Y.ContentEmbed)
          ) {
            continue;
          }
          if (!cur.deleted || isInRolledBackRanges(cur, info.ranges)) continue;
          if (Y.isDeleted(entry.insertions, cur.id)) continue;
          if (allStacks.some((other) => Y.isDeleted(other.deletions, cur.id))) continue;
          addClockRange(entry.deletions, cur.id.client, cur.id.clock, cur.length);
          keepDeletedItem(cur);
        }
      }
    }
  }
}

function pruneStack(
  doc: Y.Doc,
  stack: Y.UndoManager["undoStack"],
  allStacks: readonly Y.UndoManager["undoStack"][number][],
  info: RolledBackStagedInfo,
): void {
  for (let i = stack.length - 1; i >= 0; i--) {
    const entry = stack[i];
    if (!entry) continue;
    pruneDeleteSet(doc.store, entry.deletions, info);
    recoverHijackedUserItems(doc, entry, allStacks, info);
    if (entry.deletions.clients.size === 0 && !hasLiveInsertion(doc.store, entry.insertions)) {
      stack.splice(i, 1);
    }
  }
}

/** Sanitizes `undoManager`'s undo and redo stacks against every staged rollback recorded on `doc`. */
export function pruneUndoManager(doc: Y.Doc, undoManager: Y.UndoManager): void {
  const info = readRolledBackStaged(doc);
  if (info.requests.size === 0 && info.ranges.size === 0) return;
  const allStacks = [...undoManager.undoStack, ...undoManager.redoStack];
  pruneStack(doc, undoManager.undoStack, allStacks, info);
  pruneStack(doc, undoManager.redoStack, allStacks, info);
}
