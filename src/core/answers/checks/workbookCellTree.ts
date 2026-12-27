/**
 * A Note's workbook cells as the shared reader walks them (`workbookCellLines`, #4021), and the
 * cell a paragraph after a cell's first belongs to.
 */
import * as Y from "yjs";
import {
  type CellTree,
  workbookCellBlockId,
  workbookCellLines,
} from "../../../shared/workbookCell";
import type { WorkbookRowCell } from "../../../shared/workbookTable";
import { BLOCK_ID_ATTRIBUTE } from "../../api";
import { isLeftOut } from "../../leftOut";
import { isFootnote } from "./footnotes";
import { holdsHole, wordsOf } from "./sentences";
import type { WorkbookCells } from "./verifyTables";

/** The table cell `element` is a line of, however deep in it (a list's item); null outside one and for a footnote's. */
export function cellAround(element: Y.XmlElement): Y.XmlElement | null {
  if (isFootnote(element)) return null;
  for (let node = element.parent; node instanceof Y.XmlElement; node = node.parent) {
    if (node.nodeName === "tableCell" || node.nodeName === "tableHeader") return node;
  }
  return null;
}

/**
 * The Block id a per-cell workbook's record knows `element`'s cell by, with `addresses` its cells
 * by Block id: any paragraph of a cell is a line of that cell (#4021). Any other keeps its own.
 */
export function cellBlockIdOf(
  element: Y.XmlElement,
  addresses?: Readonly<Record<string, string>>,
): string {
  const cell = cellAround(element);
  const known = cell ? workbookCellBlockId(cell, cellTree, addresses) : "";
  if (known !== "") return known;
  const own = element.getAttribute(BLOCK_ID_ATTRIBUTE);
  return typeof own === "string" ? own : "";
}

/**
 * A row's `cell` as a workbook's check reads it: a formula's value is left out when the workbook
 * doesn't say which cells are typed.
 */
export function rowCellOf(
  cell: unknown,
  workbook?: WorkbookCells,
  tree = cellTree,
): WorkbookRowCell {
  if (!(cell instanceof Y.XmlElement)) return { text: "", isFormula: false, isTyped: false };
  const blockId = workbookCellBlockId(cell, cellTree, workbook?.cells);
  const isFormula = workbook?.formulas.has(blockId) === true;
  const isTyped = workbook?.typed?.has(blockId) === true;
  const lines = workbook?.typed === null && isFormula ? null : workbookCellLines(cell, tree);
  return { text: lines?.text ?? "", head: lines?.head, isFormula, isTyped };
}

/** A Note's blocks as a workbook's cells are read from them (#4021). */
export const cellTree: CellTree<Y.XmlElement> = {
  children: (node) =>
    node.toArray().filter((child): child is Y.XmlElement => child instanceof Y.XmlElement),
  name: (node) => node.nodeName,
  attribute: (node, name) => node.getAttribute(name),
  words: (node) => wordsOf(node),
  holed: (node) => holdsHole(node),
};

/** The same with no words of what the User left out of what a model is given (ADR-0022). */
const givenCellTree: CellTree<Y.XmlElement> = {
  ...cellTree,
  words: (node) => (isLeftOut(node) ? "" : wordsOf(node)),
  holed: (node) => !isLeftOut(node) && holdsHole(node),
};

export const givenCellsOf = (
  row: Y.XmlElement,
  workbook?: WorkbookCells,
  omit?: ReadonlySet<Y.XmlElement>,
): WorkbookRowCell[] => {
  const tree = omit
    ? {
        ...givenCellTree,
        children: (node: Y.XmlElement) =>
          givenCellTree.children(node).filter((child) => !omit.has(child)),
        words: (node: Y.XmlElement) => (omit.has(node) ? "" : givenCellTree.words(node)),
        holed: (node: Y.XmlElement) => !omit.has(node) && givenCellTree.holed(node),
      }
    : givenCellTree;
  return row.toArray().map((each) => rowCellOf(each, workbook, tree));
};
