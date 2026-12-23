import type * as Y from "yjs";
import type { Verification } from "../../shared/verification";
import { workbookCellClaim } from "../../shared/workbookTable";
import { cellHeadings, type TableLayout } from "../answers/checks/figureOccurrences";
import { workbookCellsOf } from "../answers/checks/standing";
import { createTableCache, tableClaim } from "../answers/checks/verifyTables";

/**
 * How a record lists a sentence of a table, so its reader finds the cell (#5062): the whole row
 * where the row was checked as one (`wholeRow`, or a file's own check), else the cell under its
 * row's name and column's heading. Nothing for a sentence in no table, or that names its row.
 */
export function tableLinesOf(verification: Verification | null) {
  const workbook = workbookCellsOf(verification);
  const tables = createTableCache();
  const layouts = new Map<Y.XmlElement, TableLayout>();
  return (
    element: Y.XmlElement | undefined,
    text: string,
    wholeRow = verification !== null,
  ): { line?: string } => {
    if (!element) return {};
    const claimed = wholeRow ? tableClaim({ element, text }, workbook, tables) : null;
    if (claimed && claimed !== "not-a-claim") return { line: claimed.claim };
    const { row = "", column = "" } = cellHeadings(element, layouts);
    return row || column ? { line: workbookCellClaim(text, row, column) } : {};
  };
}
