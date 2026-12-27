/** How many entries of a file's reference list its check leaves out, as the file is now (#4244). */
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { isWordsKey } from "../../../shared/mindCheck";
import { entriesLeftOut } from "../../../shared/referenceEntries";
import { ALL_LINES_READS } from "../../../shared/skippedRecuts";
import { sentencesOf } from "./paragraphSentences";
import { proposalIn, skippedOn } from "./referenceBlocks";

/**
 * The entries of `root`'s reference list with a Block every line of which was left out by that
 * Block, by the keys its check left lines out by: one edited, moved or checked since stops counting
 * at once.
 */
export function referencesLeftOutOf(
  root: ProseMirrorNode,
  skipped: Iterable<string>,
  reads = 0,
): number {
  const proposal = proposalIn(root);
  if (!proposal) return 0;
  const keys = new Map<string, string[]>();
  root.descendants((node) => {
    if (!node.isTextblock) return true;
    const id: unknown = node.attrs.id;
    if (typeof id === "string" && proposal.proposed.has(id))
      keys.set(
        id,
        sentencesOf(node).map(({ key }) => key),
      );
    return false;
  });
  const byBlock = [...skipped].filter((key) => !isWordsKey(key));
  return entriesLeftOut(
    proposal,
    skippedOn(root, byBlock, reads >= ALL_LINES_READS),
    (id) => keys.get(id) ?? [],
  );
}
