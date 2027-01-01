/**
 * The row of a sheet a sentence's figure is about, by its period (#5038). A search ranks by whole
 * words, so "Fernway employed 146 people in March 2026" found three Documents that say "Fernway",
 * "people" and "employed", and not the workbook whose row says "Mar 2026" under "Employees".
 */
import { repeatedLines, repeatsMerged, type UnitText } from "../../shared/units";
import { wideRowLabels } from "../answers/wideRows";
import { looksLikeFigure } from "../documents/formats/grid";
import { keywordTerms } from "../documents/keywords";
import type { AgentCheckSentence, AgentPassage } from "./access";
import { byRank, type SheetOf } from "./diversePassages";
import { PASSAGE_CHARS } from "./passageWindowFormat";
import {
  countsLikeYears,
  namesPeriod,
  type Period,
  periodOfCell,
  periodsIn,
  wordsOfPeriod,
} from "./statedPeriods";
import { FIGURE_SEARCH_PARAMETERS } from "./workbookFigurePassages";
import type {
  ReadScope,
  ResolveWorkbookPassagesDeps,
  WorkbookPassageCandidate,
} from "./workbookRowPassages";

/** The rows a sentence is given at most, beside what its search picked. */
const PERIOD_ROWS = 3;

const ENDINGS = [
  ...["", "s", "es", "e", "d", "ed", "r", "rs", "er", "ers", "or", "ors"],
  ...["ee", "ees", "ing", "ings", "ment", "ments"],
];
const LONGEST_FIRST = [...ENDINGS].sort((a, b) => b.length - a.length);
const SHORTEST_STEM = 4;

/** Words that head a column of any table, so that sharing one says nothing of its subject. */
const OF_ANY_TABLE: ReadonlySet<string> = new Set(
  (
    "month months monthly quarter quarters quarterly year years yearly annual period periods date " +
    "dates week weeks day days total totals number numbers amount amounts value values figure " +
    "figures count item items name names note notes " +
    "月 月份 月度 季度 年 年度 年份 日期 期间 时间 合计 总计 共计 总数 数量 数值 金额 名称 项目 备注"
  ).split(" "),
);

/** `word` and the words made from it: "employed" with "employees", "revenue" with "revenues". */
function relativesOf(word: string): string[] {
  if (!/^[a-z]+$/.test(word)) return [word];
  const ending = LONGEST_FIRST.find(
    (each) => word.endsWith(each) && word.length - each.length >= SHORTEST_STEM,
  );
  if (ending === undefined) return [word, `${word}s`];
  const stem = word.slice(0, word.length - ending.length);
  return [...new Set([word, ...ENDINGS.map((each) => stem + each)])];
}

const wordsOf = (text: string): string[] =>
  keywordTerms(text).filter((word) => /\p{L}/u.test(word) && !OF_ANY_TABLE.has(word));

/** A sentence that gives a figure for a period, as the sheets are asked for it. */
interface PeriodQuestion {
  readonly query: string;
  /** The periods it may be about, likeliest first: more than one list where a number may be a year. */
  readonly readings: readonly (readonly Period[])[];
  /** What the sentence is about: each of its words, with its relatives. */
  readonly subjects: readonly ReadonlySet<string>[];
}

export const FIGURE = /\d|[〇零一二两三四五六七八九十百千万亿]{2,}/;

/** What to ask the sheets for a sentence under `heading`; null for one without a figure and a period. */
function periodQuestionOf(text: string, heading = ""): PeriodQuestion | null {
  const own = periodsIn(text);
  const above = periodsIn(heading);
  const stated = own.periods.filter(({ unsure }) => !unsure);
  const unsure = own.periods.filter((each) => each.unsure);
  const figure = FIGURE.test(own.rest);
  const sure = stated.length > 0 ? stated : above.periods;
  // A number that may be a year is the sentence's figure where it gives no other.
  const readings = [
    ...(figure || unsure.length > 0 ? [sure] : []),
    ...(figure || unsure.length > 1 ? [unsure] : []),
  ].filter((each) => each.length > 0);
  if (stated.length === 0 && figure) readings.reverse();
  if (readings.length === 0) return null;
  const relatives = [...new Set(wordsOf(`${own.rest} ${above.rest}`))].map(relativesOf);
  if (relatives.length === 0) return null;
  return {
    query: [...readings.flat().map(wordsOfPeriod), ...relatives.flat()].join(" "),
    readings,
    subjects: relatives.map((each) => new Set(each)),
  };
}

interface SheetRow {
  readonly key: string;
  readonly line: string;
  readonly cells: readonly string[];
  readonly periods: readonly (Period | null)[];
  /** Which cells hold a count, though they could be a year. */
  readonly counts: readonly boolean[];
  readonly words: readonly string[];
}

/** A row under the row that heads it, in the sheet `title` names. */
interface HeadedRow {
  readonly row: SheetRow;
  readonly head: SheetRow | null;
  readonly title: string;
  /** The year the sheet's or the file's name gives, for a cell that leaves its own out. */
  readonly year: number | undefined;
  /** Each cell already stands beside its heading as an agent reads it (#3963). */
  readonly labelled: boolean;
}

const UNNAMED_SHEET = /^(?:sheet|工作表|table|表)\s*\d*$/iu;

/** Whether a row gives a figure, beside the cell at `naming` its period stands in. */
const holdsFigure = ({ cells, periods, counts }: SheetRow, naming?: number) =>
  cells.some(
    (cell, at) => at !== naming && (!periods[at] || counts[at]) && looksLikeFigure(cell.trim()),
  );

function rowsOfUnit(unit: UnitText, document: string): HeadedRow[] {
  const label = unit.kind === "rows" ? unit.label : undefined;
  if (!label) return [];
  const title =
    label.sheet && !UNNAMED_SHEET.test(label.sheet.trim())
      ? label.sheet
      : document.replace(/\.[a-z]+$/i, "");
  const labelled = wideRowLabels(unit) !== null;
  const { year } = periodsIn(`${label.sheet ?? ""} ${document}`).periods[0] ?? {};
  let head: SheetRow | null = null;
  const headed: HeadedRow[] = [];
  unit.text.split("\n").forEach((line, at) => {
    const cells = line.split("\t");
    const counts = countsLikeYears(cells, head?.cells);
    const read = cells.map(periodOfCell);
    const dated = read.some((each, at) => each && !counts[at]);
    const periods = read.map((each, at) => (dated && counts[at] ? null : each));
    const row: SheetRow = {
      key: `${label.sheet ?? ""}\n${label.rows?.[at] ?? at}`,
      line,
      cells,
      periods,
      counts,
      words: wordsOf(cells.filter((cell) => !looksLikeFigure(cell.trim())).join(" ")),
    };
    if (repeatsMerged(label, at)) return;
    const repeated = at < repeatedLines(label);
    if (repeated || (!holdsFigure(row) && cells.filter((cell) => cell.trim() !== "").length > 1)) {
      head = row;
    } else headed.push({ row, head, title, year, labelled });
  });
  return headed;
}

/** How a row answers a question: the column that names its period or subject, and how well. */
interface Answer extends HeadedRow {
  readonly column: number;
  readonly score: number;
  /** The sheet's days of the month asked for, when a day of it stands for the month. */
  readonly day: boolean;
}

function answerOf(
  headed: HeadedRow,
  periods: readonly Period[],
  { subjects }: PeriodQuestion,
): Answer | null {
  const { row, head, title } = headed;
  const year =
    row.periods.find((each, at) => each?.year && !each.part && !row.counts[at])?.year ??
    headed.year;
  const names = (cell: Period | null | undefined) =>
    cell != null && periods.some((period) => namesPeriod(cell, period, year));
  const inRow = row.periods.findIndex(names);
  const column =
    inRow >= 0
      ? inRow
      : (head?.periods.findIndex((cell, at) => names(cell) && /\d/.test(row.cells[at] ?? "")) ??
        -1);
  if (column < 0 || !holdsFigure(row, inRow)) return null;
  const about = (words: readonly string[]) =>
    subjects.filter((subject) => words.some((word) => subject.has(word))).length;
  const score = about([...row.words, ...(head?.words ?? [])]) || about(wordsOf(title)) / 100;
  if (score === 0) return null;
  const named = inRow >= 0 ? row.periods[inRow] : head?.periods[column];
  return { ...headed, column, score, day: named?.day !== undefined };
}

/** Whether a sheet gives several days of a month asked for, so that no one of them is the month's. */
function daily(rows: readonly HeadedRow[], periods: readonly Period[]): boolean {
  const days = new Map<string, Set<number>>();
  for (const { row, head } of rows) {
    for (const cell of [...row.periods, ...(head?.periods ?? [])]) {
      if (cell?.day === undefined) continue;
      if (!periods.some(({ year, part }) => cell.year === year && cell.part === part)) continue;
      const month = `${cell.year}${cell.part}`;
      days.set(month, (days.get(month) ?? new Set()).add(cell.day));
    }
  }
  return [...days.values()].some((each) => each.size > 1);
}

type Span = { start: number; end: number };

function placeOf(text: string, line: string): number {
  for (let at = text.indexOf(line); at >= 0; at = text.indexOf(line, at + 1)) {
    const end = at + line.length;
    if ((at === 0 || text[at - 1] === "\n") && (end === text.length || text[end] === "\n")) {
      return at;
    }
  }
  return -1;
}

/** The part of a Passage that shows the row at `at`, around `column` where the row is too long. */
function spanOf({ row, column }: Answer, line: string, at: number): Span {
  if (line.length <= PASSAGE_CHARS) return { start: at, end: at + line.length };
  const before = row.cells.slice(0, column).join("\t").length;
  const start = Math.min(Math.max(0, before - PASSAGE_CHARS / 2), line.length - PASSAGE_CHARS);
  return { start: at + start, end: at + start + PASSAGE_CHARS };
}

/** How a check asks the sheets among its Documents for the row of a period. */
export interface PeriodSheets<P> {
  /** Those of `documentIds` that are sheets. */
  among(documentIds: readonly string[]): readonly string[];
  readonly sheetOf: SheetOf<P>;
  nameOf(passage: P): string;
  unitsOf(passage: P): readonly UnitText[];
}

/** Reads each Passage's sheet once for all the sentences of a check. */
function sheetRowReader<P extends WorkbookPassageCandidate>({
  nameOf,
  unitsOf,
}: PeriodSheets<P>): (passage: P) => readonly HeadedRow[] {
  const read = new Map<string, readonly HeadedRow[]>();
  return (passage) => {
    const known = read.get(passage.passageId);
    if (known) return known;
    const rows = unitsOf(passage).flatMap((unit) => rowsOfUnit(unit, nameOf(passage)));
    read.set(passage.passageId, rows);
    return rows;
  };
}

/**
 * The rows of `candidates`' sheets that give the period and are about what the sentence is about,
 * best first, each under its headings: none a sentence is `given` already, and none of a Document
 * where more rows than `PERIOD_ROWS` answer as well, as in a list of sales.
 */
function periodRowsOf<P extends WorkbookPassageCandidate>(
  question: PeriodQuestion,
  periods: readonly Period[],
  candidates: readonly P[],
  rowsOf: (passage: P) => readonly HeadedRow[],
  given: readonly AgentPassage[],
  format: (passage: P, span: Span) => AgentPassage,
): AgentPassage[] {
  const byDocument = new Map<string, P[]>();
  for (const passage of candidates) {
    byDocument.set(passage.documentId, [...(byDocument.get(passage.documentId) ?? []), passage]);
  }
  const found: { score: number; rows: AgentPassage[] }[] = [];
  for (const [documentId, passages] of byDocument) {
    const rows = new Map<string, { passage: P; headed: HeadedRow }>();
    for (const passage of passages) {
      for (const headed of rowsOf(passage)) {
        const line = headed.row.line.trim();
        if (!rows.has(headed.row.key) && placeOf(passage.text ?? "", line) >= 0) {
          rows.set(headed.row.key, { passage, headed });
        }
      }
    }
    const everyDay = daily(
      [...rows.values()].map(({ headed }) => headed),
      periods,
    );
    const answers = [...rows.values()].flatMap(({ passage, headed }) => {
      const answer = answerOf(headed, periods, question);
      return answer && !(answer.day && everyDay) ? [{ passage, answer }] : [];
    });
    const score = Math.max(...answers.map(({ answer }) => answer.score));
    const best = answers.filter(({ answer }) => answer.score === score);
    if (best.length === 0 || best.length > PERIOD_ROWS) continue;
    const shownIn = given.filter((each) => each.documentId === documentId);
    const left = best.filter(({ answer: { row, head } }) => {
      const lines = [row.line.trim(), head?.line.trim() ?? ""];
      return !shownIn.some(({ text }) => lines.every((line) => text.includes(line)));
    });
    found.push({
      score,
      rows: left.map(({ passage, answer }) => {
        const line = answer.row.line.trim();
        const shown = format(passage, spanOf(answer, line, placeOf(passage.text ?? "", line)));
        const { head, labelled } = answer;
        return head && !labelled ? { ...shown, text: `${head.line.trim()}\n${shown.text}` } : shown;
      }),
    });
  }
  return found
    .sort((a, b) => b.score - a.score)
    .flatMap(({ rows }) => rows)
    .slice(0, PERIOD_ROWS);
}

/** A search of one reach with one setting, which asks nothing twice. */
export type SearchIn<P> = (
  scope: readonly string[],
  params: typeof FIGURE_SEARCH_PARAMETERS,
) => (query: string) => Promise<readonly P[]>;

/** Searches the sheets for each sentence's period, and gives the rows of the one `at` a place. */
export async function periodRowFinder<P extends WorkbookPassageCandidate>(
  sentences: readonly AgentCheckSentence[],
  { scope, frameById, sheets }: ResolveWorkbookPassagesDeps<P>,
  searchIn: SearchIn<P>,
): Promise<
  (at: number, state: ReadScope<P>, given: readonly AgentPassage[]) => readonly AgentPassage[]
> {
  const questions = sentences.map(({ text, frame }) =>
    periodQuestionOf(text, frame === undefined ? "" : frameById.get(frame)?.heading),
  );
  const among = questions.some(Boolean) ? (sheets?.among(scope) ?? []) : [];
  if (!sheets || among.length === 0) return () => [];
  const search = searchIn(among, FIGURE_SEARCH_PARAMETERS);
  const found: (readonly P[])[] = [];
  for (const question of questions) found.push(question ? await search(question.query) : []);
  const rowsOf = sheetRowReader(sheets);
  return (at, { inScope, formatWindow }, given) => {
    const question = questions[at];
    const candidates = byRank(found[at] ?? []).filter((each) => inScope.has(each.documentId));
    const rows = new Map<string, AgentPassage>();
    for (const periods of question?.readings ?? []) {
      const answers =
        question && periodRowsOf(question, periods, candidates, rowsOf, given, formatWindow);
      for (const row of answers ?? []) {
        const key = `${row.documentId}\n${row.text}`;
        if (!rows.has(key)) rows.set(key, row);
      }
    }
    return [...rows.values()].slice(0, PERIOD_ROWS);
  };
}
