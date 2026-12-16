/**
 * Item-level rollback of staged Proposals (#4392): removes only the Yjs items written by the
 * staging transaction (identified by their `(client, clock)` range), preserving anything the User
 * typed or inserted inside a pending Proposal block or inline insertion while clearing its
 * Proposal attributes and marks.
 */
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type ProposalAttribute,
  type ProposalRef,
} from "../core/api";
import { keyedMarkOf } from "./markKeys";

/** Per-client Yjs clock half-open intervals `[from, to)` created by one staging write. */
export type StagedClockRanges = ReadonlyMap<number, { readonly from: number; readonly to: number }>;

interface TextRun {
  insert: unknown;
  attributes?: Record<string, unknown>;
}

interface TextEdit {
  at: number;
  length: number;
  cleared: Record<string, null>;
  gone: boolean;
}

const LIST_ITEMS: ReadonlySet<string> = new Set(["listItem", "taskItem"]);

/** Computes the Yjs `(client, [from, to))` ranges added between two state vectors. */
export function diffStateVectors(
  before: ReadonlyMap<number, number>,
  after: ReadonlyMap<number, number>,
): StagedClockRanges {
  const ranges = new Map<number, { from: number; to: number }>();
  for (const [client, to] of after) {
    const from = before.get(client) ?? 0;
    if (to > from) ranges.set(client, { from, to });
  }
  return ranges;
}

/** Whether a Yjs `Item` was created inside the staging transaction's clock ranges. */
export function isStagedItem(item: Y.Item | null, ranges: StagedClockRanges): boolean {
  if (!item) return false;
  const range = ranges.get(item.id.client);
  return range !== undefined && item.id.clock >= range.from && item.id.clock < range.to;
}

function splitStagedInsertRun(
  text: Y.XmlText,
  runStart: number,
  runLength: number,
  clearedBase: Record<string, null>,
  rejectedInsertKeys: readonly string[],
  ranges: StagedClockRanges,
): TextEdit[] {
  const runEnd = runStart + runLength;
  const clearedForKept: Record<string, null> = { ...clearedBase };
  for (const key of rejectedInsertKeys) clearedForKept[key] = null;

  const edits: TextEdit[] = [];
  let offset = 0;
  for (let item = text._start; item !== null; item = item.right) {
    if (item.deleted || !item.countable) continue;
    const itemStart = offset;
    const itemEnd = offset + item.length;
    offset = itemEnd;
    if (itemEnd <= runStart) continue;
    if (itemStart >= runEnd) break;
    const start = Math.max(itemStart, runStart);
    const end = Math.min(itemEnd, runEnd);
    const length = end - start;
    if (length <= 0) continue;
    if (isStagedItem(item, ranges)) {
      edits.push({ at: start, length, cleared: {}, gone: true });
    } else {
      edits.push({ at: start, length, cleared: clearedForKept, gone: false });
    }
  }
  return edits;
}

/**
 * Resolves Proposal marks inside `text`. When rolling back a staged Proposal (`staged` given),
 * rejected `PROPOSAL_INSERT_MARK` runs delete only staged Yjs items and clear the mark from any
 * items the User typed or inserted inside the pending range (#4392).
 */
export function resolveProposalText(
  text: Y.XmlText,
  outcome: "accept" | "reject",
  wanted: (ref: ProposalRef) => boolean,
  readRef: (value: unknown) => ProposalRef | null,
  staged: StagedClockRanges | undefined,
  onNote: (ref: ProposalRef, characters: number) => void,
  onRejected: (request: string) => void,
  narrowed: Set<Y.XmlElement>,
): void {
  const edits: TextEdit[] = [];
  let at = 0;
  for (const run of text.toDelta() as TextRun[]) {
    const length = typeof run.insert === "string" ? run.insert.length : 1;
    const cleared: Record<string, null> = {};
    const rejectedInsertKeys: string[] = [];
    let gone = false;
    for (const [key, value] of Object.entries(run.attributes ?? {})) {
      const mark = keyedMarkOf(key);
      if (mark !== PROPOSAL_INSERT_MARK && mark !== PROPOSAL_DELETE_MARK) continue;
      const ref = readRef(value);
      if (!ref || !wanted(ref)) continue;
      const keep = (mark === PROPOSAL_INSERT_MARK) === (outcome === "accept");
      if (keep) {
        cleared[key] = null;
      } else if (outcome === "reject" && mark === PROPOSAL_INSERT_MARK && staged) {
        rejectedInsertKeys.push(key);
      } else {
        gone = true;
      }
      onNote(ref, keep && mark === PROPOSAL_INSERT_MARK ? length : 0);
      onRejected(ref.request);
    }
    if (rejectedInsertKeys.length > 0 && staged && !gone) {
      edits.push(...splitStagedInsertRun(text, at, length, cleared, rejectedInsertKeys, staged));
    } else if (gone || Object.keys(cleared).length > 0) {
      edits.push({ at, length, cleared, gone });
    }
    at += length;
  }
  if (edits.some((edit) => edit.gone) && text.parent instanceof Y.XmlElement) {
    narrowed.add(text.parent);
  }
  for (const edit of edits.reverse()) {
    if (edit.gone) text.delete(edit.at, edit.length);
    else text.format(edit.at, edit.length, edit.cleared);
  }
}

function clearProposalMarks(
  text: Y.XmlText,
  wanted: (ref: ProposalRef) => boolean,
  readRef: (value: unknown) => ProposalRef | null,
): void {
  const edits: { at: number; length: number; cleared: Record<string, null> }[] = [];
  let at = 0;
  for (const run of text.toDelta() as TextRun[]) {
    const length = typeof run.insert === "string" ? run.insert.length : 1;
    const cleared: Record<string, null> = {};
    for (const [key, value] of Object.entries(run.attributes ?? {})) {
      const mark = keyedMarkOf(key);
      if (mark !== PROPOSAL_INSERT_MARK && mark !== PROPOSAL_DELETE_MARK) continue;
      const ref = readRef(value);
      if (ref && wanted(ref)) cleared[key] = null;
    }
    if (Object.keys(cleared).length > 0) edits.push({ at, length, cleared });
    at += length;
  }
  for (const edit of edits.reverse()) {
    text.format(edit.at, edit.length, edit.cleared);
  }
}

function pruneStagedText(
  text: Y.XmlText,
  ranges: StagedClockRanges,
  wanted: (ref: ProposalRef) => boolean,
  readRef: (value: unknown) => ProposalRef | null,
): { kept: boolean; deletedAny: boolean } {
  const deletions: { at: number; length: number }[] = [];
  let offset = 0;
  for (let item = text._start; item !== null; item = item.right) {
    if (item.deleted || !item.countable) continue;
    if (isStagedItem(item, ranges)) {
      deletions.push({ at: offset, length: item.length });
    }
    offset += item.length;
  }
  for (const range of deletions.reverse()) {
    text.delete(range.at, range.length);
  }
  if (text.length > 0) clearProposalMarks(text, wanted, readRef);
  return { kept: text.length > 0, deletedAny: deletions.length > 0 };
}

function hasNonStagedContent(node: Y.XmlElement | Y.XmlText, ranges: StagedClockRanges): boolean {
  if (node instanceof Y.XmlText) {
    for (let item = node._start; item !== null; item = item.right) {
      if (!item.deleted && item.countable && !isStagedItem(item, ranges)) return true;
    }
    return false;
  }
  if (!isStagedItem(node._item, ranges)) return true;
  for (const child of node.toArray()) {
    if (child instanceof Y.XmlElement || child instanceof Y.XmlText) {
      if (hasNonStagedContent(child, ranges)) return true;
    }
  }
  return false;
}

function pruneStagedTable(
  table: Y.XmlElement,
  ranges: StagedClockRanges,
  wanted: (ref: ProposalRef) => boolean,
  readRef: (value: unknown) => ProposalRef | null,
  narrowed: Set<Y.XmlElement>,
  items: Set<Y.XmlElement>,
): boolean {
  if (!hasNonStagedContent(table, ranges)) return false;
  const rows = table.toArray();
  for (let r = rows.length - 1; r >= 0; r--) {
    const row = rows[r];
    if (!(row instanceof Y.XmlElement)) continue;
    if (!hasNonStagedContent(row, ranges)) {
      table.delete(r, 1);
      continue;
    }
    row.removeAttribute(PROPOSAL_ATTRIBUTE);
    for (const cell of row.toArray()) {
      if (!(cell instanceof Y.XmlElement)) continue;
      cell.removeAttribute(PROPOSAL_ATTRIBUTE);
      const cellChildren = cell.toArray();
      for (let c = cellChildren.length - 1; c >= 0; c--) {
        const part = cellChildren[c];
        if (part instanceof Y.XmlElement) {
          if (!pruneStagedElement(part, ranges, wanted, readRef, narrowed, items)) {
            cell.delete(c, 1);
          }
        } else if (part instanceof Y.XmlText) {
          const res = pruneStagedText(part, ranges, wanted, readRef);
          if (!res.kept && isStagedItem(part._item, ranges)) cell.delete(c, 1);
        }
      }
      // Keep ProseMirror tableCell schema valid (`block+`) for rows preserved because another cell has User edits.
      if (cell.length === 0) cell.insert(0, [new Y.XmlElement("paragraph")]);
    }
  }
  if (table.length === 0) return false;
  table.removeAttribute(PROPOSAL_ATTRIBUTE);
  return true;
}

function pruneStagedElement(
  element: Y.XmlElement,
  ranges: StagedClockRanges,
  wanted: (ref: ProposalRef) => boolean,
  readRef: (value: unknown) => ProposalRef | null,
  narrowed: Set<Y.XmlElement>,
  items: Set<Y.XmlElement>,
): boolean {
  if (element.nodeName === "table") {
    return pruneStagedTable(element, ranges, wanted, readRef, narrowed, items);
  }
  let hasUserContent = false;
  const children = element.toArray();
  for (let index = children.length - 1; index >= 0; index--) {
    const child = children[index];
    if (child instanceof Y.XmlText) {
      const res = pruneStagedText(child, ranges, wanted, readRef);
      if (res.deletedAny) narrowed.add(element);
      if (res.kept) hasUserContent = true;
      continue;
    }
    if (!(child instanceof Y.XmlElement)) continue;
    const kept = pruneStagedElement(child, ranges, wanted, readRef, narrowed, items);
    if (!kept) {
      element.delete(index, 1);
      narrowed.add(element);
      if (LIST_ITEMS.has(element.nodeName)) items.add(element);
    } else {
      hasUserContent = true;
    }
  }
  if (hasUserContent || !isStagedItem(element._item, ranges)) {
    element.removeAttribute(PROPOSAL_ATTRIBUTE);
    return true;
  }
  return false;
}

/**
 * Handles rejecting an element whose Proposal has `keep === false`. When `staged` is provided and
 * the element is a rejected `insert`, only staged Yjs items inside it are removed so User typing
 * inside a pending block survives rollback without leaving pending Proposal attributes (#4392).
 */
export function removeRejectedElement(opts: {
  parent: Y.XmlFragment | Y.XmlElement;
  index: number;
  child: Y.XmlElement;
  blocks: Y.XmlFragment;
  attribute: ProposalAttribute;
  outcome: "accept" | "reject";
  staged: StagedClockRanges | undefined;
  wanted: (ref: ProposalRef) => boolean;
  readRef: (value: unknown) => ProposalRef | null;
  revisedIds: (request: string) => ReadonlySet<string>;
  answerOf: (element: Y.XmlElement) => string | null;
  removedAt: Map<string, number>;
  removedFrom: Map<string, string | null>;
  narrowed: Set<Y.XmlElement>;
  items: Set<Y.XmlElement>;
}): void {
  const { parent, index, child, blocks, attribute, staged, narrowed, items } = opts;
  if (opts.outcome === "reject" && attribute.kind === "insert" && staged) {
    const kept = pruneStagedElement(child, staged, opts.wanted, opts.readRef, narrowed, items);
    if (kept) {
      if (parent === blocks) {
        const currentId = child.getAttribute(BLOCK_ID_ATTRIBUTE);
        if (typeof currentId === "string" && opts.revisedIds(attribute.request).has(currentId)) {
          // Give the preserved User-typed block a fresh id so restoreRevised can put back the original block.
          child.setAttribute(BLOCK_ID_ATTRIBUTE, globalThis.crypto.randomUUID());
          opts.removedAt.set(attribute.request, index);
          opts.removedFrom.set(attribute.request, opts.answerOf(child));
        }
      }
      return;
    }
  }
  if (parent === blocks) {
    opts.removedAt.set(attribute.request, index);
    opts.removedFrom.set(attribute.request, opts.answerOf(child));
  }
  parent.delete(index, 1);
  if (parent instanceof Y.XmlElement) narrowed.add(parent);
  if (parent instanceof Y.XmlElement && LIST_ITEMS.has(parent.nodeName)) items.add(parent);
}
