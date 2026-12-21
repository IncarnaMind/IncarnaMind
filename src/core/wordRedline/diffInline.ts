import type { MarkJSON, NodeJSON } from "../../shared/blockJson";
import { readProposalAttribute, targetHash } from "../../shared/proposals";
import {
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type ProposalRef,
  WORD_CHANGE_ID,
  type WordChangeRequest,
} from "../api";
import { diffSteps, hunksOf, JOINED_CHARS, splitWords } from "../proposals/diff";

export interface ChangeTracker {
  next(delText: string): ProposalRef;
  changes: Map<string, WordChangeRequest>;
}

export function createChangeTracker(date: string): ChangeTracker {
  let seq = 1;
  const changes = new Map<string, WordChangeRequest>();
  return {
    changes,
    next(delText: string): ProposalRef {
      const id = `${WORD_CHANGE_ID}diff:${seq++}`;
      const ref: ProposalRef = { id, request: id, target: targetHash(delText) };
      changes.set(id, { source: "word-change", author: null, date });
      return ref;
    },
  };
}

/**
 * Strips any pre-existing tracked-change proposal marks to each version's accepted state
 * (keeping inserted words/blocks, dropping deleted ones) so version comparison only marks
 * differences between draft 1 and draft 2.
 */
export function normalizeAcceptedNode(node: NodeJSON): NodeJSON | null {
  const blockProp = node.attrs ? readProposalAttribute(node.attrs[PROPOSAL_ATTRIBUTE]) : null;
  if (blockProp?.kind === "delete") return null;
  if (node.type === "text") {
    const marks = node.marks ?? [];
    if (marks.some((mark) => mark.type === PROPOSAL_DELETE_MARK)) return null;
    const cleaned = marks.filter((mark) => mark.type !== PROPOSAL_INSERT_MARK);
    return cleaned.length > 0
      ? { type: "text", text: node.text ?? "", marks: cleaned }
      : { type: "text", text: node.text ?? "" };
  }
  const attrs = node.attrs ? { ...node.attrs } : undefined;
  if (attrs && PROPOSAL_ATTRIBUTE in attrs) delete attrs[PROPOSAL_ATTRIBUTE];
  const content = node.content
    ? node.content.map(normalizeAcceptedNode).filter((child): child is NodeJSON => child !== null)
    : undefined;
  return {
    type: node.type,
    ...(attrs && Object.keys(attrs).length > 0 && { attrs }),
    ...(content && content.length > 0 && { content }),
  };
}

export function plainTextOf(node: NodeJSON): string {
  if (node.type === "text") return node.text ?? "";
  if (node.type === "hardBreak") return "\n";
  if (!node.content) return "";
  return node.content.map(plainTextOf).join("");
}

interface StyledRun {
  from: number;
  to: number;
  marks: readonly MarkJSON[];
}

function styledRunsOf(node: NodeJSON): { text: string; runs: StyledRun[] } {
  let text = "";
  const runs: StyledRun[] = [];
  for (const child of node.content ?? []) {
    if (child.type === "text") {
      const t = child.text ?? "";
      if (t.length === 0) continue;
      const from = text.length;
      text += t;
      runs.push({ from, to: text.length, marks: child.marks ?? [] });
    } else if (child.type === "hardBreak") {
      const from = text.length;
      text += "\n";
      runs.push({ from, to: text.length, marks: [] });
    }
  }
  return { text, runs };
}

function pushText(out: NodeJSON[], text: string, marks: readonly MarkJSON[]): void {
  if (text === "") return;
  const parts = text.split("\n");
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] ?? "";
    if (part !== "") {
      out.push(
        marks.length > 0
          ? { type: "text", text: part, marks: [...marks] }
          : { type: "text", text: part },
      );
    }
    if (i < parts.length - 1) out.push({ type: "hardBreak" });
  }
}

function emitSlice(
  out: NodeJSON[],
  text: string,
  runs: readonly StyledRun[],
  from: number,
  to: number,
  extraMark?: MarkJSON,
): void {
  if (from >= to) return;
  if (runs.length === 0) {
    pushText(out, text.slice(from, to), extraMark ? [extraMark] : []);
    return;
  }
  let cursor = from;
  for (const run of runs) {
    if (run.to <= cursor) continue;
    if (run.from >= to) break;
    const start = Math.max(cursor, run.from);
    const end = Math.min(to, run.to);
    if (start > cursor) {
      pushText(out, text.slice(cursor, start), extraMark ? [extraMark] : []);
    }
    const marks = extraMark ? [...run.marks, extraMark] : run.marks;
    pushText(out, text.slice(start, end), marks);
    cursor = end;
  }
  if (cursor < to) {
    pushText(out, text.slice(cursor, to), extraMark ? [extraMark] : []);
  }
}

function marksAtOffset(runs: readonly StyledRun[], offset: number): readonly MarkJSON[] {
  for (const run of runs) {
    if (offset >= run.from && offset < run.to) return run.marks;
  }
  return runs.at(-1)?.marks ?? [];
}

/**
 * Word-by-word diff between two paired text blocks (`paragraph` or `heading`), projecting draft 2's
 * inline formatting onto unchanged and inserted runs. Returns `right` untouched when text matches.
 */
export function diffTextBlock(left: NodeJSON, right: NodeJSON, tracker: ChangeTracker): NodeJSON {
  const oldText = plainTextOf(left);
  const { text: newText, runs: newRuns } = styledRunsOf(right);
  if (oldText === newText) return right;

  const oldTokens = splitWords(oldText);
  const newTokens = splitWords(newText);
  const steps = diffSteps(oldTokens, newTokens);
  const hunks = hunksOf(steps, (from, to) => {
    const kept = oldTokens.slice(from, to).join("");
    return kept.replace(/\s+/g, "").length <= JOINED_CHARS;
  });
  if (hunks.length === 0) return right;

  const newOffsets: number[] = new Array(newTokens.length + 1);
  newOffsets[0] = 0;
  for (let i = 0; i < newTokens.length; i++) {
    newOffsets[i + 1] = (newOffsets[i] ?? 0) + (newTokens[i]?.length ?? 0);
  }

  const out: NodeJSON[] = [];
  let newTokenAt = 0;
  for (const hunk of hunks) {
    const sameFrom = newOffsets[newTokenAt] ?? 0;
    const sameTo = newOffsets[hunk.newFrom] ?? sameFrom;
    emitSlice(out, newText, newRuns, sameFrom, sameTo);

    const delText = oldTokens.slice(hunk.oldFrom, hunk.oldTo).join("");
    const insFrom = newOffsets[hunk.newFrom] ?? sameTo;
    const insTo = newOffsets[hunk.newTo] ?? insFrom;
    const ref = tracker.next(delText);
    if (delText !== "") {
      const delMark: MarkJSON = { type: PROPOSAL_DELETE_MARK, attrs: { ...ref } };
      const baseMarks = marksAtOffset(newRuns, insFrom);
      pushText(out, delText, [...baseMarks, delMark]);
    }
    if (insTo > insFrom) {
      const insMark: MarkJSON = { type: PROPOSAL_INSERT_MARK, attrs: { ...ref } };
      emitSlice(out, newText, newRuns, insFrom, insTo, insMark);
    }
    newTokenAt = hunk.newTo;
  }
  const tailFrom = newOffsets[newTokenAt] ?? newText.length;
  emitSlice(out, newText, newRuns, tailFrom, newText.length);

  return {
    type: right.type,
    ...(right.attrs && { attrs: { ...right.attrs } }),
    ...(out.length > 0 && { content: out }),
  };
}

/** Marks every text run inside `node` with one inline proposal ref (used for whole cells/rows). */
export function markSubtreeInline(
  node: NodeJSON,
  kind: "insert" | "delete",
  ref: ProposalRef,
): NodeJSON {
  if (node.type === "text") {
    const mark: MarkJSON = {
      type: kind === "insert" ? PROPOSAL_INSERT_MARK : PROPOSAL_DELETE_MARK,
      attrs: { ...ref },
    };
    return { type: "text", text: node.text ?? "", marks: [...(node.marks ?? []), mark] };
  }
  if (node.type === "hardBreak") {
    return {
      type: "hardBreak",
      attrs: { ...(node.attrs ?? {}), [PROPOSAL_ATTRIBUTE]: { ...ref, kind } },
    };
  }
  if (!node.content) return node;
  return {
    ...node,
    content: node.content.map((child) => markSubtreeInline(child, kind, ref)),
  };
}
