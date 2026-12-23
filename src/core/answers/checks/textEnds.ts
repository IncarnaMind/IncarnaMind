/** How the text being checked begins and ends, which is where it says its date and who wrote it. */
import * as Y from "yjs";
import { perNote } from "../../../shared/memo";
import { isVerifiedBlock, verificationOf } from "../../../shared/verification";
import { replyTurnIdOf } from "../../agents/askedChecks";
import { BLOCK_ID_ATTRIBUTE, type ClaimCheckResult, NOTE_TAB_NODE } from "../../api";
import type { MindContent } from "../../mindContent";
import { textBlocks } from "../../proposals/write";
import type { ClaimCheckRequest } from "./claimCheck";
import { clipLabel, leftOut } from "./figureOccurrences";
import { waitingChangesIn } from "./inlinePieces";
import { outsideMailThread } from "./mailThread";
import { wordsReader } from "./sentences";

/** `ends` is absent when `begins` holds the whole text; "…" stands where either is cut. */
export interface TextEnds {
  begins: string;
  ends?: string;
}

const BEGINS = 300;
const ENDS = 100;

// A cut inside a figure or a Latin word would leave another figure or word.
const CUT_LAST_WORD = /[^\s\p{Script=Han}，。、；：]{1,40}$/u;
const CUT_FIRST_WORD = /^[^\s\p{Script=Han}，。、；：]{1,40}/u;

const firstOf = (text: string): string => {
  const cut = text.slice(0, BEGINS);
  return `${cut.replace(CUT_LAST_WORD, "").trimEnd() || cut}…`;
};

const lastOf = (text: string): string => {
  const cut = text.slice(-ENDS);
  return `…${cut.replace(CUT_FIRST_WORD, "").trimStart() || cut}`;
};

function isLeftOut(element: Y.XmlElement): boolean {
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent)
    if (leftOut(at)) return true;
  return false;
}

/**
 * Only words the check reads: a tracked deletion, a comment, a change still waiting, a Block left
 * out of what a model is sent and the mail thread below a draft aren't among them. None for a
 * workbook, whose sheets a check is given, nor for a Note of several tabs, each a text of its own.
 */
export const textEndsIn = perNote((blocks: Y.XmlFragment): TextEnds | null => {
  const { doc } = blocks;
  const file = doc ? verificationOf(doc) : null;
  if (file?.workbook || file?.sheets) return null;
  const isTab = (block: unknown) =>
    block instanceof Y.XmlElement && block.nodeName === NOTE_TAB_NODE;
  if (blocks.toArray().filter(isTab).length > 1) return null;
  const all = textBlocks(blocks);
  const wordsAt = (at: number): string => {
    const block = all[at];
    if (!block || block.busy || isLeftOut(block.element)) return "";
    const { element } = block;
    const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
    if (doc && file && !(typeof id === "string" && isVerifiedBlock(doc, file, id))) return "";
    if (waitingChangesIn(element, 0, Number.POSITIVE_INFINITY).length > 0) return "";
    const read = wordsReader(element);
    return outsideMailThread(blocks, element)
      .map(({ from, to }) => read(from, to).trim())
      .filter(Boolean)
      .join("\n");
  };
  let begins = "";
  let next = 0;
  for (; next < all.length && begins.length <= BEGINS + ENDS; next++)
    begins = [begins, wordsAt(next)].filter(Boolean).join("\n");
  if (begins.length <= BEGINS + ENDS) return begins === "" ? null : { begins };
  let ends = "";
  for (let at = all.length - 1; at >= next && ends.length <= ENDS; at--)
    ends = [wordsAt(at), ends].filter(Boolean).join("\n");
  if (ends.length <= ENDS) ends = [begins, ends].filter(Boolean).join("\n");
  return { begins: firstOf(begins), ends: lastOf(ends) };
});

type Check = (request: ClaimCheckRequest) => Promise<ClaimCheckResult>;

const isFileCheck = (blocks: Y.XmlFragment) =>
  blocks.doc !== null && verificationOf(blocks.doc) !== null;

export function createTextEnds(
  content: Pick<MindContent, "read">,
  titleOf: (targetId: string) => string,
) {
  const of = (targetId: string) => content.read(targetId, textEndsIn);
  return {
    /** With a Note's own title first, as a page of its check gives it too; none for an AI's reply. */
    outside(targetId: string): TextEnds | null {
      const ends = replyTurnIdOf(targetId) === null ? of(targetId) : null;
      if (!ends || content.read(targetId, isFileCheck)) return ends;
      const title = clipLabel(titleOf(targetId));
      if (title === "" || ends.begins.startsWith(title)) return ends;
      return { ...ends, begins: `${title}\n${ends.begins}` };
    },
    given:
      (check: Check): Check =>
      (request) => {
        const textEnds = request.mindId === undefined ? null : of(request.mindId);
        return check(textEnds ? { ...request, textEnds } : request);
      },
  };
}
