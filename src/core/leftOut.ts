/** What the User left out of what a model is given: "Include your text in Question context", off. */
import * as Y from "yjs";
import { perNote } from "../shared/memo";
import { BLOCK_ID_ATTRIBUTE, INCLUDE_IN_CONTEXT_ATTRIBUTE } from "./api";

export const leftOut = (block: Y.XmlElement) =>
  (block.getAttributes() as Record<string, unknown>)[INCLUDE_IN_CONTEXT_ATTRIBUTE] === false;

/** Whether the User left out the Block or one it is in. */
export function isLeftOut(element: Y.XmlElement): boolean {
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent)
    if (leftOut(at)) return true;
  return false;
}

/** Whether the User left out the Block or one in it. */
export const holdsLeftOut = (block: Y.XmlElement): boolean =>
  leftOut(block) ||
  !block.createTreeWalker((node) => node instanceof Y.XmlElement && leftOut(node)).next().done;

/** Whether the User left out anything of the Note, kept until the Note changes. */
export const leavesOut = perNote((blocks) => leftOutIds(blocks).size > 0);

/** How many Blocks with something in them the User left out; one inside another is part of it. */
export function leftOutCount(blocks: Y.XmlFragment | Y.XmlElement): number {
  let count = 0;
  for (const child of blocks.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    if (!leftOut(child)) count += leftOutCount(child);
    else if (child.nodeName !== "paragraph" || child.length > 0) count += 1;
  }
  return count;
}

const isElement = (node: unknown) => node instanceof Y.XmlElement;

/** The ids of the Blocks the User left out, those inside one too. */
export function leftOutIds(blocks: Y.XmlFragment): Set<unknown> {
  const out = [...blocks.createTreeWalker((node) => node instanceof Y.XmlElement && leftOut(node))];
  return new Set(
    out
      .flatMap((block) =>
        block instanceof Y.XmlElement ? [block, ...block.createTreeWalker(isElement)] : [],
      )
      .map((each) => (each instanceof Y.XmlElement ? each.getAttribute(BLOCK_ID_ATTRIBUTE) : null)),
  );
}
