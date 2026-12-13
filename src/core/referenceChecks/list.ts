/** The references a check looks up in a Mind's Blocks, as ../../shared/referenceList reads them. */
import type * as Y from "yjs";
import { perNote } from "../../shared/memo";
import { mindCheckOf, skippedNow } from "../../shared/mindCheck";
import { referenceProposalOf } from "../../shared/referenceEntries";
import {
  checkableReferences,
  type ListBlock,
  type ListedReference,
} from "../../shared/referenceList";
import { INLINE_NODE } from "../../shared/sentences";
import { textOf } from "../answers/checks/sentences";
import { BLOCK_ID_ATTRIBUTE } from "../api";
import { textBlocks } from "../proposals/write";

/** A Mind's Blocks as the reference list reads them. */
export const listBlocksOf = (blocks: Y.XmlFragment): ListBlock[] =>
  textBlocks(blocks).flatMap(({ element }) => {
    const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
    return typeof id === "string"
      ? [
          {
            id,
            heading: element.nodeName === "heading",
            text: textOf(element).replaceAll(INLINE_NODE, " "),
          },
        ]
      : [];
  });

export const referenceList = (blocks: Y.XmlFragment): ListedReference[] =>
  checkableReferences(listBlocksOf(blocks));

/** The Blocks of a Mind's reference list code reads as entries now (#4244). */
export const proposalIn = perNote((blocks) => referenceProposalOf(listBlocksOf(blocks)));

/**
 * What a Mind's last check left out, as it stands now (#4244): a line left out with its Block only
 * while code still reads that Block as a reference entry.
 */
export const skippedIn = (blocks: Y.XmlFragment): Set<string> =>
  skippedNow(
    (blocks.doc && mindCheckOf(blocks.doc)?.skipped) ?? [],
    () => proposalIn(blocks)?.proposed,
  );
