/**
 * Exact, block-level Undo snapshots for persisted applied AI changes (#3655).
 * Stored in `MIND_SETTINGS_FIELD` alongside `AppliedChangeRecord` (no content schema change),
 * using Yjs-native XML snapshots so core and renderer share one portable format.
 */

import * as Y from "yjs";
import { BLOCK_ID_ATTRIBUTE, PROPOSAL_ATTRIBUTE } from "../core/api";
import { readProposalAttribute } from "./proposals";
import { isRecord } from "./record";
import { stableJson } from "./stableJson";
import {
  isXmlElementSnapshot,
  type ProposalMatch,
  populateXmlElement,
  snapshotHash,
  snapshotXmlElement,
  type XmlElementSnapshot,
  type XmlTextRunSnapshot,
} from "./xmlBlockSnapshot";

export {
  isXmlElementSnapshot,
  type ProposalMatch,
  snapshotHash,
  snapshotXmlElement,
  type XmlElementSnapshot,
  type XmlTextRunSnapshot,
};

export interface AppliedBlockRevertEntry {
  id: string;
  before: XmlElementSnapshot | null;
  afterHash: string | null;
  prevBlockId: string | null;
  nextBlockId: string | null;
}

/** Largest revert kept on a record, in UTF-8 bytes: a Chinese character is three. */
export const MAX_REVERT_BYTES = 524_288;

/** Whether `text` takes more than `limit` bytes as UTF-8, stopping as soon as it does. */
export function utf8Over(text: string, limit: number): boolean {
  if (text.length > limit) return true;
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i++;
    } else bytes += 3;
    if (bytes > limit) return true;
  }
  return false;
}

const isOptionalId = (value: unknown): value is string | null =>
  value === null || (typeof value === "string" && value !== "");

export function isAppliedBlockRevertEntry(value: unknown): value is AppliedBlockRevertEntry {
  if (!isRecord(value) || typeof value.id !== "string" || value.id === "") return false;
  if (value.before !== null && !isXmlElementSnapshot(value.before)) return false;
  if (!isOptionalId(value.afterHash)) return false;
  if (!isOptionalId(value.prevBlockId) || !isOptionalId(value.nextBlockId)) return false;
  return value.before !== null || value.afterHash !== null;
}

export interface FragmentBlockSnapshot {
  id: string;
  snapshot: XmlElementSnapshot | null;
  prevBlockId: string | null;
  nextBlockId: string | null;
}

/**
 * Snapshots top-level blocks of `blocks` in document order, keyed by `BLOCK_ID_ATTRIBUTE`: all of
 * them, or only those in `only`, each still with its neighbours in the whole order.
 */
export function snapshotFragment(
  blocks: Y.XmlFragment,
  beforeAcceptMatch?: ProposalMatch,
  only?: ReadonlySet<string>,
): Map<string, FragmentBlockSnapshot> {
  const ordered: { id: string; child: Y.XmlElement }[] = [];
  for (const child of blocks.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    const rawAttr = beforeAcceptMatch
      ? readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE))
      : null;
    if (rawAttr && beforeAcceptMatch?.(rawAttr) && rawAttr.kind === "insert") continue;
    const id = child.getAttribute(BLOCK_ID_ATTRIBUTE);
    if (typeof id !== "string" || id === "") continue;
    ordered.push({ id, child });
  }
  const result = new Map<string, FragmentBlockSnapshot>();
  for (let i = 0; i < ordered.length; i++) {
    const entry = ordered[i];
    if (!entry || (only && !only.has(entry.id))) continue;
    result.set(entry.id, {
      id: entry.id,
      snapshot: snapshotXmlElement(entry.child, beforeAcceptMatch),
      prevBlockId: ordered[i - 1]?.id ?? null,
      nextBlockId: ordered[i + 1]?.id ?? null,
    });
  }
  return result;
}

/** True iff two fragment snapshots have identical block ids, order, and canonical content hashes. */
export function fragmentSnapshotsEqual(
  a: ReadonlyMap<string, FragmentBlockSnapshot> | undefined,
  b: ReadonlyMap<string, FragmentBlockSnapshot> | undefined,
): boolean {
  if (!a || !b || a.size !== b.size) return false;
  for (const [id, left] of a) {
    const right = b.get(id);
    if (!right) return false;
    if (left.prevBlockId !== right.prevBlockId || left.nextBlockId !== right.nextBlockId) {
      return false;
    }
    if (!left.snapshot || !right.snapshot) return false;
    if (snapshotHash(left.snapshot) !== snapshotHash(right.snapshot)) return false;
  }
  return true;
}

/** Computes the exact block-level revert entries between pre-edit and post-edit fragment snapshots. */
export function diffFragmentSnapshots(
  before: ReadonlyMap<string, FragmentBlockSnapshot>,
  after: ReadonlyMap<string, FragmentBlockSnapshot>,
): AppliedBlockRevertEntry[] | undefined {
  const entries: AppliedBlockRevertEntry[] = [];
  for (const [id, afterEntry] of after) {
    const beforeEntry = before.get(id);
    if (!beforeEntry) {
      if (!afterEntry.snapshot) return undefined;
      entries.push({
        id,
        before: null,
        afterHash: snapshotHash(afterEntry.snapshot),
        prevBlockId: null,
        nextBlockId: null,
      });
    } else {
      if (!beforeEntry.snapshot || !afterEntry.snapshot) return undefined;
      // Hashing every Block of a 500-paragraph Note took 11 ms of each landing (#4392).
      if (stableJson(beforeEntry.snapshot) === stableJson(afterEntry.snapshot)) continue;
      const afterHash = snapshotHash(afterEntry.snapshot);
      if (snapshotHash(beforeEntry.snapshot) !== afterHash) {
        entries.push({
          id,
          before: beforeEntry.snapshot,
          afterHash,
          prevBlockId: beforeEntry.prevBlockId,
          nextBlockId: beforeEntry.nextBlockId,
        });
      }
    }
  }
  for (const [id, beforeEntry] of before) {
    if (after.has(id)) continue;
    if (!beforeEntry.snapshot) return undefined;
    entries.push({
      id,
      before: beforeEntry.snapshot,
      afterHash: null,
      prevBlockId: beforeEntry.prevBlockId,
      nextBlockId: beforeEntry.nextBlockId,
    });
  }
  if (entries.length === 0) return undefined;
  if (utf8Over(JSON.stringify(entries), MAX_REVERT_BYTES)) return undefined;
  return entries;
}

function findBlockIndex(blocks: Y.XmlFragment, blockId: string): number {
  const items = blocks.toArray();
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item instanceof Y.XmlElement && item.getAttribute(BLOCK_ID_ATTRIBUTE) === blockId) {
      return i;
    }
  }
  return -1;
}

function deletedInsertIndex(blocks: Y.XmlFragment, entry: AppliedBlockRevertEntry): number {
  if (entry.prevBlockId !== null) {
    const prevIdx = findBlockIndex(blocks, entry.prevBlockId);
    if (prevIdx >= 0) return prevIdx + 1;
  }
  if (entry.nextBlockId !== null) {
    const nextIdx = findBlockIndex(blocks, entry.nextBlockId);
    if (nextIdx >= 0) return nextIdx;
  }
  if (entry.prevBlockId === null && entry.nextBlockId === null && blocks.length === 0) return 0;
  return -1;
}

function anchorsResolvable(
  blocks: Y.XmlFragment,
  entries: readonly AppliedBlockRevertEntry[],
): boolean {
  const deleted = entries.filter((e) => e.afterHash === null && e.before !== null);
  if (deleted.length === 0) return true;
  const present = new Set<string>();
  const removedByRevert = new Set(
    entries.filter((e) => e.afterHash !== null && e.before === null).map((e) => e.id),
  );
  for (const item of blocks.toArray()) {
    if (!(item instanceof Y.XmlElement)) continue;
    const id = item.getAttribute(BLOCK_ID_ATTRIBUTE);
    if (typeof id === "string" && id !== "" && !removedByRevert.has(id)) present.add(id);
  }
  let remaining = deleted;
  while (remaining.length > 0) {
    const nextRemaining: AppliedBlockRevertEntry[] = [];
    let progress = false;
    for (const entry of remaining) {
      const anchored =
        (entry.prevBlockId !== null && present.has(entry.prevBlockId)) ||
        (entry.nextBlockId !== null && present.has(entry.nextBlockId)) ||
        (entry.prevBlockId === null && entry.nextBlockId === null && present.size === 0);
      if (anchored) {
        present.add(entry.id);
        progress = true;
      } else {
        nextRemaining.push(entry);
      }
    }
    if (!progress) return false;
    remaining = nextRemaining;
  }
  return true;
}

/** True iff every block in `entries` still holds what the AI wrote and deleted blocks can be anchored. */
export function canExactRevertBlocks(
  blocks: Y.XmlFragment,
  entries: readonly AppliedBlockRevertEntry[] | undefined,
): boolean {
  if (!entries || entries.length === 0) return false;
  for (const entry of entries) {
    const index = findBlockIndex(blocks, entry.id);
    if (entry.afterHash !== null) {
      if (index < 0) return false;
      const item = blocks.get(index);
      if (!(item instanceof Y.XmlElement)) return false;
      const current = snapshotXmlElement(item);
      if (!current || snapshotHash(current) !== entry.afterHash) return false;
    } else if (index >= 0) {
      return false;
    }
  }
  return anchorsResolvable(blocks, entries);
}

/**
 * Reverts ONLY the blocks in `entries` back to their pre-edit state, leaving every other block
 * in `blocks` untouched. Returns false (changing nothing) if any block or anchor no longer matches.
 */
export function applyExactRevertBlocks(
  blocks: Y.XmlFragment,
  entries: readonly AppliedBlockRevertEntry[] | undefined,
): boolean {
  if (!entries || !canExactRevertBlocks(blocks, entries)) return false;
  for (const entry of entries) {
    if (entry.afterHash === null) continue;
    const index = findBlockIndex(blocks, entry.id);
    if (index < 0) continue;
    blocks.delete(index, 1);
    if (entry.before !== null) {
      const restored = new Y.XmlElement(entry.before.name);
      blocks.insert(index, [restored]);
      populateXmlElement(restored, entry.before);
    }
  }
  let pending = entries.filter((e) => e.afterHash === null && e.before !== null);
  while (pending.length > 0) {
    const nextPending: AppliedBlockRevertEntry[] = [];
    let progress = false;
    for (const entry of pending) {
      const insertAt = deletedInsertIndex(blocks, entry);
      if (insertAt < 0 || entry.before === null) {
        nextPending.push(entry);
        continue;
      }
      const restored = new Y.XmlElement(entry.before.name);
      blocks.insert(insertAt, [restored]);
      populateXmlElement(restored, entry.before);
      progress = true;
    }
    if (!progress) break;
    pending = nextPending;
  }
  return true;
}
