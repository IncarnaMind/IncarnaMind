import * as Y from "yjs";
import { join } from "../../documents/tableCells";
import { paragraphOf, rowCellsOf, wordsOf } from "./sentences";
import type { WorkbookCells } from "./verifyTables";

export interface TableGridHeadings {
  headings: string[];
  cellColumns: Map<Y.XmlElement, readonly number[]>;
  /** A sheet's title and unit rows, which stand over its headings and under none. */
  overHeadings: ReadonlySet<Y.XmlElement>;
}

export const spanOf = (cell: Y.XmlElement, attr: "colspan" | "rowspan"): number => {
  const value = Number(cell.getAttribute(attr));
  return Number.isInteger(value) && value > 1 ? value : 1;
};

/**
 * Column headings across leading `tableHeader` rows and each row's cells' starting grid columns,
 * respecting `colspan` and `rowspan` so merged cells pair with the right column heading.
 */
export function tableGridHeadings(
  rows: readonly Y.XmlElement[],
  workbook?: WorkbookCells,
): TableGridHeadings {
  const occupied: boolean[][] = [];
  const cellColumns = new Map<Y.XmlElement, readonly number[]>();
  const headerPlacements: { text: string; col: number; colspan: number; rowspan: number }[][] = [];
  const before = new Set<Y.XmlElement>();
  let inHeader = true;
  let width = 0;

  rows.forEach((row, r) => {
    const cells = row
      .toArray()
      .filter((each): each is Y.XmlElement => each instanceof Y.XmlElement);
    const cols: number[] = [];
    const headerCells: { text: string; col: number; colspan: number; rowspan: number }[] = [];
    const allHeaders = cells.length > 0 && cells.every((cell) => cell.nodeName === "tableHeader");
    if (!allHeaders) {
      if (workbook !== undefined && headerPlacements.length === 0) before.add(row);
      else inHeader = false;
    }
    const texts = inHeader && allHeaders ? rowCellsOf(row, workbook).map((each) => each.text) : [];
    const rowOccupied = occupied[r] ?? [];
    occupied[r] = rowOccupied;
    let col = 0;
    cells.forEach((cell, index) => {
      while (rowOccupied[col]) col++;
      const colspan = spanOf(cell, "colspan");
      const rowspan = spanOf(cell, "rowspan");
      cols.push(col);
      if (inHeader && allHeaders) {
        headerCells.push({ text: texts[index] ?? "", col, colspan, rowspan });
      }
      for (let down = 0; down < rowspan; down++) {
        const line = occupied[r + down] ?? [];
        occupied[r + down] = line;
        for (let across = 0; across < colspan; across++) line[col + across] = true;
      }
      col += colspan;
      if (col > width) width = col;
    });
    cellColumns.set(row, cols);
    if (inHeader && allHeaders) headerPlacements.push(headerCells);
  });

  const headings = Array.from({ length: width }, () => "");
  for (const row of headerPlacements) {
    for (const { text, col, colspan } of row) {
      const trimmed = text.trim();
      if (!trimmed) continue;
      for (let across = 0; across < colspan; across++) {
        const at = col + across;
        if (at < width) headings[at] = join(headings[at] ?? "", trimmed);
      }
    }
  }
  return { headings, cellColumns, overHeadings: before };
}

/** First cell's trimmed plain text, for quick section-row checks. */
export function firstCellText(row: Y.XmlElement): string {
  const first = paragraphOf(row.toArray()[0]);
  return first ? wordsOf(first).trim() : "";
}
