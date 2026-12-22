/**
 * The Passages that give a workbook cell's row and column another figure than the cell has (#4232).
 * A Document's best-ranked Passage often only names the row, or agrees; the one that corrects the
 * figure ranks below it, and a check that never sees it calls a wrong figure Supported.
 */
import { isPeriod } from "../../shared/periods";
import { keywordTerms } from "../documents/keywords";
import type { AgentCheckFrame, AgentCheckSentence } from "./access";
import { CHECK_SEARCHED_PASSAGES } from "./diversePassages";
import {
  FIGURE,
  fromHeading,
  headingAbove,
  holds,
  type PassageStatements,
  type Statement,
  titleOf,
  YEAR,
} from "./passageStatements";
import { workbookFigureOf } from "./workbookFigureForms";
import { around } from "./workbookFigurePassages";
import type {
  FormattedPassageWithSpan,
  ResolveWorkbookPassagesDeps,
  WorkbookPassageCandidate,
} from "./workbookRowPassages";

interface Span {
  readonly start: number;
  readonly end: number;
}

interface OtherFigure {
  readonly at: Span;
  readonly given: Statement;
  /** Whether the cell's own figure stands beside it, as in "first reported 14, corrected to 1,014". */
  readonly besideOwn: boolean;
}

export interface OtherFigureFinder {
  /** The words of the cell's row label. */
  readonly row: readonly string[];
  /** The first figure a Passage gives the cell's row and column beside the cell's own. */
  find(statements: readonly Statement[]): OtherFigure | null;
}

const UNITS = /[(（][^)）]*[)）]/g;

const PERCENT = /^\s*(?:[%％]|per\s?cent|pct)/i;

const plain = (figure: string): string => figure.replaceAll(",", "");

/**
 * The words of the sheet's and the table's own names, for a column named only by a period ("2024"),
 * which doesn't say what its figures are. Null for a column that does.
 */
function measureOf(
  { column = "", cell = "" }: AgentCheckSentence,
  frame: AgentCheckFrame | undefined,
): string[] | null {
  const levels = column
    .replace(UNITS, " ")
    .split(" · ")
    .filter((level) => level.trim() !== "");
  if (!levels.every((level) => isPeriod(level))) return null;
  const headers = new Set(keywordTerms(frame?.headers ?? ""));
  const sheet = cell.slice(0, Math.max(0, cell.lastIndexOf("!")));
  return keywordTerms([sheet, frame?.heading, frame?.table].filter(Boolean).join(" ")).filter(
    (term) => !headers.has(term) && !/^\d+$/.test(term),
  );
}

const holdsAny = (words: string, terms: readonly string[]): boolean =>
  terms.some((term) =>
    [term, `${term}s`, term.replace(/s$/, "")].some((form) => words.includes(` ${form} `)),
  );

/**
 * What finds another figure for a cell; null for a cell without a row label or a figure, or whose
 * row and column don't say what the figure is of.
 */
export function otherFigureFinder(
  sentence: AgentCheckSentence,
  frame: AgentCheckFrame | undefined,
): OtherFigureFinder | null {
  const row = keywordTerms(sentence.row ?? "");
  const column = keywordTerms((sentence.column ?? "").replace(UNITS, " "));
  const own = sentence.text.match(FIGURE)?.map(plain) ?? [];
  if (row.length === 0 || column.length === 0 || own.length !== 1) return null;
  const measure = measureOf(sentence, frame)?.filter((term) => !row.includes(term));
  if (measure?.length === 0) return null;
  const namesColumn = (words: string) =>
    holds(words, column) && (measure === undefined || holdsAny(words, measure));
  const figure = workbookFigureOf(sentence.text);
  const named = new Set(
    [...(sentence.row ?? "").matchAll(FIGURE), ...(sentence.column ?? "").matchAll(FIGURE)].map(
      ([each]) => plain(each),
    ),
  );
  const isOwn = (text: string, at: Span) => {
    if (plain(text.slice(at.start, at.end)) === own[0]) return true;
    const form = figure?.find(text.slice(at.start, at.end + 10));
    return form?.start === 0;
  };
  const isPercent = /[%％]/.test(sentence.text);
  const isShare = isPercent || Number(own[0]) < 1;
  /** A rate says nothing of an amount, nor an amount of a rate. */
  const isSameKind = (statement: Statement, { text, end }: { text: string; end: number }) =>
    PERCENT.test(statement.text.slice(end, end + 10))
      ? isShare
      : !isPercent || Number(plain(text)) < 1;
  const figuresIn = (statement: Statement) =>
    [...statement.text.matchAll(FIGURE)]
      .map(({ 0: text, index }) => ({ text, start: index, end: index + text.length }))
      .filter(
        (each) =>
          plain(each.text) === own[0] ||
          (!named.has(plain(each.text)) && !YEAR.test(each.text) && isSameKind(statement, each)),
      );
  const find = (statements: readonly Statement[]): OtherFigure | null => {
    let beside: OtherFigure | null = null;
    for (const [at, statement] of statements.entries()) {
      if (!holds(statement.words, row)) continue;
      const next = statements[at + 1];
      const isTitle =
        next !== undefined && statement.isHeading && figuresIn(statement).length === 0;
      const given = isTitle ? next : statement;
      if (!namesColumn(isTitle ? statement.words + next.words : statement.words)) continue;
      const figures = figuresIn(given);
      const other = figures.find((each) => !isOwn(given.text, each));
      if (!other) continue;
      const found = {
        at: { start: given.start + other.start, end: given.start + other.end },
        given,
      };
      if (!figures.some((each) => isOwn(given.text, each))) return { ...found, besideOwn: false };
      beside ??= { ...found, besideOwn: true };
    }
    return beside;
  };
  return { row, find };
}

/** A Passage that gives a cell another figure: the part to show, and the place of the words that do. */
export interface CorrectingPassage<P> {
  readonly passage: P;
  readonly shown: Span;
  readonly location: string | null | undefined;
}

/**
 * Of `candidates`, best first, the Passages in which `finder` finds the cell another figure that
 * `selected` doesn't already show: one of a Document, those without the cell's own figure first,
 * and at most `CHECK_SEARCHED_PASSAGES`.
 */
export function otherFigurePassages<P extends WorkbookPassageCandidate>(
  finder: OtherFigureFinder | null,
  candidates: readonly P[],
  selected: readonly FormattedPassageWithSpan[],
  statements: PassageStatements<P>,
  locationOf: (passage: P, quote: string) => string | null | undefined,
): CorrectingPassage<P>[] {
  if (!finder) return [];
  const correcting = new Map<string, { passage: P; found: OtherFigure }>();
  const beside = new Map<string, { passage: P; found: OtherFigure }>();
  const seen = new Set<string>();
  for (const passage of candidates) {
    if (seen.has(passage.passageId)) continue;
    seen.add(passage.passageId);
    const found = finder.find(statements.of(passage));
    if (!found) continue;
    const kept = found.besideOwn ? beside : correcting;
    if (!kept.has(passage.documentId)) kept.set(passage.documentId, { passage, found });
  }
  const spanOf = new Map(selected.map(({ passage, span }) => [passage.passageId, span]));
  const other = [...beside.values()].filter(({ passage }) => !correcting.has(passage.documentId));
  return [...correcting.values(), ...other]
    .filter(({ passage, found: { at } }) => {
      const span = spanOf.get(passage.passageId);
      return !span || at.start < span.start || at.end > span.end;
    })
    .slice(0, CHECK_SEARCHED_PASSAGES)
    .map(({ passage, found }) => {
      const location = locationOf(passage, found.given.text);
      const shown = around(passage.text ?? "", (found.at.start + found.at.end) / 2);
      const heading = headingAbove(statements.of(passage), found.given.start);
      const isLabelled = heading === undefined || location?.includes(titleOf(heading)) === true;
      const start = isLabelled ? shown.start : fromHeading(statements.of(passage), shown.start);
      return { passage, shown: { start, end: shown.end }, location };
    });
}

/**
 * `formatWindow` for a part of a Passage that names, in its place, the heading the part is under
 * where neither the place nor the part does: a PDF's or a plain text's place is a page or a line.
 */
export function underHeading<P extends WorkbookPassageCandidate>(
  formatWindow: ReturnType<ResolveWorkbookPassagesDeps<P>["refreshScope"]>["formatWindow"],
  { statements, passagesOf }: Pick<ResolveWorkbookPassagesDeps<P>, "statements" | "passagesOf">,
): typeof formatWindow {
  return (passage, window, foundLocation) => {
    const formatted = formatWindow(passage, window, foundLocation);
    if (formatted.location?.includes("§")) return formatted;
    const heading = statements.headingOver(passage, window.start, passagesOf);
    if (heading === undefined) return formatted;
    const location = [formatted.location, `§ ${heading}`].filter(Boolean).join(" · ");
    return { ...formatted, location };
  };
}

/**
 * For each cell whose own search, `found`, gives no figure instead of its own, the Passages that
 * name its row in the Documents that search found.
 */
export async function rowPassages<P extends WorkbookPassageCandidate>(
  finders: readonly (OtherFigureFinder | null)[],
  found: readonly (readonly P[])[],
  { statements, passagesOf }: Pick<ResolveWorkbookPassagesDeps<P>, "statements" | "passagesOf">,
  pace: () => Promise<void>,
): Promise<P[][]> {
  const named: P[][] = [];
  for (const [at, finder] of finders.entries()) {
    const naming: P[] = [];
    const near = found[at] ?? [];
    // A figure beside the cell's own may be another column's, so it doesn't end the search.
    const isAnswered = near.some(
      (passage) => finder?.find(statements.of(passage))?.besideOwn === false,
    );
    if (finder && !isAnswered) {
      const documents = new Map(near.map((passage) => [passage.documentId, passage]));
      for (const passage of documents.values())
        naming.push(...(await statements.naming(finder.row, passage, passagesOf, pace)));
    }
    named.push(naming);
  }
  return named;
}
