/**
 * Text-level staged Proposal rollback helpers (#4392): removes AI text (marked with
 * `GENERATED_MARK` or created in the staging Yjs clock range) while preserving User typing,
 * pastes, and IME edits inside pending Proposals.
 */
import * as Y from "yjs";
import {
  GENERATED_MARK,
  KEPT_USER_MARK,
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

export const hasKeptUserMark = (attributes: Record<string, unknown> | undefined): boolean =>
  attributes?.[KEPT_USER_MARK] != null;

export const hasProposalWordMark = (attributes: Record<string, unknown> | undefined): boolean =>
  hasGeneratedMark(attributes) || hasKeptUserMark(attributes);

/**
 * Clears `KEPT_USER_MARK` inside an accepted Block so unchanged User words stay theirs, returning
 * how many characters were cleared.
 */
export function clearKeptUser(
  element: Y.XmlElement,
  hasPendingInsertBlock: (child: Y.XmlElement) => boolean,
): number {
  let cleared = 0;
  for (const child of element.toArray()) {
    if (child instanceof Y.XmlText) {
      const edits: { at: number; length: number }[] = [];
      let at = 0;
      for (const run of child.toDelta() as TextRun[]) {
        const length = typeof run.insert === "string" ? run.insert.length : 1;
        const hasPendingInsert = Object.entries(run.attributes ?? {}).some(
          ([key, value]) => value != null && keyedMarkOf(key) === PROPOSAL_INSERT_MARK,
        );
        if (!hasPendingInsert && hasKeptUserMark(run.attributes)) {
          edits.push({ at, length });
          cleared += length;
        }
        at += length;
      }
      for (const edit of edits.reverse()) {
        child.format(edit.at, edit.length, { [KEPT_USER_MARK]: null });
      }
    } else if (child instanceof Y.XmlElement && !hasPendingInsertBlock(child)) {
      cleared += clearKeptUser(child, hasPendingInsertBlock);
    }
  }
  return cleared;
}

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
    const isAi = hasProposalWordMark(run.attributes);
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
      const keptUser = hasKeptUserMark(run.attributes);
      if (keep || usersWords) {
        cleared[key] = null;
        if (keep && mark === PROPOSAL_INSERT_MARK && keptUser) {
          cleared[KEPT_USER_MARK] = null;
        }
      } else gone = true;
      onNote(ref, keep && mark === PROPOSAL_INSERT_MARK && !keptUser ? length : 0);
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
    if (hasProposalWordMark(run.attributes)) {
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
