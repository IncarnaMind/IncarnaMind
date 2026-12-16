import type { Node as ProseMirrorNode, ResolvedPos } from "@tiptap/pm/model";

/**
 * Resolves a node or interior position in `doc`, or returns `null` when `pos` is missing or
 * outside `[0, doc.content.size)` (#1741). Rejects `pos === doc.content.size` because no node,
 * textblock, or in-Note trigger can stand past the closing token of the last block.
 */
export function resolveDocPos(doc: ProseMirrorNode, pos: number | undefined): ResolvedPos | null {
  if (typeof pos !== "number" || !Number.isInteger(pos) || pos < 0 || pos >= doc.content.size) {
    return null;
  }
  return doc.resolve(pos);
}
