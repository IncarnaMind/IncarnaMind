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
  readonly accepted: ReadonlySet<Y.XmlElement>;
  readonly restored: ReadonlySet<Y.XmlElement>;
}

/**
 * Captures the live `Y.XmlElement` Citations, footnotes, and calculated figures currently inside
 * Proposals that `wanted` will accept (`proposalInsert`) or restore (`proposalDelete`).
 */
export function captureDecisionOwnedNodes(
  blocks: Y.XmlFragment,
  wanted: (ref: ProposalRef) => boolean,
  outcome: "accept" | "reject",
  readAttr: (value: unknown) => ProposalAttribute | null,
): PendingIdSnapshot {
  const accepted = new Set<Y.XmlElement>();
  const restored = new Set<Y.XmlElement>();
  const visit = (
    parent: Y.XmlFragment | Y.XmlElement,
    inAccepted: boolean,
    inRestored: boolean,
  ) => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const attr = readAttr(child.getAttribute(PROPOSAL_ATTRIBUTE));
      const nextAccepted =
        inAccepted || (outcome === "accept" && attr?.kind === "insert" && wanted(attr));
      const nextRestored =
        inRestored || (outcome === "reject" && attr?.kind === "delete" && wanted(attr));
      if (OWNED_NODES.has(child.nodeName)) {
        if (nextAccepted) accepted.add(child);
        if (nextRestored) restored.add(child);
      }
      visit(child, nextAccepted, nextRestored);
    }
  };
  visit(blocks, false, false);
  return { accepted, restored };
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
  const byId = new Map<string, Y.XmlElement[]>();
  const visit = (parent: Y.XmlFragment | Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (readAttr(child.getAttribute(PROPOSAL_ATTRIBUTE)) !== null) continue;
      if (OWNED_NODES.has(child.nodeName)) {
        const id = child.getAttribute(BLOCK_ID_ATTRIBUTE);
        if (typeof id === "string" && id !== "") {
          const list = byId.get(id) ?? [];
          list.push(child);
          byId.set(id, list);
        }
      }
      visit(child);
    }
  };
  visit(blocks);

  for (const elements of byId.values()) {
    if (elements.length < 2) continue;
    let keeper = elements[0] as Y.XmlElement;
    if (outcome === "reject") {
      keeper = elements.find((el) => snapshot.restored.has(el)) ?? keeper;
    } else {
      keeper = elements.find((el) => !snapshot.accepted.has(el)) ?? keeper;
    }
    for (const el of elements) {
      if (el !== keeper) el.setAttribute(BLOCK_ID_ATTRIBUTE, crypto.randomUUID());
    }
  }
}
