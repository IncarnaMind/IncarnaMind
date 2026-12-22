import * as Y from "yjs";
import { nodePiece } from "../../../shared/inlineText";
import { perBlockText } from "../../../shared/memo";
import { checksWorkbook, matchesClaim, type Verification } from "../../../shared/verification";
import { WORD_ATOM_NODE } from "../../api";
import { isFootnote } from "./footnotes";
import type { SelectedSentence } from "./sentences";
import { cellAround } from "./workbookCellTree";

const hasOneColumn = perBlockText((table: Y.XmlElement) =>
  // A row whose only cell goes on from the row above holds none.
  table.toArray().every((row) => row instanceof Y.XmlElement && row.length <= 1),
);

/**
 * Whether a line stands in a box: a table of one column, whose text a file's check reads as
 * ordinary paragraphs, as nothing beside a cell says what it is (#4967). A workbook's column is
 * still read by its cells.
 */
export function inTextBox(element: Y.XmlElement): boolean {
  const table = cellAround(element)?.parent?.parent;
  if (!(table instanceof Y.XmlElement) || !hasOneColumn(table)) return false;
  return table.doc === null || !checksWorkbook(table.doc);
}

/**
 * Whether the file's check read the line and found no claim in it. A box's lines were never read
 * by a check stored before #4967, nor a footnote's by one before #4978, so their absence among its
 * claims says nothing of them.
 */
export const foundNoClaimIn = (line: SelectedSentence, { claims }: Verification): boolean =>
  claims !== null &&
  !inTextBox(line.element) &&
  !isFootnote(line.element) &&
  !matchesClaim(line, claims);

/** Whether a table row holds something no words here say: it isn't asked, as a sentence with it isn't. */
export function rowHoldsHole(row: Y.XmlElement): boolean {
  for (const node of row.createTreeWalker(
    (each) => each instanceof Y.XmlElement && each.nodeName === WORD_ATOM_NODE,
  )) {
    if (!(node instanceof Y.XmlElement)) continue;
    const piece = nodePiece(node.nodeName, node.getAttributes(), { from: 0, to: 1 });
    if (piece.kind === "atom" && piece.hole) return true;
  }
  return false;
}
