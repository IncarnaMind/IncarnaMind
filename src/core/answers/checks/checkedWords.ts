import * as Y from "yjs";
import { isVerifiedBlock, verificationOf } from "../../../shared/verification";
import { BLOCK_ID_ATTRIBUTE } from "../../api";
import type { textBlocks } from "../../proposals/write";
import { leftOut } from "./figureOccurrences";
import { waitingChangesIn } from "./inlinePieces";
import { outsideMailThread } from "./mailThread";
import { wordsReader } from "./sentences";

function isLeftOut(element: Y.XmlElement): boolean {
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent)
    if (leftOut(at)) return true;
  return false;
}

const isElement = (node: unknown) => node instanceof Y.XmlElement;

/** The ids of the Blocks the User left out of what a model is sent, those inside one too. */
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

/**
 * The words of a Block that a check reads: a tracked deletion, a comment, a change still waiting, a
 * Block left out of what a model is sent and the mail thread below a draft aren't among them.
 * Null for a workbook, whose sheets a check is given.
 */
export function checkedWords(
  blocks: Y.XmlFragment,
): ((block: ReturnType<typeof textBlocks>[number]) => string) | null {
  const { doc } = blocks;
  const file = doc ? verificationOf(doc) : null;
  if (file?.workbook || file?.sheets) return null;
  return ({ element, busy }) => {
    if (busy || isLeftOut(element)) return "";
    const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
    if (doc && file && !(typeof id === "string" && isVerifiedBlock(doc, file, id))) return "";
    if (waitingChangesIn(element, 0, Number.POSITIVE_INFINITY).length > 0) return "";
    const read = wordsReader(element);
    return outsideMailThread(blocks, element)
      .map(({ from, to }) => read(from, to).trim())
      .filter(Boolean)
      .join("\n");
  };
}

// A cut inside a figure or a Latin word would leave another figure or word.
const CUT_LAST_WORD = /[^\s\p{Script=Han}，。、；：]{1,40}$/u;
const CUT_FIRST_WORD = /^[^\s\p{Script=Han}，。、；：]{1,40}/u;

export const firstOf = (text: string, most: number): string => {
  const cut = text.slice(0, most);
  return `${cut.replace(CUT_LAST_WORD, "").trimEnd() || cut}…`;
};

export const lastOf = (text: string, most: number): string => {
  const cut = text.slice(-most);
  return `…${cut.replace(CUT_FIRST_WORD, "").trimStart() || cut}`;
};
