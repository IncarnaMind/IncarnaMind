import type * as Y from "yjs";
import type { SourceGrid } from "../../../shared/charts";
import { dashGivesNoFigure, isDash } from "../../../shared/dashCells";
import { isFormLabel } from "../../../shared/formTable";
import { isShortRowName } from "../../../shared/rowNames";
import { verificationOf } from "../../../shared/verification";
import { tableStructureOf } from "./tableStructure";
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
  /**
   * Whether `element` is a form's question beside its answer, or its row's number (#5137), where
   * each cell is asked about by itself: a checked workbook's or a Note's.
   */
  isFormLabel(element: Y.XmlElement): boolean;
  isRowName(element: Y.XmlElement): boolean;
}

export function tableReading(doc: Y.Doc | null, noteRows = true): TableReading {
  let known: { workbook: boolean; note: boolean } | undefined;
  const kind = () => {
    if (known === undefined) {
      const verification = doc ? verificationOf(doc) : null;
      const workbook = verification?.workbook;
      known = {
        workbook: workbook?.typedBlocks !== undefined && workbook.cells !== undefined,
        note: !verification,
      };
    }
    return known;
  };
  const perCellWorkbook = () => kind().workbook;
  return {
    perCellWorkbook,
    isNoFigure: (element, text) =>
      isDash(text) && perCellWorkbook() && inItsTable(element, dashGivesNoFigure),
    isFormLabel: (element) =>
      cellAround(element) !== null &&
      (perCellWorkbook() || kind().note) &&
      inItsTable(element, isFormLabel),
    isRowName: (element) =>
      noteRows &&
      cellAround(element) !== null &&
      kind().note &&
      inItsTable(element, isShortRowName),
  };
}

function inItsTable(
  element: Y.XmlElement,
  holds: (grid: SourceGrid, row: number, cell: number) => boolean,
): boolean {
  const cell = cellAround(element);
  const row = cell?.parent;
  const table = row?.parent;
  if (!cell || !row || !table) return false;
  const { grid, rowIndex, cellIndex } = tableStructureOf(table as Y.XmlElement);
  const at = rowIndex.get(row as Y.XmlElement);
  const column = cellIndex.get(cell);
  return at !== undefined && column !== undefined && holds(grid, at, column);
}
