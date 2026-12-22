/** The lines a sheet's cells became in its check, by their place in its table. */
import * as Y from "yjs";
import { BLOCK_ID_ATTRIBUTE } from "../../api";
import type { SheetTable } from "./verifyWorkbook";

const paragraphIdOf = (cell: unknown): string | null => {
  const paragraph = cell instanceof Y.XmlElement ? cell.toArray()[0] : null;
  const id = paragraph instanceof Y.XmlElement ? paragraph.getAttribute(BLOCK_ID_ATTRIBUTE) : null;
  return typeof id === "string" ? id : null;
};

/**
 * The paragraph of each cell of the table as made into Blocks: `row` and `column` count from the
 * table's data rows and columns. Each row is read once: a Yjs element walks all its children for one.
 */
export function cellBlockIds(
  element: Y.XmlElement,
  table: SheetTable,
): {
  cell(row: number, column: number): string | null;
  heading(column: number): string | null;
} {
  const headerIdx = table.headed ? (table.headerRowIndex ?? 0) : -1;
  const rows = element
    .toArray()
    .map((row) => (row instanceof Y.XmlElement ? row.toArray().map(paragraphIdOf) : []));
  return {
    cell: (row, column) =>
      rows[headerIdx >= 0 && row >= headerIdx ? row + 1 : row]?.[column] ?? null,
    heading: (column) => rows[headerIdx]?.[column] ?? null,
  };
}
