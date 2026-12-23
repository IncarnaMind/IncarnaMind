import * as Y from "yjs";
import { countingCheckOf } from "../../../shared/markKeys";
import { type UnreadPlace, unreadInFile, unreadPlacesIn } from "../../../shared/unreadPlaces";
import { verificationOf } from "../../../shared/verification";
import { CHART_NODE, CLAIM_CHECK_MARK } from "../../api";
import { layout, textBlocks } from "../../proposals/write";
import { fileCheckLines } from "./standing";

/** Whether a file's check is done with no result to show for it: it found nothing to check in the file. */
function foundNothing(blocks: Y.XmlFragment): boolean {
  const verification = blocks.doc && verificationOf(blocks.doc);
  if (!verification) return false;
  return verification.claims !== null || fileCheckLines(blocks, verification).length === 0;
}

/**
 * Whether a check left a result anywhere, one on a sentence that no longer counts included: a check
 * made before such sentences were left out read as little of the rest.
 */
const holdsResult = (blocks: Y.XmlFragment): boolean =>
  textBlocks(blocks, { charts: true, notes: true }).some(({ element }) =>
    element.nodeName === CHART_NODE
      ? element.getAttribute(CLAIM_CHECK_MARK) !== undefined
      : layout(element).some(({ node }) =>
          node instanceof Y.XmlText
            ? (node.toDelta() as { attributes?: Record<string, unknown> }[]).some(
                ({ attributes }) => countingCheckOf(attributes) !== null,
              )
            : node.getAttribute(CLAIM_CHECK_MARK) !== undefined,
        ),
  );

/** What a check of the document left unread (#4978, #4992); none before its first check. */
export const unreadOfChecked = (
  blocks: Y.XmlFragment,
): { places: UnreadPlace[]; pictures: number } => {
  if (!holdsResult(blocks) && !foundNothing(blocks)) return { places: [], pictures: 0 };
  const unread = blocks.doc && verificationOf(blocks.doc)?.unread;
  return {
    places: [...unreadInFile(unread ?? undefined), ...unreadPlacesIn(blocks)],
    pictures: unread?.pictures.length ?? 0,
  };
};
