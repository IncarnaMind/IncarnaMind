/**
 * Helpers for keeping hidden and newly added table rows aligned while an earlier proposal of the
 * same request is waiting (#3958).
 */
import * as Y from "yjs";
import type { NodeJSON } from "../../shared/blockJson";
import { pendingProposals, readProposalAttribute } from "../../shared/proposals";
import { createElement } from "../answers/blocks";
import { PROPOSAL_ATTRIBUTE, type ProposalAttribute } from "../api";
import { setProposal } from "../proposals/write";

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
