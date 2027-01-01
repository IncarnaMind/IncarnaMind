import type * as Y from "yjs";
import { takesOnlyAt } from "../../../shared/cellLists";
import type { Verification } from "../../../shared/verification";
import { numbersOfBlock } from "./citedNumbers";
import { type SectionOpening, sectionOpeningOf } from "./contextFlow";
import { notesForLine, type SectionMarkerIndex, tableNoteUnder } from "./contextNotes";
import {
  givenLayouts,
  outsideTable,
  type SentenceContext,
  sectionsRead,
  sentenceContext,
} from "./figureOccurrences";
import { fileLineContext } from "./fileTableFrame";
import { questionBeside } from "./formLines";
import { type LinkedDocument, linkedDocuments, type SavedFrom } from "./linkedDocuments";
import { clausesOfBlock } from "./namedClauses";
import type { OutsideWallGate, OutsideWallOmit } from "./outsideWall";
import { textOf } from "./readText";
import type { SelectedSentence } from "./sentences";
import { slideLineContext } from "./slideFrames";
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
  /** Opening paragraph of this line's section, attached to the frame only when the section spans lists. */
  sectionOpening?: SectionOpening;
}

interface ExtrasCache {
  tableNotes: Map<Y.XmlElement, string>;
  sectionOpenings: Map<Y.XmlElement | null, SectionOpening | null>;
  headings: Map<Y.XmlElement, Y.XmlElement | null>;
  markerNotes: Map<Y.XmlElement | null, SectionMarkerIndex>;
}

const newExtrasCache = (): ExtrasCache => ({
  tableNotes: new Map(),
  sectionOpenings: new Map(),
  headings: new Map(),
  markerNotes: new Map(),
});

const unitsByTable = new WeakMap<TableCache, UnitLinesCache>();
const extrasByTable = new WeakMap<TableCache, ExtrasCache>();

export interface ContextReader {
  (line: Pick<SelectedSentence, "element" | "from" | "to" | "text">): LineContext;
  /** Whether `element`'s frame carries `opening` lines, without reading unit lines or clauses. */
  hasOpening(element: Y.XmlElement): boolean;
}

export function contextReader(
  verification: Verification | null,
  tableCache: TableCache,
  title: string,
  savedFrom?: SavedFrom,
  omit?: OutsideWallOmit,
  gate?: OutsideWallGate | null,
): ContextReader {
  const perCellWorkbook = isPerCellWorkbook(verification);
  const workbookCells = workbookCellsOf(verification);
  const grids = givenLayouts(omit?.elements);
  const read = sectionsRead(true, omit?.elements);
  const shareable = !omit && (!gate || gate.seesAllDocuments);
  const extras = shareable ? (extrasByTable.get(tableCache) ?? newExtrasCache()) : newExtrasCache();
  if (shareable) extrasByTable.set(tableCache, extras);
  const units = omit ? unitLinesCache() : (unitsByTable.get(tableCache) ?? unitLinesCache());
  if (!omit) unitsByTable.set(tableCache, units);
  const lineCache = new Map<object, LineContext>();
  const openingCache = new Map<Y.XmlElement, boolean>();
  const sumsOf = lineSumsReader(verification);
  const framed = (element: Y.XmlElement): LineContext =>
    perCellWorkbook
      ? workbookCellHeadings(element, workbookCells, tableCache)
      : verification === null
        ? sentenceContext(element, grids, true, title, read)
        : verification.slides
          ? slideLineContext(element, verification, grids, title, read, tableCache)
          : !verification.sheets
            ? fileLineContext(element, grids, title, read, tableCache)
            : {};
  const readContext = ((
    line: Pick<SelectedSentence, "element" | "from" | "to" | "text">,
  ): LineContext => {
    const cached = lineCache.get(line);
    if (cached !== undefined) return cached;
    const { element } = line;
    const sums = sumsOf(line);
    const row =
      verification && wholeRowOf({ element, text: textOf(element) }, verification, tableCache);
    const context = framed(element);
    const { above = "" } = context.frame ?? {};
    const aboveLines = above === "" ? [] : above.split("\n");
    const sectionUnits =
      !perCellWorkbook && !verification?.slides ? ownSectionUnitLines(line, true, units, omit) : [];
    const extraUnits =
      sectionUnits.length > 0 && hasFigure(row || line.text)
        ? sectionUnits.filter((unit) => !aboveLines.includes(unit))
        : [];
    const withUnits = [above, ...extraUnits].filter(Boolean).join("\n");
    const question = perCellWorkbook ? "" : questionBeside(line, Boolean(row), omit?.elements);
    const nextAbove = !withUnits.endsWith(question)
      ? [withUnits, question].filter(Boolean).join("\n")
      : withUnits;
    const outer = outsideTable(element);
    const tableNote =
      !perCellWorkbook && !verification?.sheets && outer.nodeName === "table"
        ? tableNoteUnder(outer, verification, extras.tableNotes, omit, gate) || undefined
        : undefined;
    const notes =
      !perCellWorkbook && !verification?.sheets
        ? notesForLine(
            line,
            row || null,
            tableNote,
            verification,
            extras.headings,
            extras.markerNotes,
            omit,
            gate,
          )
        : undefined;
    const sectionOpening =
      !perCellWorkbook && !verification?.sheets
        ? (sectionOpeningOf(
            element,
            verification,
            title,
            extras.sectionOpenings,
            extras.headings,
            omit,
            gate,
          ) ?? undefined)
        : undefined;
    const mergedFrame =
      nextAbove !== above || tableNote !== undefined || notes !== undefined
        ? {
            ...context.frame,
            ...(nextAbove !== above && { above: nextAbove }),
            ...(tableNote !== undefined && { tableNote }),
            ...(notes !== undefined && { notes }),
          }
        : context.frame;
    const result: LineContext = {
      ...context,
      ...(mergedFrame !== undefined && { frame: mergedFrame }),
      ...(sectionOpening !== undefined && { sectionOpening }),
      ...(sums && { sums }),
      ...clausesOfBlock(element, row),
      ...numbersOfBlock(element, row),
      ...takesOnlyAt(verification?.workbook?.lists, context.cell),
      ...(!perCellWorkbook && linkedDocuments(line, row || null, savedFrom)),
    };
    lineCache.set(line, result);
    return result;
  }) as ContextReader;
  readContext.hasOpening = (element) => {
    const cached = openingCache.get(element);
    if (cached !== undefined) return cached;
    const has = framed(element).frame?.opening !== undefined;
    openingCache.set(element, has);
    return has;
  };
  return readContext;
}
