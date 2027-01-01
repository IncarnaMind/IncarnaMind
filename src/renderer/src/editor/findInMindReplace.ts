import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  FOOTNOTE_NODE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../../core/api";
import { readProposalAttribute } from "../../../shared/proposals";
import { type FindMatch, isSearchable } from "./findInMindMatch";
import { hiddenProposalRanges } from "./proposalRewrites";

const isProposalMark = (name: string) =>
  name === PROPOSAL_INSERT_MARK || name === PROPOSAL_DELETE_MARK;

const isPendingDeleteNode = (node: ProseMirrorNode) =>
  readProposalAttribute(node.attrs[PROPOSAL_ATTRIBUTE])?.kind === "delete";

const isPendingDeleteText = (node: ProseMirrorNode) =>
  node.isText && node.marks.some((mark) => mark.type.name === PROPOSAL_DELETE_MARK);

/** Ranges of every pending deletion in `doc` (struck words and removed Blocks, rows, or cells). */
export function pendingDeleteRanges(doc: ProseMirrorNode): { from: number; to: number }[] {
  const ranges: { from: number; to: number }[] = [];
  doc.descendants((node, pos) => {
    if (isPendingDeleteNode(node)) {
      ranges.push({ from: pos, to: pos + node.nodeSize });
      return false;
    }
    if (isPendingDeleteText(node)) {
      ranges.push({ from: pos, to: pos + node.nodeSize });
      return false;
    }
    return true;
  });
  return ranges;
}

/** Whether `[from, to)` touches a pending Proposal deletion (inline mark or enclosing removed node). */
export function touchesPendingDeletion(doc: ProseMirrorNode, from: number, to: number): boolean {
  if (from < 0 || to < from || to > doc.content.size) return false;
  const $from = doc.resolve(from);
  for (let depth = $from.depth; depth >= 1; depth--) {
    if (isPendingDeleteNode($from.node(depth))) return true;
  }
  if (from === to) {
    return $from.marks().some((mark) => mark.type.name === PROPOSAL_DELETE_MARK);
  }
  let found = false;
  doc.nodesBetween(from, to, (node) => {
    if (found) return false;
    if (isPendingDeleteNode(node) || isPendingDeleteText(node)) {
      found = true;
      return false;
    }
    return true;
  });
  return found;
}

const withoutProposalMarks = (node: ProseMirrorNode) =>
  node.marks.filter((mark) => !isProposalMark(mark.type.name));

/** Whether [from, to) lies purely inside text runs of one searchable container, crossing no inline node. */
function isPureTextSpan(doc: ProseMirrorNode, from: number, to: number): boolean {
  if (from < 0 || to <= from || to > doc.content.size) return false;
  const $from = doc.resolve(from);
  const $to = doc.resolve(to);
  if (!$from.sameParent($to) || !isSearchable($from.parent)) return false;
  const parentStart = $from.start();
  let crossesAtom = false;
  $from.parent.forEach((child, offset) => {
    if (crossesAtom || child.isText) return;
    const childFrom = parentStart + offset;
    const childTo = childFrom + child.nodeSize;
    if (from < childTo && to > childFrom) crossesAtom = true;
  });
  return !crossesAtom;
}

function blockHasProposalMarks(block: ProseMirrorNode): boolean {
  let found = false;
  block.descendants((node) => {
    if (found) return false;
    if (node.marks.some((mark) => isProposalMark(mark.type.name))) {
      found = true;
      return false;
    }
    return true;
  });
  return found;
}

/** Rebuilds a non-Proposal textblock or footnote with `matches` replaced in a single step. */
function rebuildContainer(
  container: ProseMirrorNode,
  containerPos: number,
  matches: readonly FindMatch[],
  replacement: string,
  schema: Editor["state"]["schema"],
): { node: ProseMirrorNode; replaced: number } {
  const content: ProseMirrorNode[] = [];
  let childPos = containerPos + 1;
  let current = 0;
  let replaced = 0;
  container.forEach((child) => {
    const childEnd = childPos + child.nodeSize;
    if (child.type.name === FOOTNOTE_NODE) {
      const inside: FindMatch[] = [];
      while (current < matches.length && (matches[current] as FindMatch).from < childEnd) {
        const match = matches[current] as FindMatch;
        if (match.from >= childPos + 1 && match.to <= childEnd - 1) inside.push(match);
        current++;
      }
      if (inside.length > 0) {
        const rebuilt = rebuildContainer(child, childPos, inside, replacement, schema);
        content.push(rebuilt.node);
        replaced += rebuilt.replaced;
      } else {
        content.push(child);
      }
    } else if (child.isText && child.text) {
      let local = 0;
      while (local < child.text.length) {
        const absolute = childPos + local;
        const match = matches[current];
        if (match && absolute >= match.to) {
          current++;
          continue;
        }
        if (match && absolute >= match.from) {
          if (absolute === match.from) {
            if (replacement !== "") {
              content.push(schema.text(replacement, withoutProposalMarks(child)));
            }
            replaced++;
          }
          local = Math.min(child.text.length, match.to - childPos);
        } else {
          const stop = match
            ? Math.min(child.text.length, match.from - childPos)
            : child.text.length;
          if (stop > local) content.push(schema.text(child.text.slice(local, stop), child.marks));
          local = stop;
        }
      }
    } else {
      content.push(child);
    }
    childPos = childEnd;
  });
  return { node: container.type.create(container.attrs, content, container.marks), replaced };
}

/**
 * Replaces each match as one step of the note's Undo, skipping any match that touches hidden
 * Proposal text. Blocks with Proposals are patched span-by-span so untouched words and pending
 * Proposals stay intact; plain blocks are rebuilt in one step for fast large Replace all.
 */
export function replaceMatches(
  editor: Editor,
  matches: readonly FindMatch[],
  replacement: string,
): number {
  if (matches.length === 0) return 0;
  const { state } = editor;
  const hidden = hiddenProposalRanges(state);
  const ordered = [...matches]
    .filter(
      (match) =>
        isPureTextSpan(state.doc, match.from, match.to) &&
        !hidden.some((h) => match.from < h.to && match.to > h.from) &&
        !touchesPendingDeletion(state.doc, match.from, match.to),
    )
    .sort((a, b) => a.from - b.from || a.to - b.to);
  if (ordered.length === 0) return 0;

  const safe: FindMatch[] = [];
  let lastEnd = -1;
  for (const match of ordered) {
    if (match.from < lastEnd) continue;
    safe.push(match);
    lastEnd = match.to;
  }

  const blocks: { pos: number; node: ProseMirrorNode; matches: FindMatch[] }[] = [];
  let at = 0;
  state.doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const end = pos + node.nodeSize;
    const group: FindMatch[] = [];
    while (at < safe.length && (safe[at] as FindMatch).from < end) {
      const match = safe[at] as FindMatch;
      if (match.from >= pos + 1 && match.to <= end - 1) group.push(match);
      at++;
    }
    if (group.length > 0) blocks.push({ pos, node, matches: group });
    return false;
  });

  const tr = state.tr;
  let replaced = 0;
  for (let index = blocks.length - 1; index >= 0; index--) {
    const block = blocks[index];
    if (!block) continue;
    if (blockHasProposalMarks(block.node)) {
      for (let i = block.matches.length - 1; i >= 0; i--) {
        const match = block.matches[i];
        if (!match) continue;
        if (replacement === "") {
          tr.delete(match.from, match.to);
        } else {
          const atNode = state.doc.nodeAt(match.from);
          const marks = (atNode?.marks ?? state.doc.resolve(match.from).marks()).filter(
            (mark) => !isProposalMark(mark.type.name),
          );
          tr.replaceWith(match.from, match.to, state.schema.text(replacement, marks));
        }
        replaced++;
      }
      continue;
    }
    const rebuilt = rebuildContainer(
      block.node,
      block.pos,
      block.matches,
      replacement,
      state.schema,
    );
    if (rebuilt.replaced > 0) {
      tr.replaceWith(block.pos, block.pos + block.node.nodeSize, rebuilt.node);
      replaced += rebuilt.replaced;
    }
  }
  if (replaced > 0 && tr.docChanged) editor.view.dispatch(tr);
  return replaced;
}
