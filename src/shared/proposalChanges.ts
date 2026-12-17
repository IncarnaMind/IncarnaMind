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
 * The changes of top-level Blocks: each Proposal inside a Block that follows others, with them and
 * with any other change sharing one of them, such as a rewrite and the stale Citations it takes
 * out (#4392). A top-level Block's own `follows`, such as a chart drawn again from its table's
 * change (#3958), makes none.
 */
export function changesWithinBlocks(
  blocks: Y.XmlFragment,
  idOf: (attribute: unknown) => string | null,
): string[][] {
  const groupOf = new Map<string, Set<string>>();
  const join = (ids: readonly string[]) => {
    const group = new Set(ids);
    for (const id of ids) for (const each of groupOf.get(id) ?? []) group.add(each);
    for (const id of group) groupOf.set(id, group);
  };
  for (const block of blocks.toArray()) {
    if (!(block instanceof Y.XmlElement)) continue;
    for (const child of block.createTreeWalker((type) => type instanceof Y.XmlElement)) {
      if (!(child instanceof Y.XmlElement)) continue;
      const value = child.getAttribute(PROPOSAL_ATTRIBUTE);
      const id = idOf(value);
      const followed = followsOf(value);
      if (id !== null && followed.length > 0) join([id, ...followed]);
    }
  }
  return [...new Set(groupOf.values())].map((group) => [...group]);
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

/** Adds to `chosen` every waiting Proposal of a change inside one Block that one of them is in. */
export function decidedWithinBlocks(
  blocks: Y.XmlFragment,
  chosen: Set<string>,
  decidable: (id: string) => boolean,
  idOf: (attribute: unknown) => string | null,
): void {
  for (const change of changesWithinBlocks(blocks, idOf)) {
    if (!change.some((id) => chosen.has(id))) continue;
    for (const id of change) if (decidable(id)) chosen.add(id);
  }
}
