import * as Y from "yjs";
import { takesOnlyAt } from "../../../shared/cellLists";
import type { Verification } from "../../../shared/verification";
import { billTableOf } from "./billTables";
import { numbersOfBlock } from "./citedNumbers";
import {
  layOutAsGiven,
  type SentenceContext,
  sectionsRead,
  sentenceContext,
  type TableLayout,
} from "./figureOccurrences";
import { fileLineContext } from "./fileTableFrame";
import { questionBeside } from "./formLines";
import { type LinkedDocument, linkedDocuments, type SavedFrom } from "./linkedDocuments";
import { clausesOfBlock } from "./namedClauses";
import { textOf } from "./readText";
import type { SelectedSentence } from "./sentences";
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
  /** The only values its cell can be given, where it has a list (#5137). */
  takesOnly?: readonly string[];
  /** The Documents saved from the pages it links to (#5152). */
  links?: LinkedDocument[];
}

export function contextReader(
  verification: Verification | null,
  tableCache: TableCache,
  title: string,
  savedFrom?: SavedFrom,
): (line: Pick<SelectedSentence, "element" | "from" | "to" | "text">) => LineContext {
  const perCellWorkbook = isPerCellWorkbook(verification);
  const workbookCells = workbookCellsOf(verification);
  const grids = new Map<Y.XmlElement, TableLayout>();
  const read = sectionsRead();
  const sumsOf = lineSumsReader(verification);
  const inNote = (element: Y.XmlElement): LineContext => {
    const { table, cell } = billTableOf(element) ?? {};
    const itsTable = cell?.parent?.parent;
    if (table?.isWithheld && itsTable instanceof Y.XmlElement) layOutAsGiven(itsTable, grids);
    return sentenceContext(element, grids, true, title, read);
  };
  const framed = (element: Y.XmlElement): LineContext =>
    perCellWorkbook
      ? workbookCellHeadings(element, workbookCells, tableCache)
      : verification === null
        ? inNote(element)
        : !verification.sheets
          ? fileLineContext(element, grids, title, read, tableCache)
          : {};
  return (line) => {
    const { element } = line;
    const sums = sumsOf(line);
    const row =
      verification && wholeRowOf({ element, text: textOf(element) }, verification, tableCache);
    const context = framed(element);
    const { above = "" } = context.frame ?? {};
    const question = perCellWorkbook ? "" : questionBeside(line, Boolean(row));
    const asked = !above.endsWith(question) && {
      frame: { ...context.frame, above: [above, question].filter(Boolean).join("\n") },
    };
    return {
      ...context,
      ...asked,
      ...(sums && { sums }),
      ...clausesOfBlock(element, row),
      ...numbersOfBlock(element, row),
      ...takesOnlyAt(verification?.workbook?.lists, context.cell),
      ...(!perCellWorkbook && linkedDocuments(line, row || null, savedFrom)),
    };
  };
}
