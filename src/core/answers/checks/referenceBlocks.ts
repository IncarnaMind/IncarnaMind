import * as Y from "yjs";
import { referenceBlockIds } from "../../../shared/referenceList";
import { INLINE_NODE } from "../../../shared/sentences";
import { verificationOf } from "../../../shared/verification";
import { BLOCK_ID_ATTRIBUTE, CHART_NODE } from "../../api";

/**
 * The id of the top-level Block a sentence is in: its own paragraph's, or the table's or list's
 * that holds the paragraph. A write is named by its top-level Blocks.
 */
export function topLevelBlockId(sentence: { element: Y.XmlElement; blockId: string }): string {
  let at: Y.XmlElement = sentence.element;
  while (at.parent instanceof Y.XmlElement) at = at.parent;
  const id = at.getAttribute(BLOCK_ID_ATTRIBUTE);
  return typeof id === "string" ? id : sentence.blockId;
}

/**
 * Block ids belonging to a verified file's reference list (heading + entries), omitted from
 * claim checking so bibliography entries are never counted or checked as body claims.
 */
export function referenceBlocksOf(
  doc: Y.Doc | null,
  allBlocks: readonly { element: Y.XmlElement }[],
  textOf: (element: Y.XmlElement) => string,
): ReadonlySet<string> | null {
  if (!doc || verificationOf(doc) === null) return null;
  const blocks = allBlocks.flatMap(({ element }) => {
    const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
    if (typeof id !== "string" || element.nodeName === CHART_NODE) return [];
    return [
      {
        id,
        heading: element.nodeName === "heading",
        text: textOf(element).replaceAll(INLINE_NODE, " "),
      },
    ];
  });
  return referenceBlockIds(blocks);
}
