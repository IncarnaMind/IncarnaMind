/**
 * A Note's reference list as the window reads it (#4244), from the same Blocks and by the same
 * rules the core reads it by, so a line its check left out with its Block counts alike in both.
 */
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { skippedNow } from "../../../shared/mindCheck";
import {
  type ReferenceProposal,
  referenceProposalOf,
  standingBlocks,
} from "../../../shared/referenceEntries";
import type { ListBlock } from "../../../shared/referenceList";

/** A Note's text Blocks, as a reference list is read from them. */
export function listBlocksOf(root: ProseMirrorNode): ListBlock[] {
  const blocks: ListBlock[] = [];
  const numbered = new Set<ProseMirrorNode | null>();
  root.descendants((node) => {
    if (node.type.name === "orderedList") {
      for (const item of node.children) numbered.add(item.firstChild);
    }
    if (!node.isTextblock) return true;
    const id: unknown = node.attrs.id;
    if (typeof id === "string") {
      blocks.push({
        id,
        heading: node.type.name === "heading",
        text: node.textContent,
        ...(numbered.has(node) && { numbered: true }),
      });
    }
    return false;
  });
  return blocks;
}

const proposals = new WeakMap<ProseMirrorNode, ReferenceProposal | null>();

/** The Blocks of a Note's reference list code reads as entries, read once for each version. */
export function proposalIn(doc: ProseMirrorNode): ReferenceProposal | null {
  const known = proposals.get(doc);
  if (known !== undefined) return known;
  const read = referenceProposalOf(listBlocksOf(doc));
  proposals.set(doc, read);
  return read;
}

/** What a Note's last check left out, as the Note stands now: see `skippedNow`. */
export const skippedOn = (doc: ProseMirrorNode, skipped: Iterable<string>): Set<string> => {
  const keys = [...skipped];
  return skippedNow(keys, () => standingBlocks(proposalIn(doc), keys));
};
