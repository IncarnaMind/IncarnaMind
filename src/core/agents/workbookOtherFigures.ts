/**
 * The Passages that give a workbook cell's row and column another figure than the cell has (#4232).
 * A Document's best-ranked Passage often only names the row, or agrees; the one that corrects the
 * figure ranks below it, and a check that never sees it calls a wrong figure Supported.
 */
import { sentenceSpans } from "../../shared/sentences";
import { keywordTerms, keywordText } from "../documents/keywords";
import type { AgentCheckSentence } from "./access";
import { CHECK_PASSAGE_SEARCH_PARAMETERS, CHECK_SEARCHED_PASSAGES } from "./diversePassages";
import { workbookFigureOf } from "./workbookFigureForms";
import { around } from "./workbookFigurePassages";
import type { FormattedPassageWithSpan, WorkbookPassageCandidate } from "./workbookRowPassages";

/** A cell's own search again, for more of the Documents it found than their two best places. */
export const DEEPER_SEARCH_PARAMETERS: typeof CHECK_PASSAGE_SEARCH_PARAMETERS = {
  ...CHECK_PASSAGE_SEARCH_PARAMETERS,
  maxWindowsPerDocument: 10,
  maxPassages: 60,
  candidates: 60,
};

interface Span {
  readonly start: number;
  readonly end: number;
}

interface OtherFigure {
  readonly at: Span;
  /** Whether the cell's own figure stands beside it, as in "first reported 14, corrected to 1,014". */
  readonly besideOwn: boolean;
}

/** A sentence of a Passage, or a line of its where nothing ends one, as in a table. */
interface Statement {
  readonly start: number;
  readonly text: string;
  readonly words: string;
  /** Whether it only names what the statement after it is about. */
  readonly isHeading: boolean;
}

type OtherFigureFinder = (statements: readonly Statement[]) => OtherFigure | null;

const FIGURE = /\d(?:[\d,]*\d)?(?:\.\d+)?/g;
const YEAR = /^(?:19|20)\d{2}$/;
const UNITS = /[(（][^)）]*[)）]/g;

const holds = (words: string, terms: readonly string[]): boolean =>
  terms.every((term) => words.includes(` ${term} `));

const PERCENT = /^\s*(?:[%％]|per\s?cent|pct)/i;

const MAX_HEADING_CHARS = 80;
const MAX_SENTENCE_CHARS = 400;
const MAX_SENTENCE_LINES = 4;
const SENTENCE_END = /[.。!！?？;；]\s*$/;
/** A line's end inside a Chinese word, where a PDF's line wrapped. */
const WRAPPED_HAN = /(?<=\p{Script=Han})\s*\n\s*(?=\p{Script=Han})/gu;

const plain = (figure: string): string => figure.replaceAll(",", "");

function statementsOf(passage: string): Statement[] {
  const found: Statement[] = [];
  const add = (start: number, text: string) => {
    if (text.trim() === "") return;
    const words = ` ${keywordText(text.replace(WRAPPED_HAN, ""))} `;
    const isHeading = text.length <= MAX_HEADING_CHARS && !SENTENCE_END.test(text);
    found.push({ start, text, words, isHeading });
  };
  for (const { 0: block, index } of passage.matchAll(/(?:.+(?:\r?\n|$))+/g)) {
    // A PDF's text breaks where its lines wrap, and the splitter ends a sentence at each break.
    for (const { from, to } of sentenceSpans(block.replace(/[\r\n]/g, " "))) {
      const text = block.slice(from, to);
      const lines = [...text.matchAll(/[^\r\n]+/g)];
      if (text.length <= MAX_SENTENCE_CHARS && lines.length <= MAX_SENTENCE_LINES)
        add(index + from, text);
      else for (const line of lines) add(index + from + line.index, line[0]);
    }
  }
  return found;
}

/** The statements of each Passage, split once however many cells ask. */
export class PassageStatements {
  readonly #of = new Map<string, readonly Statement[]>();

  of(passageId: string, text: string): readonly Statement[] {
    const statements = this.#of.get(passageId) ?? statementsOf(text);
    this.#of.set(passageId, statements);
    return statements;
  }
}

/**
 * Finds the first figure a Passage gives a cell's row and column beside the cell's own, or null
 * for a cell without a row label or a figure.
 */
export function otherFigureFinder(sentence: AgentCheckSentence): OtherFigureFinder | null {
  const row = keywordTerms(sentence.row ?? "");
  const column = keywordTerms((sentence.column ?? "").replace(UNITS, " "));
  const own = sentence.text.match(FIGURE)?.map(plain) ?? [];
  if (row.length === 0 || column.length === 0 || own.length !== 1) return null;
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
  return (statements) => {
    let beside: OtherFigure | null = null;
    for (const [at, statement] of statements.entries()) {
      if (!holds(statement.words, row)) continue;
      const next = statements[at + 1];
      const isTitle =
        next !== undefined && statement.isHeading && figuresIn(statement).length === 0;
      const given = isTitle ? next : statement;
      if (!holds(isTitle ? statement.words + next.words : statement.words, column)) continue;
      const figures = figuresIn(given);
      const other = figures.find((each) => !isOwn(given.text, each));
      if (!other) continue;
      const found = { start: given.start + other.start, end: given.start + other.end };
      if (!figures.some((each) => isOwn(given.text, each))) return { at: found, besideOwn: false };
      beside ??= { at: found, besideOwn: true };
    }
    return beside;
  };
}

/**
 * Of `candidates`, best first, the Passages in which `find` gives the cell another figure that
 * `selected` doesn't already show, each with the part to show: one of a Document, those without
 * the cell's own figure first, and at most `CHECK_SEARCHED_PASSAGES`.
 */
export function otherFigurePassages<P extends WorkbookPassageCandidate>(
  find: OtherFigureFinder | null,
  candidates: readonly P[],
  selected: readonly FormattedPassageWithSpan[],
  statements: PassageStatements,
): { passage: P; shown: Span }[] {
  if (!find) return [];
  const correcting = new Map<string, { passage: P; at: Span }>();
  const beside = new Map<string, { passage: P; at: Span }>();
  const seen = new Set<string>();
  for (const passage of candidates) {
    if (seen.has(passage.passageId)) continue;
    seen.add(passage.passageId);
    const found = find(statements.of(passage.passageId, passage.text ?? ""));
    if (!found) continue;
    const kept = found.besideOwn ? beside : correcting;
    if (!kept.has(passage.documentId)) kept.set(passage.documentId, { passage, at: found.at });
  }
  const spanOf = new Map(selected.map(({ passage, span }) => [passage.passageId, span]));
  return [...correcting.values(), ...beside.values()]
    .filter(({ passage, at }) => {
      const span = spanOf.get(passage.passageId);
      return !span || at.start < span.start || at.end > span.end;
    })
    .slice(0, CHECK_SEARCHED_PASSAGES)
    .map(({ passage, at }) => ({
      passage,
      shown: around(passage.text ?? "", (at.start + at.end) / 2),
    }));
}
