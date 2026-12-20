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

interface BlockProposalParts {
  inserts: { from: number; to: number }[];
  deletes: { from: number; to: number; node: ProseMirrorNode | null }[];
}

function splitProposalRanges(doc: ProseMirrorNode, proposal: PendingProposal): BlockProposalParts {
  const inserts = proposal.ranges.filter((range) => range.node === "insert");
  const deletes = proposal.ranges
    .filter((range) => range.node === "delete")
    .map((range) => ({ from: range.from, to: range.to, node: doc.nodeAt(range.from) }));
  return { inserts, deletes };
}

function distanceBetween(a: { from: number; to: number }, b: { from: number; to: number }): number {
  if (a.to <= b.from) return b.from - a.to;
  if (b.to <= a.from) return a.from - b.to;
  return 0;
}

/** Pairs each non-empty deleted node with its nearest inserted target so non-contiguous replacements stay paired in order. */
function removedByInsert(
  inserts: readonly { from: number; to: number }[],
  deletes: readonly { from: number; to: number; node: ProseMirrorNode | null }[],
  clean: (node: ProseMirrorNode) => ProseMirrorNode,
): { removed: Fragment[]; hasRemoved: boolean } {
  const buckets: ProseMirrorNode[][] = inserts.map(() => []);
  let hasRemoved = false;
  for (const deleted of deletes) {
    const { node } = deleted;
    if (!node) continue;
    if (TEXT_BLOCKS.has(node.type.name) && node.content.size === 0) continue;
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < inserts.length; i++) {
      const target = inserts[i];
      if (!target) continue;
      const dist = distanceBetween(deleted, target);
      if (dist < bestDist) {
        bestDist = dist;
        best = i;
      }
    }
    buckets[best]?.push(clean(node));
    hasRemoved = true;
  }
  return { removed: buckets.map((nodes) => Fragment.from(nodes)), hasRemoved };
}

/** Builds `ChangePlace` entries for a block-level Proposal (pure insert, pure delete, or replacement). */
export function blockChangePlaces(
  doc: ProseMirrorNode,
  proposal: PendingProposal,
  clean: (node: ProseMirrorNode) => ProseMirrorNode,
  relative: (pos: number) => unknown,
): ChangePlace[] {
  const { inserts, deletes } = splitProposalRanges(doc, proposal);
  if (inserts.length > 0) {
    const { removed, hasRemoved } = removedByInsert(inserts, deletes, clean);
    return inserts.map((range, index) => ({
      from: relative(range.from),
      // Inside the new Block's end: at the Mind's end, the end itself would take in what comes after it.
      to: relative(range.to - 1),
      removed: removed[index] ?? Fragment.empty,
      block: "added",
      proposalId: proposal.id,
      ...(hasRemoved && { replaced: true as const }),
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
  | {
      kind: "added";
      block: TAnchor;
      removed: Fragment;
      proposalId: string;
      replaced?: true;
    }
  | { kind: "removed"; removed: Fragment; beside: TBeside | null }
)[] {
  const { inserts, deletes } = splitProposalRanges(doc, proposal);
  if (inserts.length > 0) {
    const anchored = inserts.flatMap((range) => {
      const block = helpers.anchorOf(doc.nodeAt(range.from));
      return block !== null ? [{ range, block }] : [];
    });
    if (anchored.length === 0) return [];
    const { removed, hasRemoved } = removedByInsert(
      anchored.map((each) => each.range),
      deletes,
      helpers.clean,
    );
    return anchored.map((each, index) => ({
      kind: "added" as const,
      block: each.block,
      removed: removed[index] ?? Fragment.empty,
      proposalId: proposal.id,
      ...(hasRemoved && { replaced: true as const }),
    }));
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
