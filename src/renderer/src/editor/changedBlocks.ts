import type { Node as ProseMirrorNode } from "@tiptap/pm/model";

/**
 * Where each text block an edit changed starts, with every other node of the document the very
 * node it was, or null when more changed: a block added, removed or moved, or a node that isn't a
 * text block changed. A check landing, which leaves the words as they were, changes only the
 * blocks of its sentences.
 */
export function textBlocksChanged(
  before: ProseMirrorNode,
  after: ProseMirrorNode,
): number[] | null {
  const changed: number[] = [];
  const walk = (was: ProseMirrorNode, now: ProseMirrorNode, start: number): boolean => {
    if (was.childCount !== now.childCount) return false;
    let at = start;
    for (let index = 0; index < now.childCount; index++) {
      const a = was.child(index);
      const b = now.child(index);
      if (a !== b) {
        if (a.isTextblock && b.isTextblock) {
          if (!a.eq(b)) changed.push(at);
        } else if (b.isLeaf || !a.sameMarkup(b) || !walk(a, b, at + 1)) return false;
      }
      at += b.nodeSize;
    }
    return true;
  };
  return walk(before, after, 0) ? changed : null;
}
