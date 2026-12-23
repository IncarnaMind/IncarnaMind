import type * as Y from "yjs";
import type { Verification } from "../../../shared/verification";
import {
  type SentenceContext,
  sectionsRead,
  sentenceContext,
  type TableLayout,
} from "./figureOccurrences";
import { fileLineContext } from "./fileTableFrame";
import { isPerCellWorkbook, workbookCellsOf } from "./standing";
import { type LineSums, lineSumsReader } from "./tableTotals";
import { type TableCache, workbookCellHeadings } from "./verifyTables";

export interface LineContext extends SentenceContext {
  cell?: string;
  /** What the rows above its totals add to (#2994). */
  sums?: LineSums;
}

export function contextReader(
  verification: Verification | null,
  tableCache: TableCache,
  title: string,
): (element: Y.XmlElement) => LineContext {
  const perCellWorkbook = isPerCellWorkbook(verification);
  const workbookCells = workbookCellsOf(verification);
  const grids = new Map<Y.XmlElement, TableLayout>();
  const read = sectionsRead();
  const sumsOf = lineSumsReader(verification);
  const framed = (element: Y.XmlElement): LineContext =>
    perCellWorkbook
      ? workbookCellHeadings(element, workbookCells, tableCache)
      : verification === null
        ? sentenceContext(element, grids, true, title, read)
        : !verification.sheets
          ? fileLineContext(element, grids, title, read, tableCache)
          : {};
  return (element) => {
    const sums = sumsOf(element);
    return { ...framed(element), ...(sums && { sums }) };
  };
}
