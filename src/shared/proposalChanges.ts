import * as Y from "yjs";
import { PROPOSAL_ATTRIBUTE } from "../core/api";

/** The Proposals a Proposal's attribute says it follows (`ProposalAttribute.follows`). */
export function followsOf(value: unknown): string[] {
  const follows =
    typeof value === "object" && value !== null
      ? (value as Record<string, unknown>).follows
      : undefined;
  return Array.isArray(follows)
    ? follows.filter((each): each is string => typeof each === "string" && each !== "")
    : [];
}

/**
 * Each Proposal inside a top-level Block that follows others, with them: one change of that
 * Block, such as a rewrite and the stale Citation it takes out (#4392). A top-level Block's own
 * `follows`, such as a chart drawn again from its table's change (#3958), isn't one.
 */
function changesWithinBlocks(
  blocks: Y.XmlFragment,
  idOf: (attribute: unknown) => string | null,
): string[][] {
  const changes: string[][] = [];
  for (const block of blocks.toArray()) {
    if (!(block instanceof Y.XmlElement)) continue;
    for (const child of block.createTreeWalker((type) => type instanceof Y.XmlElement)) {
      if (!(child instanceof Y.XmlElement)) continue;
      const value = child.getAttribute(PROPOSAL_ATTRIBUTE);
      const id = idOf(value);
      const followed = followsOf(value);
      if (id !== null && followed.length > 0) changes.push([id, ...followed]);
    }
  }
  return changes;
}

/** Puts every Proposal of a change out of date when one of them is, so its Change Card never splits. */
export function outOfDateTogether(
  changes: readonly (readonly string[])[],
  outOfDate: (id: string) => boolean,
  markOutOfDate: (id: string) => void,
): void {
  for (const change of changes) {
    if (change.some(outOfDate)) for (const id of change) markOutOfDate(id);
  }
}

/** Adds to `stale` every Proposal of a change inside one Block where one of them is in it. */
export function staleWithinBlocks(
  blocks: Y.XmlFragment,
  stale: Set<string>,
  idOf: (attribute: unknown) => string | null,
): void {
  outOfDateTogether(
    changesWithinBlocks(blocks, idOf),
    (id) => stale.has(id),
    (id) => stale.add(id),
  );
}
