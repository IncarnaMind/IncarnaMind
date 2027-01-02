/**
 * Keeps Citation, footnote, and calculated figure IDs unique across standing (settled) Blocks
 * whenever a proposal decision leaves both halves of a move standing (e.g. rejecting the removal
 * of ¶1 while accepting the added list that kept its handles). Runs inside the decision's own
 * Yjs transaction so Undo restores the waiting state cleanly.
 */
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  CALCULATED_FIGURE_NODE,
  CITATION_NODE,
  FOOTNOTE_NODE,
  PROPOSAL_ATTRIBUTE,
  type ProposalAttribute,
  type ProposalRef,
} from "../core/api";

const OWNED_NODES: ReadonlySet<string> = new Set([
  CITATION_NODE,
  FOOTNOTE_NODE,
  CALCULATED_FIGURE_NODE,
]);

export interface PendingIdSnapshot {
  readonly standingBefore: ReadonlySet<Y.XmlElement>;
  readonly restored: ReadonlySet<Y.XmlElement>;
}

/**
 * Captures standing Citations, footnotes, and calculated figures plus those inside Proposals that
 * `wanted` will restore (`proposalDelete`). Tracking `standingBefore` ensures cloned accepted
 * nodes (e.g. from `liftNested`) never steal the original ID from an unchanged standing node.
 */
export function captureDecisionOwnedNodes(
  blocks: Y.XmlFragment,
  wanted: (ref: ProposalRef) => boolean,
  outcome: "accept" | "reject",
  readAttr: (value: unknown) => ProposalAttribute | null,
): PendingIdSnapshot {
  const standingBefore = new Set<Y.XmlElement>();
  const restored = new Set<Y.XmlElement>();
  const visit = (
    parent: Y.XmlFragment | Y.XmlElement,
    inProposal: boolean,
    inRestored: boolean,
  ) => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const attr = readAttr(child.getAttribute(PROPOSAL_ATTRIBUTE));
      const nextInProposal = inProposal || attr !== null;
      const nextRestored =
        inRestored || (outcome === "reject" && attr?.kind === "delete" && wanted(attr));
      if (OWNED_NODES.has(child.nodeName)) {
        if (!nextInProposal) standingBefore.add(child);
        if (nextRestored) restored.add(child);
      }
      visit(child, nextInProposal, nextRestored);
    }
  };
  visit(blocks, false, false);
  return { standingBefore, restored };
}

/**
 * Assigns fresh IDs to any standing (settled) duplicate Citations, footnotes, or calculated
 * figures left after a proposal decision, always keeping the original ID on the original/restored
 * half and giving fresh IDs to the added copy.
 */
export function deduplicateStandingIds(
  blocks: Y.XmlFragment,
  snapshot: PendingIdSnapshot,
  outcome: "accept" | "reject",
  readAttr: (value: unknown) => ProposalAttribute | null,
): void {
  const byId = new Map<string, { el: Y.XmlElement; standing: boolean }[]>();
  const visit = (parent: Y.XmlFragment | Y.XmlElement, inProposal: "insert" | "delete" | null) => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const attr = readAttr(child.getAttribute(PROPOSAL_ATTRIBUTE));
      const next = inProposal ?? attr?.kind ?? null;
      if (next === "delete") continue;
      if (OWNED_NODES.has(child.nodeName)) {
        const id = child.getAttribute(BLOCK_ID_ATTRIBUTE);
        if (typeof id === "string" && id !== "") {
          const list = byId.get(id) ?? [];
          list.push({ el: child, standing: next === null });
          byId.set(id, list);
        }
      }
      visit(child, next);
    }
  };
  visit(blocks, null);

  for (const entries of byId.values()) {
    if (entries.length < 2) continue;
    const standing = entries.filter((e) => e.standing).map((e) => e.el);
    if (standing.length === 0) continue;
    let keeper = standing[0] as Y.XmlElement;
    if (outcome === "reject") {
      keeper =
        standing.find((el) => snapshot.restored.has(el) || !snapshot.standingBefore.has(el)) ??
        keeper;
    } else {
      keeper = standing.find((el) => snapshot.standingBefore.has(el)) ?? keeper;
    }
    for (const entry of entries) {
      if (entry.el !== keeper) entry.el.setAttribute(BLOCK_ID_ATTRIBUTE, crypto.randomUUID());
    }
  }
}
