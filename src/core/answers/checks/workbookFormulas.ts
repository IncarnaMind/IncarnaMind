/** What a workbook's check keeps of one sheet's formulas (#3278, #4972), each by its cell in the Note. */
import type * as Y from "yjs";
import type { FormulaDifference, FormulaLeftOut } from "../../../shared/verification";
import type { LeftOut } from "../../workbooks/leftOut";
import type { WorkbookSheet } from "../../workbooks/model";
import { cellName } from "../../workbooks/parse";
import { cellBlockId, type FormulaCheck, type SheetTable } from "./verifyWorkbook";

export function formulasToLookAt(
  grid: Y.XmlElement | undefined,
  { sheet, table, formulas }: { sheet: WorkbookSheet; table: SheetTable; formulas: FormulaCheck },
  leftOut: readonly LeftOut[],
  allSheets: boolean,
): { differs: FormulaDifference[]; leftOut: FormulaLeftOut[] } {
  const placeOf = (row: number, column: number) => {
    const blockId =
      grid &&
      cellBlockId(
        grid,
        table,
        table.rows.findIndex((each) => each.row === row),
        table.columns.indexOf(column),
      );
    const cell = cellName(row, column);
    return blockId ? [{ blockId, cell: allSheets ? `${sheet.name}!${cell}` : cell }] : [];
  };
  return {
    differs: formulas.differs.flatMap(({ row, column, saved, worked }) =>
      placeOf(row, column).map((place) => ({ ...place, saved, worked })),
    ),
    leftOut: leftOut
      .filter((each) => each.sheet === sheet)
      .flatMap(({ row, column, quote, figures, more }) =>
        placeOf(row, column).map((place) => ({ ...place, quote, figures, more })),
      ),
  };
}
