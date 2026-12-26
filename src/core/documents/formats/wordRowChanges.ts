import type { NodeJSON } from "../../../shared/blockJson";
import { INLINE_NODES, NODE_CHARACTER, targetHash } from "../../../shared/proposals";
import {
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  WORD_ATOM_NODE,
  WORD_CHANGE_ID,
  type WordChangeRequest,
} from "../../api";
import type { XmlElement } from "./xml";

/** A Block's text as a Proposal's target reads it: inline nodes as `NODE_CHARACTER`. */
export const nodeTargetText = (node: NodeJSON): string =>
  node.type === "text"
    ? (node.text ?? "")
    : INLINE_NODES.has(node.type) || node.type === WORD_ATOM_NODE
      ? NODE_CHARACTER
      : (node.content ?? []).map(nodeTargetText).join("");

/**
 * Turns a Word table row's tracked deletion (`w:trPr > w:del`) into a row-level Proposal on
 * `rowNode`, stripping redundant inner deletion marks by the same author so the row appears as one
 * tracked removal in the Note (#5192).
 */
export function absorbDeletedRow(
  rowNode: NodeJSON,
  del: XmlElement,
  place: string,
  changes: Map<string, WordChangeRequest>,
  requestOf: (element: XmlElement) => WordChangeRequest,
): void {
  const id = `${WORD_CHANGE_ID}${place}`;
  const req = requestOf(del);
  changes.set(id, req);

  const insertRequests = new Set<string>();
  const scan = (node: NodeJSON) => {
    if (node.type === "table") return;
    const attr = node.attrs?.[PROPOSAL_ATTRIBUTE] as Record<string, unknown> | undefined;
    if (attr?.kind === "insert" && typeof attr.request === "string")
      insertRequests.add(attr.request);
    for (const mark of node.marks ?? []) {
      if (mark.type === PROPOSAL_INSERT_MARK && typeof mark.attrs?.request === "string")
        insertRequests.add(mark.attrs.request);
    }
    for (const child of node.content ?? []) scan(child);
  };
  for (const cell of rowNode.content ?? []) scan(cell);

  const removedRequests = new Set<string>();
  const strip = (node: NodeJSON) => {
    if (node.type === "table") return;
    if (node.type === "text" && node.marks) {
      const rest = node.marks.filter((mark) => {
        if (mark.type !== PROPOSAL_DELETE_MARK) return true;
        const innerReq = typeof mark.attrs?.request === "string" ? mark.attrs.request : null;
        if (
          innerReq &&
          !insertRequests.has(innerReq) &&
          changes.get(innerReq)?.author === req.author
        ) {
          removedRequests.add(innerReq);
          return false;
        }
        return true;
      });
      if (rest.length > 0) node.marks = rest;
      else delete node.marks;
    } else if (node.type === "hardBreak" && node.attrs) {
      const attr = node.attrs[PROPOSAL_ATTRIBUTE] as Record<string, unknown> | undefined;
      const innerReq = typeof attr?.request === "string" ? attr.request : null;
      if (
        attr?.kind === "delete" &&
        innerReq &&
        !insertRequests.has(innerReq) &&
        changes.get(innerReq)?.author === req.author
      ) {
        removedRequests.add(innerReq);
        delete node.attrs[PROPOSAL_ATTRIBUTE];
      }
    }
    for (const child of node.content ?? []) strip(child);
  };
  for (const cell of rowNode.content ?? []) strip(cell);
  for (const innerReq of removedRequests) changes.delete(innerReq);

  rowNode.attrs = {
    ...rowNode.attrs,
    [PROPOSAL_ATTRIBUTE]: {
      id,
      request: id,
      target: targetHash(nodeTargetText(rowNode)),
      kind: "delete",
    },
  };
}
