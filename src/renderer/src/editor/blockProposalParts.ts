import { Fragment, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { ChangePlace } from "./appliedEditLine";
import type { PendingProposal } from "./proposalReview";

export interface BlockProposalParts {
  inserts: { from: number; to: number }[];
  deletes: { from: number; to: number; node: ProseMirrorNode | null }[];
  removed: Fragment;
}

/**
 * Splits a block-level Proposal into its inserted and deleted Blocks in document order.
 * Empty starter paragraphs removed beside an inserted Block carry no removed text.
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
    node && (inserts.length === 0 || node.type.name !== "paragraph" || node.content.size > 0)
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
  if (inserts.length > 0) {
    return inserts.map((range, index) => ({
      from: relative(range.from),
      // Inside the new Block's end: at the Mind's end, the end itself would take in what comes after it.
      to: relative(range.to - 1),
      removed: index === 0 ? removed : Fragment.empty,
      block: "added",
    }));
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
  | { kind: "added"; block: TAnchor; removed: Fragment }
  | { kind: "removed"; removed: Fragment; beside: TBeside | null }
)[] {
  const { inserts, deletes, removed } = blockProposalParts(doc, proposal, helpers.clean);
  if (inserts.length > 0) {
    return inserts.flatMap((range, index) => {
      const block = helpers.anchorOf(doc.nodeAt(range.from));
      return block
        ? [{ kind: "added", block, removed: index === 0 ? removed : Fragment.empty }]
        : [];
    });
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
