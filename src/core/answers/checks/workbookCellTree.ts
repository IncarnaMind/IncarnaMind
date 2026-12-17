/**
 * A Note's workbook cells as the shared reader walks them (`workbookCellLines`, #4021), and the
 * cell a paragraph after a cell's first belongs to.
 */
import * as Y from "yjs";
import type { CellTree } from "../../../shared/workbookCell";
import { BLOCK_ID_ATTRIBUTE } from "../../api";
import { paragraphOf, wordsOf } from "./sentences";

/** The table cell `element` is a line of, however deep in it (a list's item); null outside one. */
export function cellAround(element: Y.XmlElement): Y.XmlElement | null {
  for (let node = element.parent; node instanceof Y.XmlElement; node = node.parent) {
    if (node.nodeName === "tableCell" || node.nodeName === "tableHeader") return node;
  }
  return null;
}

/**
 * The Block id a per-cell workbook's record knows `element`'s cell by: any paragraph of a cell
 * after its first is a further line of that cell (#4021). Any other paragraph keeps its own.
 */
export function cellBlockIdOf(element: Y.XmlElement): string {
  const first = paragraphOf(cellAround(element))?.getAttribute(BLOCK_ID_ATTRIBUTE);
  if (typeof first === "string" && first !== "") return first;
  const own = element.getAttribute(BLOCK_ID_ATTRIBUTE);
  return typeof own === "string" ? own : "";
}

/** A Note's blocks as a workbook's cells are read from them (#4021). */
export const cellTree: CellTree<Y.XmlElement> = {
  children: (node) =>
    node.toArray().filter((child): child is Y.XmlElement => child instanceof Y.XmlElement),
  name: (node) => node.nodeName,
  attribute: (node, name) => node.getAttribute(name),
  words: (node) => wordsOf(node),
};
