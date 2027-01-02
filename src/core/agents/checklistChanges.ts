/**
 * Helper for resolving a paragraph's replacement position inside a rebuilt item or list
 * (`listKindChanges`) when `namedNote` reads an active run's own pending changes.
 */
import * as Y from "yjs";
import type { NodeJSON } from "../../shared/blockJson";
import { readProposalAttribute, resolveProposals, targetText } from "../../shared/proposals";
import { nodeOf } from "../answers/blocks";
import { MIND_CONTENT_FIELD, PROPOSAL_ATTRIBUTE } from "../api";
import { blockProposal, setProposal } from "../proposals/write";
import { matchesOwnProposal, type OwnProposals } from "./reviseProposal";

/**
 * What reads in the place of a paragraph whose item or list was put anew (`planListKindChanges`):
 * the one at its place in what `replacementOf` gives for them; null where items came or went.
 */
export function rebuiltPlaceOf(
  paragraph: Y.XmlElement,
  replacementOf: (element: Y.XmlElement) => Y.XmlElement | null,
): Y.XmlElement | null {
  const path: number[] = [];
  let at: Y.XmlElement = paragraph;
  while (at.parent instanceof Y.XmlElement) {
    path.unshift(at.parent.toArray().indexOf(at));
    at = at.parent;
    const replacement = replacementOf(at);
    if (!replacement || replacement.length !== at.length) continue;
    const place = path.reduce<unknown>(
      (from, index) => (from instanceof Y.XmlElement ? from.get(index) : null),
      replacement,
    );
    return place instanceof Y.XmlElement && place.nodeName === paragraph.nodeName ? place : null;
  }
  return null;
}

export function pastAdded(siblings: readonly unknown[], at: number, own?: OwnProposals): number {
  let next = at + 1;
  while (true) {
    const sibling = siblings[next];
    if (!(sibling instanceof Y.XmlElement)) return next;
    const proposal = readProposalAttribute(sibling.getAttribute(PROPOSAL_ATTRIBUTE));
    if (proposal?.kind !== "insert" || matchesOwnProposal(proposal, own)) return next;
    next += 1;
  }
}

export function wordsAfter(
  blocks: Y.XmlFragment,
  paragraph: Y.XmlElement,
  own?: OwnProposals,
): number {
  let top: Y.XmlElement = paragraph;
  while (top.parent instanceof Y.XmlElement) top = top.parent;
  return pastAdded(blocks.toArray(), blocks.toArray().indexOf(top), own);
}

export function replaceEmptyLines(
  blocks: Y.XmlFragment,
  lines: readonly Y.XmlElement[],
  added: Y.XmlElement[],
): void {
  blocks.insert(0, added);
  const first = readProposalAttribute(added[0]?.getAttribute(PROPOSAL_ATTRIBUTE));
  if (!first) return;
  for (const line of lines) {
    setProposal(
      line,
      blockProposal({ id: first.id, request: first.request }, "delete", targetText(line)),
    );
  }
}

export function acceptedNode(element: Y.XmlElement, request: string): NodeJSON {
  const scratch = new Y.Doc().getXmlFragment(MIND_CONTENT_FIELD);
  scratch.insert(0, [element.clone()]);
  resolveProposals(scratch, (ref) => ref.request === request, "accept");
  const [copy] = scratch.toArray();
  return nodeOf(copy instanceof Y.XmlElement ? copy : element);
}

export function topIndex(
  blocks: Y.XmlFragment,
  paragraphs: readonly { blockId: string }[],
  elements: ReadonlyMap<string, Y.XmlElement>,
): number {
  const first = paragraphs[0];
  let top = first ? elements.get(first.blockId) : undefined;
  if (!top) return blocks.length;
  while (top.parent instanceof Y.XmlElement) top = top.parent;
  return blocks.toArray().indexOf(top);
}
