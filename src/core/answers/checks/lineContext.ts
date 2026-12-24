import type * as Y from "yjs";
import type { Verification } from "../../../shared/verification";
import { numbersOfBlock } from "./citedNumbers";
import {
  type SentenceContext,
  sectionsRead,
  sentenceContext,
  type TableLayout,
} from "./figureOccurrences";
import { fileLineContext } from "./fileTableFrame";
import { clausesOfBlock } from "./namedClauses";
import { textOf } from "./readText";
import { isPerCellWorkbook, workbookCellsOf } from "./standing";
import { type LineSums, lineSumsReader } from "./tableTotals";
import { type TableCache, wholeRowOf, workbookCellHeadings } from "./verifyTables";

export interface LineContext extends SentenceContext {
  cell?: string;
  /** What the rows above its totals add to (#2994). */
  sums?: LineSums;
  /** What stands at the clauses its Block names, for a report on them to be told from an older one (#5090). */
  clauses?: string[];
  /** What the numbers its Block cites stand for, for the same (#5143). */
  numbers?: string[];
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
    const row =
      verification && wholeRowOf({ element, text: textOf(element) }, verification, tableCache);
    return {
      ...framed(element),
      ...(sums && { sums }),
      ...clausesOfBlock(element, row),
      ...numbersOfBlock(element, row),
    };
  };
}
