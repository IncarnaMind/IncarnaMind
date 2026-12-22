import * as Y from "yjs";
import { countingCheckOf } from "../../../shared/markKeys";
import { type UnreadPlace, unreadPlacesIn } from "../../../shared/unreadPlaces";
import { CHART_NODE, CLAIM_CHECK_MARK } from "../../api";
import { layout, textBlocks } from "../../proposals/write";

/**
 * Whether a check left a result anywhere, one on a sentence that no longer counts included: a check
 * made before such sentences were left out read as little of the rest.
 */
const wasChecked = (blocks: Y.XmlFragment): boolean =>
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

/** What a check of the document left unread (#4978); none before its first check. */
export const unreadPlacesOfChecked = (blocks: Y.XmlFragment): UnreadPlace[] =>
  wasChecked(blocks) ? unreadPlacesIn(blocks) : [];
