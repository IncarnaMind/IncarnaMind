/**
 * Exact, block-level Undo snapshots for persisted applied AI changes (#3655).
 * Stored in `MIND_SETTINGS_FIELD` alongside `AppliedChangeRecord` (no content schema change),
 * using Yjs-native XML snapshots so core and renderer share one portable format.
 */
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type ProposalRef,
} from "../core/api";
import { keyedMarkOf } from "./markKeys";
import { readProposalAttribute, readProposalRef } from "./proposals";

export interface XmlTextRunSnapshot {
  text: string;
  marks?: Record<string, unknown>;
}

export interface XmlElementSnapshot {
  name: string;
  attrs: Record<string, unknown>;
  children: (XmlTextRunSnapshot | XmlElementSnapshot)[];
}

export interface AppliedBlockRevertEntry {
  id: string;
  before: XmlElementSnapshot | null;
  after: XmlElementSnapshot | null;
  prevBlockId: string | null;
}

export type ProposalMatch = (ref: ProposalRef) => boolean;

const MAX_REVERT_JSON = 131_072;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Canonicalizes an object's keys recursively so JSON comparisons are order-independent. */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) {
    if (value[key] !== undefined) out[key] = canonicalize(value[key]);
  }
  return out;
}

const stableJson = (value: unknown): string => JSON.stringify(canonicalize(value));

function isXmlTextRunSnapshot(value: unknown): value is XmlTextRunSnapshot {
  if (!isRecord(value) || typeof value.text !== "string") return false;
  if (value.marks !== undefined && !isRecord(value.marks)) return false;
  return true;
}

export function isXmlElementSnapshot(value: unknown): value is XmlElementSnapshot {
  return (
    isRecord(value) &&
    typeof value.name === "string" &&
    value.name !== "" &&
    isRecord(value.attrs) &&
    Array.isArray(value.children) &&
    value.children.every((child) => isXmlTextRunSnapshot(child) || isXmlElementSnapshot(child))
  );
}

export function isAppliedBlockRevertEntry(value: unknown): value is AppliedBlockRevertEntry {
  if (!isRecord(value) || typeof value.id !== "string" || value.id === "") return false;
  if (value.before !== null && !isXmlElementSnapshot(value.before)) return false;
  if (value.after !== null && !isXmlElementSnapshot(value.after)) return false;
  if (value.prevBlockId !== null && (typeof value.prevBlockId !== "string" || !value.prevBlockId)) {
    return false;
  }
  return value.before !== null || value.after !== null;
}

function matchingRef(raw: unknown, match: ProposalMatch | undefined): boolean {
  if (!match) return false;
  const ref = readProposalRef(raw);
  return ref !== null && match(ref);
}

/** Snapshots one `Y.XmlElement`, optionally reversing matching proposal marks to their pre-accept state. */
export function snapshotXmlElement(
  element: Y.XmlElement,
  match?: ProposalMatch,
): XmlElementSnapshot | null {
  const rawAttrs = element.getAttributes();
  const attrs: Record<string, unknown> = {};
  for (const key of Object.keys(rawAttrs).sort()) {
    if (key === PROPOSAL_ATTRIBUTE && match) {
      const attr = readProposalAttribute(rawAttrs[key]);
      if (attr && match(attr)) {
        if (attr.kind === "insert") return null;
        continue;
      }
    }
    const val = rawAttrs[key];
    if (val !== undefined) attrs[key] = canonicalize(val);
  }
  const children: (XmlTextRunSnapshot | XmlElementSnapshot)[] = [];
  for (const child of element.toArray()) {
    if (child instanceof Y.XmlText) {
      const delta: unknown = child.toDelta();
      if (!Array.isArray(delta)) return null;
      for (const op of delta) {
        if (!isRecord(op) || typeof op.insert !== "string") return null;
        const rawMarks = isRecord(op.attributes) ? op.attributes : undefined;
        if (
          rawMarks &&
          Object.entries(rawMarks).some(
            ([key, val]) => keyedMarkOf(key) === PROPOSAL_INSERT_MARK && matchingRef(val, match),
          )
        ) {
          continue;
        }
        let marks: Record<string, unknown> | undefined;
        if (rawMarks) {
          const cleaned: Record<string, unknown> = {};
          for (const key of Object.keys(rawMarks).sort()) {
            if (keyedMarkOf(key) === PROPOSAL_DELETE_MARK && matchingRef(rawMarks[key], match)) {
              continue;
            }
            if (rawMarks[key] !== undefined) cleaned[key] = canonicalize(rawMarks[key]);
          }
          if (Object.keys(cleaned).length > 0) marks = cleaned;
        }
        const prev = children.at(-1);
        if (
          prev &&
          "text" in prev &&
          stableJson(prev.marks ?? null) === stableJson(marks ?? null)
        ) {
          prev.text += op.insert;
        } else {
          children.push(marks ? { text: op.insert, marks } : { text: op.insert });
        }
      }
    } else if (child instanceof Y.XmlElement) {
      const nestedAttr = match
        ? readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE))
        : null;
      if (nestedAttr && match?.(nestedAttr) && nestedAttr.kind === "insert") continue;
      const snap = snapshotXmlElement(child, match);
      if (!snap) return null;
      children.push(snap);
    } else {
      return null;
    }
  }
  return { name: element.nodeName, attrs, children };
}

export interface FragmentBlockSnapshot {
  id: string;
  snapshot: XmlElementSnapshot | null;
  prevBlockId: string | null;
}

/** Snapshots top-level blocks of `blocks` in document order, keyed by `BLOCK_ID_ATTRIBUTE`. */
export function snapshotFragment(
  blocks: Y.XmlFragment,
  beforeAcceptMatch?: ProposalMatch,
): Map<string, FragmentBlockSnapshot> {
  const result = new Map<string, FragmentBlockSnapshot>();
  let prevBlockId: string | null = null;
  for (const child of blocks.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    const rawAttr = beforeAcceptMatch
      ? readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE))
      : null;
    if (rawAttr && beforeAcceptMatch?.(rawAttr) && rawAttr.kind === "insert") {
      continue;
    }
    const id = child.getAttribute(BLOCK_ID_ATTRIBUTE);
    if (typeof id !== "string" || id === "") continue;
    const snap = snapshotXmlElement(child, beforeAcceptMatch);
    result.set(id, { id, snapshot: snap, prevBlockId });
    prevBlockId = id;
  }
  return result;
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
      entries.push({ id, before: null, after: afterEntry.snapshot, prevBlockId: null });
    } else {
      if (!beforeEntry.snapshot || !afterEntry.snapshot) return undefined;
      if (stableJson(beforeEntry.snapshot) !== stableJson(afterEntry.snapshot)) {
        entries.push({
          id,
          before: beforeEntry.snapshot,
          after: afterEntry.snapshot,
          prevBlockId: beforeEntry.prevBlockId,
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
      after: null,
      prevBlockId: beforeEntry.prevBlockId,
    });
  }
  if (entries.length === 0) return undefined;
  if (JSON.stringify(entries).length > MAX_REVERT_JSON) return undefined;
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

function transitionMarks(
  prev: Record<string, unknown> | undefined,
  next: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!prev && !next) return undefined;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(prev ?? {})) out[key] = null;
  for (const [key, val] of Object.entries(next ?? {})) out[key] = val;
  return Object.keys(out).length > 0 ? out : undefined;
}

function populateXmlElement(target: Y.XmlElement, snap: XmlElementSnapshot): void {
  for (const [key, value] of Object.entries(snap.attrs)) {
    target.setAttribute(key, value as string);
  }
  let textNode: Y.XmlText | null = null;
  let prevMarks: Record<string, unknown> | undefined;
  for (const child of snap.children) {
    if ("text" in child) {
      if (!textNode) {
        textNode = new Y.XmlText();
        target.insert(target.length, [textNode]);
        prevMarks = undefined;
      }
      textNode.insert(textNode.length, child.text, transitionMarks(prevMarks, child.marks));
      prevMarks = child.marks;
    } else {
      textNode = null;
      prevMarks = undefined;
      const el = new Y.XmlElement(child.name);
      target.insert(target.length, [el]);
      populateXmlElement(el, child);
    }
  }
}

/** True iff every block in `entries` still holds exactly what the AI change left behind. */
export function canExactRevertBlocks(
  blocks: Y.XmlFragment,
  entries: readonly AppliedBlockRevertEntry[] | undefined,
): boolean {
  if (!entries || entries.length === 0) return false;
  for (const entry of entries) {
    const index = findBlockIndex(blocks, entry.id);
    if (entry.after !== null) {
      if (index < 0) return false;
      const item = blocks.get(index);
      if (!(item instanceof Y.XmlElement)) return false;
      const current = snapshotXmlElement(item);
      if (!current || stableJson(current) !== stableJson(entry.after)) return false;
    } else if (index >= 0) {
      return false;
    }
  }
  return true;
}

/**
 * Reverts ONLY the blocks in `entries` back to their pre-edit state, leaving every other block
 * in `blocks` untouched. Returns false (changing nothing) if any changed block was edited since.
 */
export function applyExactRevertBlocks(
  blocks: Y.XmlFragment,
  entries: readonly AppliedBlockRevertEntry[] | undefined,
): boolean {
  if (!entries || !canExactRevertBlocks(blocks, entries)) return false;
  for (const entry of entries) {
    if (entry.after === null) continue;
    const index = findBlockIndex(blocks, entry.id);
    if (index < 0) continue;
    blocks.delete(index, 1);
    if (entry.before !== null) {
      const restored = new Y.XmlElement(entry.before.name);
      blocks.insert(index, [restored]);
      populateXmlElement(restored, entry.before);
    }
  }
  for (const entry of entries) {
    if (entry.after !== null || entry.before === null) continue;
    const prevIdx = entry.prevBlockId === null ? -1 : findBlockIndex(blocks, entry.prevBlockId);
    const insertAt = entry.prevBlockId === null ? 0 : prevIdx >= 0 ? prevIdx + 1 : blocks.length;
    const restored = new Y.XmlElement(entry.before.name);
    blocks.insert(insertAt, [restored]);
    populateXmlElement(restored, entry.before);
  }
  return true;
}
