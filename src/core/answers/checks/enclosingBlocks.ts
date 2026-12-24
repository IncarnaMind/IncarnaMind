import * as Y from "yjs";
import { ANSWER_BLOCK, BLOCK_ID_ATTRIBUTE } from "../../api";

/** The Block ids of `element` and its enclosing Blocks, so nested cells/items clear their parent Block too. */
export const blockIdsOf = (element: Y.XmlElement): string[] => {
  const ids: string[] = [];
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) {
    const id = at.getAttribute(BLOCK_ID_ATTRIBUTE);
    if (typeof id === "string" && id !== "") ids.push(id);
  }
  return ids;
};

export const inAnswerBlock = (element: Y.XmlElement): boolean => {
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) {
    if (at.nodeName === ANSWER_BLOCK) return true;
  }
  return false;
};
