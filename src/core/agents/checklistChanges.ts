/**
 * Helper for resolving a paragraph's replacement position inside a rebuilt item or list
 * (`listKindChanges`) when `namedNote` reads an active run's own pending changes.
 */
import * as Y from "yjs";
import type { NodeJSON } from "../../shared/blockJson";
import {
  pendingProposals,
  readProposalAttribute,
  resolveProposals,
  targetText,
} from "../../shared/proposals";
import { createElement, nodeOf } from "../answers/blocks";
import { MIND_CONTENT_FIELD, PROPOSAL_ATTRIBUTE, type ProposalAttribute } from "../api";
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

/** The Proposals in a table outside some of its rows and cells, by id. */
export function pendingBeside(table: Y.XmlElement, parts: ReadonlySet<Y.XmlElement>): Set<string> {
  const ids = new Set<string>();
  const visit = (parent: Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement) || parts.has(child)) continue;
      const proposal = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
      if (proposal) ids.add(proposal.id);
      if (child.nodeName === "tableRow") visit(child);
      else for (const ref of pendingProposals(child)) ids.add(ref.id);
    }
  };
  visit(table);
  return ids;
}

/**
 * Keeps hidden table rows and added rows the same width as the heading when earlier proposals
 * of `request` are waiting (#3958).
 */
export function squareUp(
  table: Y.XmlElement,
  heading: Y.XmlElement,
  shown: { rows: ReadonlySet<Y.XmlElement>; heading: ReadonlySet<Y.XmlElement> },
  headingAdded: ReadonlyMap<Y.XmlElement, Y.XmlElement | null>,
  rowsAdded: ReadonlyMap<Y.XmlElement, Y.XmlElement | null>,
  request: string,
  cellFrom: (from: Y.XmlElement) => NodeJSON,
): void {
  const elementsIn = (parent: Y.XmlElement) =>
    parent.toArray().filter((child): child is Y.XmlElement => child instanceof Y.XmlElement);
  const proposalOf = (element: Y.XmlElement) =>
    readProposalAttribute(element.getAttribute(PROPOSAL_ATTRIBUTE));
  const columns = elementsIn(heading);
  let count = 0;
  const before = columns.map((cell) => (headingAdded.has(cell) ? null : count++));
  const cellWith = (proposal: ProposalAttribute, from: Y.XmlElement | undefined) => {
    const node: NodeJSON = from
      ? cellFrom(from)
      : { type: "tableCell", attrs: { colspan: 1, rowspan: 1 }, content: [{ type: "paragraph" }] };
    return createElement({ ...node, attrs: { ...node.attrs, [PROPOSAL_ATTRIBUTE]: proposal } });
  };
  for (const row of elementsIn(table)) {
    if (row === heading || shown.rows.has(row)) continue;
    if (rowsAdded.has(row)) {
      const moved = rowsAdded.get(row);
      const from = moved ? elementsIn(moved) : [];
      for (const [at, cell] of columns.entries()) {
        const proposal = proposalOf(cell);
        if (before[at] === null || shown.heading.has(cell) || !proposal) continue;
        row.insert(Math.min(at, row.length), [cellWith(proposal, from[at])]);
      }
      continue;
    }
    const cells = elementsIn(row);
    for (const [at, cell] of columns.entries()) {
      const proposal = proposalOf(cell);
      const place = before[at];
      if (proposal?.request !== request) continue;
      if (place === null) {
        const moved = headingAdded.get(cell);
        const from = moved ? cells[before[columns.indexOf(moved)] ?? -1] : undefined;
        row.insert(Math.min(at, row.length), [cellWith(proposal, from)]);
      } else if (proposal.kind === "delete" && place !== undefined) {
        const own = cells[place];
        if (own && !proposalOf(own)) setProposal(own, proposal);
      }
    }
  }
}
