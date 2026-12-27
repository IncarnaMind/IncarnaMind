/** How the text being checked begins and ends, which is where it says its date and who wrote it. */
import * as Y from "yjs";
import { perNote } from "../../../shared/memo";
import { verificationOf } from "../../../shared/verification";
import { replyTurnIdOf } from "../../agents/askedChecks";
import { type ClaimCheckResult, NOTE_TAB_NODE } from "../../api";
import { isLeftOut } from "../../leftOut";
import type { MindContent } from "../../mindContent";
import { textBlocks } from "../../proposals/write";
import { checkedWords, firstOf, lastOf } from "./checkedWords";
import type { ClaimCheckRequest } from "./claimCheck";
import { clipLabel } from "./figureOccurrences";
import { type OutsideWallGate, walledElementsIn } from "./outsideWall";

/** `ends` is absent when `begins` holds the whole text; "…" stands where either is cut. */
export interface TextEnds {
  begins: string;
  ends?: string;
}

const BEGINS = 300;
const ENDS = 100;

function computeTextEnds(blocks: Y.XmlFragment, omit?: ReadonlySet<Y.XmlElement>): TextEnds | null {
  const read = checkedWords(blocks);
  if (!read) return null;
  const isTab = (block: unknown) =>
    block instanceof Y.XmlElement && block.nodeName === NOTE_TAB_NODE;
  if (blocks.toArray().filter(isTab).length > 1) return null;
  const all = textBlocks(blocks).filter(
    ({ element }) => !isLeftOut(element) && !omit?.has(element),
  );
  const wordsAt = (at: number): string => {
    const block = all[at];
    return block ? read(block) : "";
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
  return { begins: firstOf(begins, BEGINS), ends: lastOf(ends, ENDS) };
}

/** None for a workbook, nor for a Note of several tabs, each a text of its own. */
export const textEndsIn = perNote((blocks: Y.XmlFragment): TextEnds | null =>
  computeTextEnds(blocks),
);

export const textEndsWithOmit = (blocks: Y.XmlFragment, omit: ReadonlySet<Y.XmlElement>) =>
  computeTextEnds(blocks, omit);

type Check = (request: ClaimCheckRequest) => Promise<ClaimCheckResult>;

const isFileCheck = (blocks: Y.XmlFragment) =>
  blocks.doc !== null && verificationOf(blocks.doc) !== null;

export function createTextEnds(
  content: Pick<MindContent, "read">,
  titleOf: (targetId: string) => string,
  wallGateFor?: (targetId: string) => OutsideWallGate | null,
) {
  const of = (targetId: string) => content.read(targetId, textEndsIn);
  const ofOutside = (targetId: string) => {
    const gate = wallGateFor?.(targetId) ?? null;
    if (!gate || gate.seesAllDocuments) return of(targetId);
    return content.read(targetId, (blocks) => {
      const omit = walledElementsIn(blocks, gate);
      return omit.size > 0 ? computeTextEnds(blocks, omit) : textEndsIn(blocks);
    });
  };
  return {
    /** With a Note's own title first, as a page of its check gives it too; none for an AI's reply. */
    outside(targetId: string): TextEnds | null {
      const ends = replyTurnIdOf(targetId) === null ? ofOutside(targetId) : null;
      if (!ends || content.read(targetId, isFileCheck)) return ends;
      const title = clipLabel(titleOf(targetId));
      if (title === "" || ends.begins.startsWith(title)) return ends;
      return { ...ends, begins: `${title}\n${ends.begins}` };
    },
    given:
      (check: Check): Check =>
      (request) => {
        const textEnds = request.mindId === undefined ? null : ofOutside(request.mindId);
        return check(textEnds ? { ...request, textEnds } : request);
      },
  };
}
