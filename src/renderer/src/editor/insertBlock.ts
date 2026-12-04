import type { Editor, JSONContent } from "@tiptap/core";
import { asOneStep } from "./editorUndo";
import { markUndoBoundary } from "./undoBoundaries";

/**
 * Puts a new Block after the one the cursor is in, or in its place if that is
 * an empty paragraph, and returns where it starts. A Block added at the very end
 * gets an empty paragraph after it, to carry on writing in.
 */
export function insertBlock(
  editor: Editor,
  range: { from: number; to: number },
  block: JSONContent,
): number | null {
  let placed: number | null = null;
  asOneStep(editor, () => {
    editor.commands.command(({ tr, state }) => {
      if (range.from < range.to) tr.delete(range.from, range.to);
      const $from = tr.doc.resolve(tr.mapping.map(range.from));
      if ($from.depth === 0) return false;
      const replacesEmptyLine =
        $from.depth === 1 &&
        $from.parent.type.name === "paragraph" &&
        $from.parent.childCount === 0;
      const from = replacesEmptyLine ? $from.before(1) : $from.after(1);
      const to = replacesEmptyLine ? $from.after(1) : from;
      const atEnd = to === tr.doc.content.size;
      const nodes = atEnd ? [block, { type: "paragraph" }] : [block];
      tr.replaceWith(
        from,
        to,
        nodes.map((each) => state.schema.nodeFromJSON(each)),
      );
      markUndoBoundary(tr);
      placed = from;
      return true;
    });
  });
  return placed;
}
