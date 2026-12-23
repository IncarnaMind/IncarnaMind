import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { INLINE_NODE } from "../../shared/sentences";

const wordsAt = (doc: ProseMirrorNode, from: number, to: number) => {
  let words = "";
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.isText) words += (node.text ?? "").slice(Math.max(from, pos) - pos, to - pos);
    else if (node.isInline) {
      words += node.type.name === "hardBreak" ? "\n" : INLINE_NODE;
      return false;
    }
    return true;
  });
  return words;
};

/** What goes with a sentence cut whole: the space that kept it from its neighbour, or its paragraph when it is all of it. */
export function cutRange(
  doc: ProseMirrorNode,
  { from, to }: { from: number; to: number },
): { from: number; to: number; whole: boolean } {
  const $from = doc.resolve(from);
  const [start, end] = [$from.start(), $from.end()];
  const spaces = (pattern: RegExp, first: number, last: number) =>
    pattern.exec(wordsAt(doc, first, last))?.[0].length ?? 0;
  const lead = from - spaces(/\s*$/u, start, from);
  const trail = to + spaces(/^\s*/u, to, end);
  if (trail < end) return { from, to: trail, whole: false };
  return { from: lead, to: trail, whole: lead === start };
}
