import * as Y from "yjs";

/**
 * Whether a Mind holds nothing yet: no Block but paragraphs with no text, and a title heading at
 * most. An image, a chart, a divider or a table is something.
 */
export function holdsNothing(blocks: Y.XmlFragment): boolean {
  return blocks
    .toArray()
    .filter((block): block is Y.XmlElement => block instanceof Y.XmlElement)
    .every((block, index) =>
      block.nodeName === "paragraph"
        ? block.toArray().every((child) => child instanceof Y.XmlText && child.length === 0)
        : index === 0 && block.nodeName === "heading",
    );
}

/** Whether a Mind holds nothing, as `holdsNothing` says, and no title in its heading either (#1337). */
export function holdsNothingAtAll(blocks: Y.XmlFragment): boolean {
  return (
    holdsNothing(blocks) &&
    blocks
      .toArray()
      .every(
        (block) =>
          !(block instanceof Y.XmlElement) ||
          block.toArray().every((child) => child instanceof Y.XmlText && child.length === 0),
      )
  );
}
