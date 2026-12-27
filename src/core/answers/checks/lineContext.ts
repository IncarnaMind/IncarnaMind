import type * as Y from "yjs";
import { takesOnlyAt } from "../../../shared/cellLists";
import type { Verification } from "../../../shared/verification";
import { numbersOfBlock } from "./citedNumbers";
import {
  givenLayouts,
  type SentenceContext,
  sectionsRead,
  sentenceContext,
} from "./figureOccurrences";
import { fileLineContext } from "./fileTableFrame";
import { questionBeside } from "./formLines";
import { type LinkedDocument, linkedDocuments, type SavedFrom } from "./linkedDocuments";
import { clausesOfBlock } from "./namedClauses";
import type { OutsideWallOmit } from "./outsideWall";
import { textOf } from "./readText";
import type { SelectedSentence } from "./sentences";
import { isPerCellWorkbook, workbookCellsOf } from "./standing";
import { type LineSums, lineSumsReader } from "./tableTotals";
import {
  hasFigure,
  ownSectionUnitLines,
  type UnitLinesCache,
  unitLinesCache,
} from "./unitLinesAbove";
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

const figuresByTable = new WeakMap<TableCache, Map<string, boolean>>();
const unitsByTable = new WeakMap<TableCache, UnitLinesCache>();

export function contextReader(
  verification: Verification | null,
  tableCache: TableCache,
  title: string,
  savedFrom?: SavedFrom,
  omit?: OutsideWallOmit,
): (line: Pick<SelectedSentence, "element" | "from" | "to" | "text">) => LineContext {
  const perCellWorkbook = isPerCellWorkbook(verification);
  const workbookCells = workbookCellsOf(verification);
  const grids = givenLayouts(omit?.elements);
  const read = sectionsRead(true, omit?.elements);
  const units = omit ? unitLinesCache() : (unitsByTable.get(tableCache) ?? unitLinesCache());
  if (!omit) unitsByTable.set(tableCache, units);
  const figures = figuresByTable.get(tableCache) ?? new Map<string, boolean>();
  figuresByTable.set(tableCache, figures);
  const hasFigures = (text: string): boolean => {
    const known = figures.get(text);
    if (known !== undefined) return known;
    const found = hasFigure(text);
    figures.set(text, found);
    return found;
  };
  const sumsOf = lineSumsReader(verification);
  const framed = (element: Y.XmlElement): LineContext =>
    perCellWorkbook
      ? workbookCellHeadings(element, workbookCells, tableCache)
      : verification === null
        ? sentenceContext(element, grids, true, title, read)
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
    const aboveLines = above === "" ? [] : above.split("\n");
    const extraUnits =
      !perCellWorkbook && !verification?.slides && hasFigures(row || line.text)
        ? ownSectionUnitLines(line, true, units, omit).filter((unit) => !aboveLines.includes(unit))
        : [];
    const withUnits = [above, ...extraUnits].filter(Boolean).join("\n");
    const question = perCellWorkbook ? "" : questionBeside(line, Boolean(row), omit?.elements);
    const nextAbove = !withUnits.endsWith(question)
      ? [withUnits, question].filter(Boolean).join("\n")
      : withUnits;
    const asked = nextAbove !== above && { frame: { ...context.frame, above: nextAbove } };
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
