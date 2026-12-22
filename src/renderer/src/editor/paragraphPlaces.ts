import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { INLINE_NODE } from "../../../shared/sentences";
import { changeOf } from "../../../shared/wordChanges";

/** A paragraph's text as checks read it, and where it is in the document. */
export interface ParagraphPlaces {
  /** An inline node that isn't text is one U+FFFC, a line break "\n". */
  text: string;
  /** Where each character of `text` starts in the document, and where it ends: a footnote takes more room than its one character. */
  starts: number[];
  ends: number[];
  /** The inline nodes that aren't text, each at its character of `text` and its position. */
  inline: { node: ProseMirrorNode; at: number; pos: number }[];
}

export type Skip = (child: ProseMirrorNode, start: number) => boolean;

/** A paragraph (`block`, at `pos` in the document) read as checks read it, leaving out the children `skip` says. */
export function paragraphPlaces(
  block: ProseMirrorNode,
  pos: number,
  skip: Skip = () => false,
): ParagraphPlaces {
  const places: ParagraphPlaces = { text: "", starts: [], ends: [], inline: [] };
  block.forEach((child, offset) => {
    const start = pos + 1 + offset;
    if (skip(child, start)) return;
    if (child.isText) {
      const words = child.text ?? "";
      for (let index = 0; index < words.length; index++) {
        places.starts.push(start + index);
        places.ends.push(start + index + 1);
      }
      places.text += words;
      return;
    }
    places.inline.push({ node: child, at: places.text.length, pos: start });
    places.starts.push(start);
    places.ends.push(start + child.nodeSize);
    places.text += child.type.name === "hardBreak" ? "\n" : INLINE_NODE;
  });
  return places;
}

/** `paragraphPlaces` without what a Word file's own tracked changes delete (#4978). */
export const readPlaces = (block: ProseMirrorNode, pos: number, skip?: Skip): ParagraphPlaces =>
  paragraphPlaces(
    block,
    pos,
    (child, start) => changeOf(child) === "removed" || skip?.(child, start) === true,
  );
