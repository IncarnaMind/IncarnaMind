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
 * Resolves Proposal marks inside `text`. Any non-Word rejected `PROPOSAL_INSERT_MARK` run without
 * `GENERATED_MARK` is User text (typed or composed inside an AI pending insert): on Reject it
 * stays with its Proposal mark cleared (or, for a staged rollback, removes only staged Yjs items
 * and keeps User items with their Proposal marks cleared), while runs carrying `GENERATED_MARK`
 * are removed regardless of Yjs client (#4392).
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
    const isAi = hasGeneratedMark(run.attributes);
    let gone = false;
    for (const [key, value] of Object.entries(run.attributes ?? {})) {
      const mark = keyedMarkOf(key);
      if (mark !== PROPOSAL_INSERT_MARK && mark !== PROPOSAL_DELETE_MARK) continue;
      const ref = readRef(value);
      if (!ref || !wanted(ref)) continue;
      const keep = (mark === PROPOSAL_INSERT_MARK) === (outcome === "accept");
      const isWordChange = ref.id.startsWith(WORD_CHANGE_ID);
      if (keep) {
        cleared[key] = null;
      } else if (outcome === "reject" && mark === PROPOSAL_INSERT_MARK && !isAi && !isWordChange) {
        if (staged) rejectedInsertKeys.push(key);
        else cleared[key] = null;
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
