import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { type FindMatch, isSearchable } from "./findInMindMatch";
import { hiddenProposalRanges } from "./proposalRewrites";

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

/**
 * Replaces each match in place as one step of the note's Undo, writing only the matched spans so
 * untouched words and pending Proposals in the same paragraph stay intact, and skipping any match
 * that touches hidden Proposal text. Returns how many were replaced.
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
        !hidden.some((h) => match.from < h.to && match.to > h.from),
    )
    .sort((a, b) => a.from - b.from || a.to - b.to);
  if (ordered.length === 0) return 0;

  const nonOverlapping: FindMatch[] = [];
  let lastEnd = -1;
  for (const match of ordered) {
    if (match.from < lastEnd) continue;
    nonOverlapping.push(match);
    lastEnd = match.to;
  }

  const tr = state.tr;
  for (let index = nonOverlapping.length - 1; index >= 0; index--) {
    const match = nonOverlapping[index];
    if (!match) continue;
    if (replacement === "") {
      tr.delete(match.from, match.to);
    } else {
      const marks = state.doc.nodeAt(match.from)?.marks ?? state.doc.resolve(match.from).marks();
      tr.replaceWith(match.from, match.to, state.schema.text(replacement, marks));
    }
  }
  if (tr.docChanged) editor.view.dispatch(tr);
  return nonOverlapping.length;
}
