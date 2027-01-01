/**
 * Pure geometry and range collection for hidden Proposal stretches: collapsed `.change-rewritten`
 * originals, `.change-hidden` removed blocks, and `.proposal-applying` struck words.
 */
import type { Node as ProseMirrorNode, Slice } from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { Transform } from "@tiptap/pm/transform";
import {
  NOTE_TAB_NODE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  type ProposalAttribute,
} from "../../../core/api";
import { readProposalAttribute, readProposalRef } from "../../../shared/proposals";
import { type ChangedBlock, originalShown, type RewrittenSection } from "./changeOriginals";
import { type PendingProposal, proposalsIn } from "./proposalReview";

export interface HiddenProposalRange {
  readonly from: number;
  readonly to: number;
  readonly kind: "inline" | "block";
}

export type DeleteUnit = "char" | "word" | "line";

export interface TextblockRef {
  readonly pos: number;
  readonly start: number;
  readonly end: number;
  readonly node: ProseMirrorNode;
  readonly listItemPos: number | null;
}

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const WORDS = new Intl.Segmenter(undefined, { granularity: "word" });

const isInlineDelete = (node: ProseMirrorNode, request?: string): boolean => {
  for (const mark of node.marks) {
    if (
      mark.type.name === PROPOSAL_DELETE_MARK &&
      (!request || readProposalRef(mark.attrs)?.request === request)
    ) {
      return true;
    }
  }
  const attr = readProposalAttribute(node.attrs[PROPOSAL_ATTRIBUTE]);
  return attr?.kind === "delete" && (!request || attr.request === request);
};

function pushInlineDeletes(
  node: ProseMirrorNode,
  start: number,
  out: HiddenProposalRange[],
  request?: string,
): void {
  let from: number | null = null;
  let to = start;
  node.forEach((child, offset) => {
    const pos = start + offset;
    if (isInlineDelete(child, request)) {
      from ??= pos;
      to = pos + child.nodeSize;
    } else if (from !== null) {
      out.push({ from, to, kind: "inline" });
      from = null;
    }
  });
  if (from !== null) out.push({ from, to, kind: "inline" });
}

/** Collects hidden stretches from the same `ProposalRewrites` inputs that draw decorations. */
export function collectHiddenProposalRanges(
  doc: ProseMirrorNode,
  blocks: readonly ChangedBlock[],
  sections: readonly RewrittenSection[],
  shown: ReadonlySet<string>,
  applying: ReadonlySet<string>,
  proposals: readonly PendingProposal[] = proposalsIn(doc),
): readonly HiddenProposalRange[] {
  const out: HiddenProposalRange[] = [];
  for (const block of blocks) {
    const node = doc.nodeAt(block.pos);
    if (!node) continue;
    const { inSection, shown: open } = originalShown(block, sections, shown);
    if (block.how === "rewritten" && !open && node.isTextblock) {
      pushInlineDeletes(node, block.pos + 1, out);
    } else if (block.how === "removed" && inSection && !open) {
      out.push({ from: block.pos, to: block.pos + node.nodeSize, kind: "block" });
    }
  }
  const seenApplying = new Set<string>();
  for (const proposal of proposals) {
    if (!applying.has(proposal.request)) continue;
    if (proposal.block === "delete") {
      for (const r of proposal.ranges) {
        if (r.node === "delete") out.push({ from: r.from, to: r.to, kind: "block" });
      }
      continue;
    }
    doc.nodesBetween(proposal.from, proposal.to, (node, pos) => {
      if (!node.isTextblock) return true;
      const key = `${proposal.request}:${pos}`;
      if (!seenApplying.has(key)) {
        seenApplying.add(key);
        pushInlineDeletes(node, pos + 1, out, proposal.request);
      }
      return false;
    });
  }
  out.sort((a, b) => a.from - b.from || a.to - b.to);
  const merged: HiddenProposalRange[] = [];
  for (const next of out) {
    if (next.to <= next.from) continue;
    const prev = merged.at(-1);
    if (prev && prev.kind === next.kind && next.from <= prev.to) {
      merged[merged.length - 1] = {
        from: prev.from,
        to: Math.max(prev.to, next.to),
        kind: prev.kind,
      };
    } else {
      merged.push(next);
    }
  }
  return merged;
}

export const inlineIn = (hidden: readonly HiddenProposalRange[], from: number, to: number) =>
  hidden.filter((h) => h.kind === "inline" && h.from >= from && h.to <= to);

export const inHiddenBlock = (hidden: readonly HiddenProposalRange[], pos: number) =>
  hidden.some((h) => h.kind === "block" && pos >= h.from && pos < h.to);

export const blockProposalAt = (doc: ProseMirrorNode, pos: number): ProposalAttribute | null => {
  const $pos = doc.resolve(pos);
  for (let d = $pos.depth; d >= 1; d--) {
    const attr = readProposalAttribute($pos.node(d).attrs[PROPOSAL_ATTRIBUTE]);
    if (attr) return attr;
  }
  return null;
};

export function textblockAt(doc: ProseMirrorNode, pos: number): TextblockRef | null {
  const $pos = doc.resolve(pos);
  if (!$pos.parent.isTextblock || $pos.depth === 0) return null;
  const up = $pos.depth >= 2 ? $pos.node($pos.depth - 1) : null;
  const inItem =
    up !== null &&
    (up.type.name === "listItem" || up.type.name === "taskItem") &&
    up.childCount === 1;
  return {
    pos: $pos.before(),
    start: $pos.start(),
    end: $pos.end(),
    node: $pos.parent,
    listItemPos: inItem ? $pos.before($pos.depth - 1) : null,
  };
}

export function visibleMap(block: TextblockRef, inline: readonly HiddenProposalRange[]) {
  let text = "";
  const starts: number[] = [];
  const ends: number[] = [];
  block.node.forEach((child, offset) => {
    const from = block.start + offset;
    const to = from + child.nodeSize;
    if (inline.some((h) => from >= h.from && to <= h.to)) return;
    if (!child.isText) {
      text += child.type.name === "hardBreak" ? "\n" : "\ufffc";
      starts.push(from);
      ends.push(to);
    } else {
      const value = child.text ?? "";
      for (let i = 0; i < value.length; i++) {
        text += value[i];
        starts.push(from + i);
        ends.push(from + i + 1);
      }
    }
  });
  const indexAt = (docPos: number): number => {
    for (let i = 0; i < starts.length; i++) {
      if (docPos <= (starts[i] ?? 0)) return i;
    }
    return starts.length;
  };
  return { text, starts, ends, indexAt };
}

export function deleteVisibleBetween(
  tr: Transaction,
  from: number,
  to: number,
  inline: readonly HiddenProposalRange[],
): boolean {
  const spans: [number, number][] = [];
  let cursor = from;
  for (const h of inline) {
    if (h.to <= cursor) continue;
    if (h.from >= to) break;
    if (h.from > cursor) spans.push([cursor, Math.min(h.from, to)]);
    cursor = Math.max(cursor, h.to);
  }
  if (cursor < to) spans.push([cursor, to]);
  if (spans.length === 0) return false;
  for (const [a, b] of spans.reverse()) tr.delete(a, b);
  return true;
}

export function adjacentVisible(
  doc: ProseMirrorNode,
  cur: TextblockRef,
  hidden: readonly HiddenProposalRange[],
  dir: -1 | 1,
): { sibling: TextblockRef | null; crossedHiddenBlock: boolean } {
  const $cur = doc.resolve(cur.start);
  const depth = cur.listItemPos !== null ? $cur.depth - 2 : $cur.depth - 1;
  const container = $cur.node(depth);
  const base = depth === 0 ? 0 : $cur.start(depth);
  let crossedHiddenBlock = false;
  for (let idx = $cur.index(depth) + dir; idx >= 0 && idx < container.childCount; idx += dir) {
    let pos = base;
    for (let k = 0; k < idx; k++) pos += container.child(k).nodeSize;
    const child = container.child(idx);
    if (inHiddenBlock(hidden, pos)) {
      crossedHiddenBlock = true;
      continue;
    }
    if (child.type.name === NOTE_TAB_NODE) return { sibling: null, crossedHiddenBlock };
    if (cur.listItemPos !== null) {
      if (child.type.name !== "listItem" && child.type.name !== "taskItem") {
        return { sibling: null, crossedHiddenBlock };
      }
      const inner = dir === 1 ? child.firstChild : child.lastChild;
      if (!inner?.isTextblock) return { sibling: null, crossedHiddenBlock };
      const innerStart = dir === 1 ? pos + 2 : pos + child.nodeSize - inner.nodeSize;
      return { sibling: textblockAt(doc, innerStart), crossedHiddenBlock };
    }
    return { sibling: child.isTextblock ? textblockAt(doc, pos + 1) : null, crossedHiddenBlock };
  }
  return { sibling: null, crossedHiddenBlock };
}

export function visibleDeleteRange(
  text: string,
  visIdx: number,
  dir: -1 | 1,
  unit: DeleteUnit,
): [number, number] {
  if (unit === "line") {
    if (dir === -1) {
      const br = text.lastIndexOf("\n", visIdx - 1);
      return [br >= 0 ? br + 1 : 0, visIdx];
    }
    const br = text.indexOf("\n", visIdx);
    return [visIdx, br >= 0 ? br : text.length];
  }
  if (unit === "word") {
    const segs = [...WORDS.segment(text)];
    if (dir === -1) {
      let start = 0;
      for (const s of segs) if (s.index < visIdx && s.isWordLike) start = s.index;
      return [start, visIdx];
    }
    let end = text.length;
    for (const s of segs) {
      if (s.index + s.segment.length > visIdx && s.isWordLike) {
        end = s.index + s.segment.length;
        break;
      }
    }
    return [visIdx, end];
  }
  const segs = [...GRAPHEMES.segment(text)];
  if (dir === -1) {
    const prev = segs.findLast((s) => s.index < visIdx);
    return [prev ? prev.index : Math.max(0, visIdx - 1), visIdx];
  }
  const next = segs.find((s) => s.index + s.segment.length > visIdx);
  return [visIdx, next ? next.index + next.segment.length : Math.min(text.length, visIdx + 1)];
}

/** Strips hidden Proposal stretches from a copied selection slice while keeping visible formatting and nodes. */
export function stripHiddenFromSelection(
  state: EditorState,
  slice: Slice,
  hidden: readonly HiddenProposalRange[],
): Slice {
  const { selection } = state;
  if (hidden.length === 0 || selection.empty || !slice.eq(selection.content())) return slice;
  const overlapping = hidden.filter((h) => h.from < selection.to && h.to > selection.from);
  if (overlapping.length === 0) return slice;
  const tr = new Transform(state.doc);
  for (let i = overlapping.length - 1; i >= 0; i--) {
    const h = overlapping[i];
    if (!h) continue;
    if (h.kind === "block") {
      if (h.from >= selection.from && h.to <= selection.to) tr.delete(h.from, h.to);
    } else {
      const a = Math.max(h.from, selection.from);
      const b = Math.min(h.to, selection.to);
      if (b > a) tr.delete(a, b);
    }
  }
  const from = tr.mapping.map(selection.from, 1);
  const to = tr.mapping.map(selection.to, -1);
  return tr.doc.slice(from, Math.max(from, to), true);
}
