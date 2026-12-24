import type * as Y from "yjs";
import { dashGivesNoFigure, isDash } from "../../../shared/dashCells";
import { verificationOf } from "../../../shared/verification";
import { tableStructureOf } from "./figureOccurrences";
import { cellAround } from "./workbookCellTree";

/** How the checks read a Note's tables, its record read once for all their cells. */
export interface TableReading {
  /** Each cell of a checked workbook is a claim of its own (#3920). */
  perCellWorkbook(): boolean;
  /**
   * Whether `text` in `element` is a checked workbook's dash that only says there is no figure.
   * Any other file's table is asked about by the row, which its first cell stands for.
   */
  isNoFigure(element: Y.XmlElement, text: string): boolean;
}

export function tableReading(doc: Y.Doc | null): TableReading {
  let known: boolean | undefined;
  const perCellWorkbook = () => {
    if (known === undefined) {
      const workbook = doc ? verificationOf(doc)?.workbook : undefined;
      known = workbook?.typedBlocks !== undefined && workbook.cells !== undefined;
    }
    return known;
  };
  return {
    perCellWorkbook,
    isNoFigure: (element, text) => isDash(text) && perCellWorkbook() && givesNoFigure(element),
  };
}

function givesNoFigure(element: Y.XmlElement): boolean {
  const cell = cellAround(element);
  const row = cell?.parent;
  const table = row?.parent;
  if (!cell || !row || !table) return false;
  const { grid, rowIndex, cellIndex } = tableStructureOf(table as Y.XmlElement);
  const at = rowIndex.get(row as Y.XmlElement);
  const column = cellIndex.get(cell);
  return at !== undefined && column !== undefined && dashGivesNoFigure(grid, at, column);
}
