import type { NodeJSON } from "../../shared/blockJson";
import { recordedTarget } from "../../shared/proposals";
import {
  PROPOSAL_ATTRIBUTE,
  type ProposalRef,
  WORD_CHANGE_ID,
  type WordChangeRequest,
} from "../api";
import { isBlank, targetTextOf } from "./content";

/** The changes a redline makes, each named as it is made, with the text it takes out. */
export interface Changes {
  made: Map<string, WordChangeRequest>;
  next(removed: string): ProposalRef;
}

export function createChanges(date: string): Changes {
  const made = new Map<string, WordChangeRequest>();
  return {
    made,
    next(removed) {
      const id = `${WORD_CHANGE_ID}diff:${made.size + 1}`;
      made.set(id, { source: "word-change", author: null, date });
      return { id, request: id, target: recordedTarget(removed) };
    },
  };
}

const marked = (node: NodeJSON, ref: ProposalRef, kind: "insert" | "delete"): NodeJSON => ({
  ...node,
  attrs: { ...node.attrs, [PROPOSAL_ATTRIBUTE]: { ...ref, kind } },
});

/** `removed` taken out whole and `added` put in whole, as one change. */
export function replaced(
  removed: readonly NodeJSON[],
  added: readonly NodeJSON[],
  changes: Changes,
): NodeJSON[] {
  const ref = changes.next(targetTextOf(removed));
  return [
    ...removed.map((node) => marked(node, ref, "delete")),
    ...added.map((node) => marked(node, ref, "insert")),
  ];
}

/**
 * Nodes side by side all taken out, or all put in, in groups of one change each: a node of its
 * own, with the empty paragraphs after it (before it, for the first), which alone are nothing
 * to decide.
 */
function wholeGroups(nodes: readonly NodeJSON[]): NodeJSON[][] {
  const groups: NodeJSON[][] = [];
  for (const node of nodes) {
    const last = groups.at(-1);
    if (last && (isBlank(node) || last.every(isBlank))) last.push(node);
    else groups.push([node]);
  }
  return groups;
}

export const wholly = (
  nodes: readonly NodeJSON[],
  kind: "insert" | "delete",
  changes: Changes,
): NodeJSON[] =>
  wholeGroups(nodes).flatMap((group) =>
    kind === "delete" ? replaced(group, [], changes) : replaced([], group, changes),
  );
