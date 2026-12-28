/**
 * Detects edits from another Yjs client (e.g. User typing in a window) inside inserted Proposal
 * Blocks whose Reject cannot preserve User typing (`keepsTypedWords === false`, such as checklist
 * rebuilds and combined table row+column changes). Client IDs persist across restart and compaction.
 */
import * as Y from "yjs";
import { addOnlyTargets, readProposalAttribute, TEXT_BLOCKS } from "../../shared/proposals";
import { holdsAiWords, keepsTypedWords } from "../../shared/typedWords";
import { PROPOSAL_ATTRIBUTE } from "../api";
import { matchesOwnProposal, type OwnProposals } from "./reviseProposal";

const ADD_ONLY = addOnlyTargets();

/** Whether `element` holds a live item (or `checked` tick) from another Yjs client than its own. */
export function hasForeignEditInUnkept(element: Y.XmlElement): boolean {
  const rootClient = element._item?.id.client;
  if (rootClient === undefined) return true;
  const walk = (node: Y.XmlElement | Y.XmlText): boolean => {
    if (node._item && !node._item.deleted && node._item.id.client !== rootClient) return true;
    const checked = node._map.get("checked");
    if (checked && !checked.deleted && checked.id.client !== rootClient) return true;
    let cur = node._start;
    while (cur !== null) {
      if (!cur.deleted) {
        if (cur.id.client !== rootClient) return true;
        if (
          cur.content instanceof Y.ContentType &&
          (cur.content.type instanceof Y.XmlElement || cur.content.type instanceof Y.XmlText) &&
          walk(cur.content.type)
        ) {
          return true;
        }
      }
      cur = cur.right;
    }
    return false;
  };
  return walk(element);
}

/** Proposal ids in `own` whose unkept `insert` element has a live edit from another client. */
export function blockedUnkeptOwnIds(
  blocks: Y.XmlFragment,
  own: OwnProposals | undefined,
): Set<string> {
  const blocked = new Set<string>();
  if (!own) return blocked;
  const visit = (parent: Y.XmlFragment | Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const proposal = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
      if (
        proposal?.kind === "insert" &&
        matchesOwnProposal(proposal, own) &&
        !keepsTypedWords(proposal, ADD_ONLY, () => holdsAiWords(child)) &&
        hasForeignEditInUnkept(child)
      ) {
        blocked.add(proposal.id);
      }
      if (!TEXT_BLOCKS.has(child.nodeName)) visit(child);
    }
  };
  visit(blocks);
  return blocked;
}
