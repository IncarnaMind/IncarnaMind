/**
 * Text-level staged Proposal rollback helpers (#4392): removes AI text (marked with
 * `GENERATED_MARK` or created in the staging Yjs clock range) while preserving User typing,
 * pastes, and IME edits inside pending Proposals.
 */
import * as Y from "yjs";
import {
  GENERATED_MARK,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type ProposalRef,
  WORD_CHANGE_ID,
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

const hasGeneratedMark = (attributes: Record<string, unknown> | undefined): boolean =>
  attributes?.[GENERATED_MARK] != null;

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

/**
 * Resolves Proposal marks inside `text`. A Reject removes only the words the AI wrote, which
 * always carry `GENERATED_MARK`: words in an added run without it are the User's, typed or
 * composed there, and stay. Someone's change from a Word file has no AI words and goes whole (#4392).
 */
export function resolveProposalText(
  text: Y.XmlText,
  outcome: "accept" | "reject",
  wanted: (ref: ProposalRef) => boolean,
  readRef: (value: unknown) => ProposalRef | null,
  onNote: (ref: ProposalRef, characters: number) => void,
  onRejected: (request: string) => void,
  narrowed: Set<Y.XmlElement>,
): void {
  const edits: TextEdit[] = [];
  let at = 0;
  for (const run of text.toDelta() as TextRun[]) {
    const length = typeof run.insert === "string" ? run.insert.length : 1;
    const cleared: Record<string, null> = {};
    const isAi = hasGeneratedMark(run.attributes);
    const hasInsert = Object.entries(run.attributes ?? {}).some(
      ([key, value]) => value != null && keyedMarkOf(key) === PROPOSAL_INSERT_MARK,
    );
    let gone = false;
    for (const [key, value] of Object.entries(run.attributes ?? {})) {
      const mark = keyedMarkOf(key);
      if (mark !== PROPOSAL_INSERT_MARK && mark !== PROPOSAL_DELETE_MARK) continue;
      const ref = readRef(value);
      if (!ref || !wanted(ref)) continue;
      const leakedDelete = mark === PROPOSAL_DELETE_MARK && hasInsert;
      const keep = leakedDelete || (mark === PROPOSAL_INSERT_MARK) === (outcome === "accept");
      const usersWords =
        mark === PROPOSAL_INSERT_MARK && !isAi && !ref.id.startsWith(WORD_CHANGE_ID);
      if (keep || usersWords) cleared[key] = null;
      else gone = true;
      onNote(ref, keep && mark === PROPOSAL_INSERT_MARK ? length : 0);
      onRejected(ref.request);
    }
    if (gone || Object.keys(cleared).length > 0) edits.push({ at, length, cleared, gone });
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

/** Collects non-overlapping spans in `text` that carry `GENERATED_MARK` or belong to `ranges`. */
export function collectStagedOrAiSpans(
  text: Y.XmlText,
  ranges: StagedClockRanges,
): { at: number; length: number }[] {
  const spans: { at: number; length: number }[] = [];
  let item: Y.Item | null = text._start;
  let itemStart = 0;
  const advanceTo = (pos: number) => {
    while (item !== null) {
      if (item.deleted || !item.countable) {
        item = item.right;
        continue;
      }
      if (itemStart + item.length > pos) break;
      itemStart += item.length;
      item = item.right;
    }
  };

  let at = 0;
  for (const run of text.toDelta() as TextRun[]) {
    const length = typeof run.insert === "string" ? run.insert.length : 1;
    const runEnd = at + length;
    if (hasGeneratedMark(run.attributes)) {
      spans.push({ at, length });
    } else {
      advanceTo(at);
      let cur = item;
      let curStart = itemStart;
      while (cur !== null && curStart < runEnd) {
        if (cur.deleted || !cur.countable) {
          cur = cur.right;
          continue;
        }
        const curEnd = curStart + cur.length;
        if (curEnd > at && isStagedItem(cur, ranges)) {
          const start = Math.max(curStart, at);
          const end = Math.min(curEnd, runEnd);
          if (end > start) spans.push({ at: start, length: end - start });
        }
        if (curEnd >= runEnd) break;
        curStart = curEnd;
        cur = cur.right;
      }
    }
    at = runEnd;
  }
  return spans;
}

export function pruneStagedText(
  text: Y.XmlText,
  ranges: StagedClockRanges,
  wanted: (ref: ProposalRef) => boolean,
  readRef: (value: unknown) => ProposalRef | null,
): { kept: boolean; deletedAny: boolean } {
  const deletions = collectStagedOrAiSpans(text, ranges);
  for (const range of deletions.reverse()) {
    text.delete(range.at, range.length);
  }
  if (text.length > 0) clearProposalMarks(text, wanted, readRef);
  return { kept: text.length > 0, deletedAny: deletions.length > 0 };
}

/**
 * Starts recording a staged write to `doc`: what it returns, called after the write, gives the
 * clock ranges the write made, which its rollback removes (`resolveProposals`).
 */
export function recordStaging(doc: Y.Doc | null): () => StagedClockRanges | undefined {
  if (!doc) return () => undefined;
  const vectorOf = () => Y.decodeStateVector(Y.encodeStateVector(doc));
  const before = vectorOf();
  return () => diffStateVectors(before, vectorOf());
}

export const isInsertedProposal = (value: unknown): boolean =>
  typeof value === "object" && value !== null && (value as { kind?: unknown }).kind === "insert";

export const CONTAINER_ELEMENTS: ReadonlySet<string> = new Set([
  "paragraph",
  "heading",
  "listItem",
  "taskItem",
  "bulletList",
  "orderedList",
  "taskList",
  "blockquote",
  "codeBlock",
  "table",
  "tableRow",
  "tableCell",
  "tableHeader",
  "hardBreak",
]);

/** List items, the most deeply nested first: each lifts out of its parent before that one does. */
export function deepestFirst(items: Iterable<Y.XmlElement>): Y.XmlElement[] {
  const depth = (element: Y.XmlElement) => {
    let count = 0;
    for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) count++;
    return count;
  };
  return [...items].sort((a, b) => depth(b) - depth(a));
}

export type PendingGeneratedRanges = Map<Y.XmlText, Map<number, { from: number; to: number }[]>>;

/**
 * Records surviving AI-written (`GENERATED_MARK`) clock ranges on pending `proposalInsert` items
 * inside any `Y.XmlText` whose `GENERATED_MARK` opening marker this Undo step is about to delete,
 * so a later AI suggestion that piggybacked on that marker stays rejectable after Undo.
 */
export function snapshotPendingGenerated(
  step: Y.UndoManager["undoStack"][number] | undefined,
  doc: Y.Doc,
): PendingGeneratedRanges {
  const result: PendingGeneratedRanges = new Map();
  if (!step || step.insertions.clients.size === 0) return result;
  const texts = new Set<Y.XmlText>();
  doc.transact((tr) => {
    Y.iterateDeletedStructs(tr, step.insertions, (struct) => {
      if (
        struct instanceof Y.Item &&
        struct.parent instanceof Y.XmlText &&
        struct.content instanceof Y.ContentFormat &&
        struct.content.key === GENERATED_MARK &&
        struct.content.value != null
      ) {
        texts.add(struct.parent);
      }
    });
  });
  for (const text of texts) {
    if (text.doc !== doc || text._item?.deleted) continue;
    const ranges = new Map<number, { from: number; to: number }[]>();
    let generated = false;
    const activeInsert = new Set<string>();
    for (let item = text._start; item !== null; item = item.right) {
      if (item.deleted) continue;
      if (item.content instanceof Y.ContentFormat) {
        if (item.content.key === GENERATED_MARK) generated = item.content.value != null;
        else if (keyedMarkOf(item.content.key) === PROPOSAL_INSERT_MARK) {
          if (item.content.value != null) activeInsert.add(item.content.key);
          else activeInsert.delete(item.content.key);
        }
        continue;
      }
      if (!item.countable || !generated || activeInsert.size === 0) continue;
      const list = ranges.get(item.id.client) ?? [];
      const from = item.id.clock;
      const to = from + item.length;
      const last = list.at(-1);
      if (last && last.to === from) last.to = to;
      else list.push({ from, to });
      ranges.set(item.id.client, list);
    }
    if (ranges.size > 0) result.set(text, ranges);
  }
  return result;
}

/** Re-applies `GENERATED_MARK` to pending `proposalInsert` items that lost it during Undo. */
export function restorePendingGenerated(doc: Y.Doc, before: PendingGeneratedRanges): void {
  const pending: { text: Y.XmlText; at: number; length: number }[] = [];
  for (const [text, ranges] of before) {
    if (text.doc !== doc || text._item?.deleted) continue;
    let generated = false;
    const activeInsert = new Set<string>();
    let pos = 0;
    for (let item = text._start; item !== null; item = item.right) {
      if (item.deleted) continue;
      if (item.content instanceof Y.ContentFormat) {
        if (item.content.key === GENERATED_MARK) generated = item.content.value != null;
        else if (keyedMarkOf(item.content.key) === PROPOSAL_INSERT_MARK) {
          if (item.content.value != null) activeInsert.add(item.content.key);
          else activeInsert.delete(item.content.key);
        }
        continue;
      }
      if (!item.countable) continue;
      const len = item.length;
      if (!generated && activeInsert.size > 0) {
        const list = ranges.get(item.id.client);
        const clock = item.id.clock;
        if (list?.some((span) => clock >= span.from && clock + len <= span.to)) {
          const prev = pending.at(-1);
          if (prev && prev.text === text && prev.at + prev.length === pos) prev.length += len;
          else pending.push({ text, at: pos, length: len });
        }
      }
      pos += len;
    }
  }
  if (pending.length === 0) return;
  doc.transact(() => {
    for (const edit of pending) edit.text.format(edit.at, edit.length, { [GENERATED_MARK]: {} });
  }, "agent");
}
