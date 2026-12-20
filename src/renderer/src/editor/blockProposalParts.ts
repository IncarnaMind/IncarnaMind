import { Fragment, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { type ChangeKind, TEXT_BLOCKS } from "../../../shared/proposals";
import type { ChangePlace } from "./appliedEditLine";
import type { PendingProposal } from "./proposalReview";

/** Counts removed Blocks and tables in `removed`, appending their kinds and paragraph texts. */
export function countRemovedBlocks(
  removed: Fragment,
  kinds: ChangeKind[],
  removedTexts: string[],
): number {
  let blocks = 0;
  let wholeTables = 0;
  let emptyLines = 0;
  removed.descendants((node) => {
    if (node.type.name === "table") {
      wholeTables++;
      kinds.push("table-removed");
      return false;
    }
    // An empty line taken out is no paragraph, as the core counts it (#3759).
    if (TEXT_BLOCKS.has(node.type.name) && node.content.size === 0) emptyLines++;
    else if (TEXT_BLOCKS.has(node.type.name)) {
      blocks++;
      kinds.push(node.type.name === "heading" ? "title-removed" : "removed");
      if (node.type.name !== "heading") removedTexts.push(node.textContent);
    }
    return !node.isTextblock;
  });
  if (blocks === 0 && wholeTables === 0 && emptyLines === 0) kinds.push("removed");
  return wholeTables;
}

export interface BlockProposalParts {
  inserts: { from: number; to: number }[];
  deletes: { from: number; to: number; node: ProseMirrorNode | null }[];
  removed: Fragment;
}

/**
 * Splits a block-level Proposal into its inserted and deleted Blocks in document order.
 * Empty starter lines (paragraph or heading) removed beside an inserted Block carry no removed text.
 */
export function blockProposalParts(
  doc: ProseMirrorNode,
  proposal: PendingProposal,
  clean: (node: ProseMirrorNode) => ProseMirrorNode,
): BlockProposalParts {
  const inserts = proposal.ranges.filter((range) => range.node === "insert");
  const deletes = proposal.ranges
    .filter((range) => range.node === "delete")
    .map((range) => ({ from: range.from, to: range.to, node: doc.nodeAt(range.from) }));
  const removedNodes = deletes.flatMap(({ node }) =>
    node && (inserts.length === 0 || !TEXT_BLOCKS.has(node.type.name) || node.content.size > 0)
      ? [clean(node)]
      : [],
  );
  return { inserts, deletes, removed: Fragment.from(removedNodes) };
}

/** Builds `ChangePlace` entries for a block-level Proposal (pure insert, pure delete, or replacement). */
export function blockChangePlaces(
  doc: ProseMirrorNode,
  proposal: PendingProposal,
  clean: (node: ProseMirrorNode) => ProseMirrorNode,
  relative: (pos: number) => unknown,
): ChangePlace[] {
  const { inserts, deletes, removed } = blockProposalParts(doc, proposal, clean);
  const first = inserts[0];
  const last = inserts[inserts.length - 1];
  if (first && last) {
    return [
      {
        from: relative(first.from),
        // Inside the new Block's end: at the Mind's end, the end itself would take in what comes after it.
        to: relative(last.to - 1),
        removed,
        block: "added",
      },
    ];
  }
  return deletes.map((range) => ({
    from: relative(range.from),
    to: relative(range.from),
    removed: range.node ? Fragment.from(clean(range.node)) : Fragment.empty,
    block: "removed",
  }));
}

/** Plans a block-level Proposal for `arrivedChanges` before it is applied. */
export function planBlockProposal<TAnchor, TBeside>(
  doc: ProseMirrorNode,
  proposal: PendingProposal,
  helpers: {
    clean: (node: ProseMirrorNode) => ProseMirrorNode;
    anchorOf: (node: ProseMirrorNode | null) => TAnchor | null;
    besideOf: (pos: number) => TBeside | null | undefined;
  },
): (
  | { kind: "added"; block: TAnchor; endBlock?: TAnchor; removed: Fragment }
  | { kind: "removed"; removed: Fragment; beside: TBeside | null }
)[] {
  const { inserts, deletes, removed } = blockProposalParts(doc, proposal, helpers.clean);
  if (inserts.length > 0) {
    const anchored = inserts
      .map((range) => helpers.anchorOf(doc.nodeAt(range.from)))
      .filter((block): block is TAnchor => block !== null);
    const first = anchored[0];
    const last = anchored[anchored.length - 1];
    if (!first || !last) return [];
    return [{ kind: "added", block: first, ...(last !== first && { endBlock: last }), removed }];
  }
  return deletes.flatMap((range) => {
    const beside = helpers.besideOf(range.from);
    if (beside === undefined) {
      console.warn(
        `The applied line can't place Block ${proposal.id} of request ${proposal.request}, taken out with everything beside it: it won't count there.`,
      );
      return [];
    }
    return [
      {
        kind: "removed",
        removed: range.node ? Fragment.from(helpers.clean(range.node)) : Fragment.empty,
        beside,
      },
    ];
  });
}
