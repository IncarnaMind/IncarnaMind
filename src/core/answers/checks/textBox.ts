import * as Y from "yjs";
import { perBlockText } from "../../../shared/memo";
import { checksWorkbook, matchesClaim, type Verification } from "../../../shared/verification";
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
