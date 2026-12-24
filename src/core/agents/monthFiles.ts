/**
 * The workbooks that hold a year, a half or a quarter month by month. No file states such a figure,
 * so a search finds the budget or last year's report, which name the year, and none of the twelve
 * files the figure is the sum of.
 */
import { matchingTerms } from "../answers/citing";
import { keywordTerms } from "../documents/keywords";
import type { AgentCheckSentence } from "./access";
import { byRank } from "./diversePassages";
import {
  type AskedSpan,
  gapLines,
  MANY_MONTHS,
  type MonthsHeld,
  missingOf,
  monthLabel,
  type UnreadMonth,
} from "./monthGaps";
import { ownPeriodSwap, periodsAsked, type SheetFile } from "./ownPeriodPassages";
import { yieldTurnIfLong } from "./passagesWithPauses";
import { nameWithoutPeriod, periodsNamed } from "./periodNames";
import type { SentencePassages } from "./preloadCheckPassages";
import { type Period, periodsIn } from "./statedPeriods";
import { countsFinancially, monthsIn, type YearOfText } from "./textYear";
import { FIGURE_SEARCH_PARAMETERS } from "./workbookFigurePassages";
import { WORKBOOK_EVIDENCE_OMITTED_NOTE } from "./workbookPageSize";
import type { ResolveWorkbookPassagesDeps, WorkbookPassageCandidate } from "./workbookRowPassages";

/** A workbook for one month. */
export interface MonthFile {
  readonly documentId: string;
  readonly name: string;
  readonly folder?: string;
  /** "2026-11". */
  readonly month: string;
}

/** The months of the longer period a sentence is about. */
export interface PeriodMonths {
  readonly files: readonly MonthFile[];
  /** The month the text's own year begins in. */
  readonly starts: number;
  /** The months of its periods no file like these holds, with the one there that can't be read. */
  readonly gaps: ReadonlyMap<number, UnreadMonth | null>;
  readonly held: MonthsHeld;
}

/** What a sentence is given in place of `picked`, and the months it is about. */
interface OfMonths<P> {
  readonly picked: readonly P[];
  readonly months?: PeriodMonths;
}

const YEAR_SO_FAR =
  /\b(?:year[- ]to[- ]date|YTD|so far this year|this year so far|since January)\b|今年以来|年初至今|年初以来|本年累计|今年累计/i;

/** How many of a sheet's own row names a sentence says, as a search may not split them alike. */
const rowsNamed = (sheet: string, text: string) =>
  new Set(
    sheet
      .split(/[\t\n|]/)
      .map((cell) => cell.trim())
      .filter((cell) => /^\p{L}[\p{L}\s]+$/u.test(cell) && text.includes(cell)),
  ).size;

const isLonger = ({ part }: Period) => !part?.startsWith("m");

/** The periods longer than a month a sentence's figure is of; none where it is of one month. */
function longerAsked(
  sentence: AgentCheckSentence,
  asked: readonly Period[],
  own: Period | undefined,
): Period[] {
  if (asked.length === 0) return [];
  const { text } = sentence;
  const year = own?.year;
  if (year !== undefined && YEAR_SO_FAR.test(text)) return [{ year }];
  const named = periodsNamed(text, own);
  const ofOneMonth = !named.some(isLonger) && asked.some((each) => !isLonger(each));
  return ofOneMonth && !MANY_MONTHS.test(text) ? [] : asked.filter(isLonger);
}

/** The year a sentence is about where its text gives none: the last it names. */
function yearSaid(text: string): Period | undefined {
  const years = periodsIn(text).periods.flatMap(({ year, part, unsure }) =>
    year === undefined || part || unsure ? [] : [year],
  );
  return years.length > 0 ? { year: Math.max(...years) } : undefined;
}

/** `asked` without the text's whole year where the sentence is about a part of it. */
const narrowest = (asked: readonly Period[]) =>
  asked.filter(
    ({ year, part }) => part || !asked.some((other) => other.part && other.year === year),
  );

/** The months of `period`, and those there must be a workbook for, `there` being those there are. */
function spanOf(
  period: Period,
  text: string,
  own: Period | undefined,
  year: YearOfText,
  there: ReadonlySet<number>,
): AskedSpan {
  const months = monthsIn(period, year);
  const last = own?.part
    ? Math.max(...monthsIn(own, year))
    : YEAR_SO_FAR.test(text)
      ? Math.max(...months.filter((each) => there.has(each)))
      : Number.POSITIVE_INFINITY;
  return { months, needed: months.filter((each) => each <= last) };
}

async function monthFileFinder<P extends WorkbookPassageCandidate>(
  sentences: readonly AgentCheckSentence[],
  found: readonly (readonly P[])[],
  queryOf: (sentence: AgentCheckSentence) => string,
  deps: Pick<ResolveWorkbookPassagesDeps<P>, "frameById" | "periods" | "scope" | "search">,
): Promise<(at: number, inScope: ReadonlySet<string>, picked: readonly P[]) => OfMonths<P>> {
  const { periods, scope } = deps;
  const none = (_at: number, _inScope: ReadonlySet<string>, picked: readonly P[]) => ({ picked });
  const year = periods?.year;
  if (!periods || !year) return none;
  const ownOf = sentences.map(({ text }) => periods.own[0] ?? yearSaid(text));
  const askedOf = sentences.map((sentence, at) => {
    if (year.starts === 1 && countsFinancially(sentence.text)) return [];
    const frame = deps.frameById.get(sentence.frame ?? Number.NaN);
    const own = ownOf[at];
    const ofText = periods.own.length > 0 ? periods.own : own ? [own] : [];
    return longerAsked(sentence, periodsAsked(sentence, ofText, frame), own);
  });
  if (!askedOf.some((asked) => asked.length > 0)) return none;
  const ofMonths = <F extends SheetFile>(given: readonly F[]) =>
    given.flatMap((file) => {
      const period = periods.periodOf(file.id);
      if (!period?.part?.startsWith("m")) return [];
      const month = Number(period.part.slice(1)) - 1;
      return [{ ...file, year: period.year, month, kind: nameWithoutPeriod(file.name) }];
    });
  const files = ofMonths(periods.workbooks(scope));
  const unread = ofMonths(periods.unread());
  /** Those for one of `months`; one that leaves its year out is for the last of them it can be. */
  const forOneOf = <F extends { year: number | undefined; month: number }>(
    given: readonly F[],
    months: readonly number[],
  ) =>
    given.flatMap(({ year: own, month, ...file }) => {
      const at = months.findLast((each) =>
        own === undefined ? each % 12 === month : each === own * 12 + month,
      );
      return at === undefined ? [] : [{ ...file, at }];
    });

  let turnStarted = Date.now();
  const hitsOf = new Map<string, readonly P[]>();
  interface Held {
    shown: P;
    likeOf(passage: P): number;
    files: ReturnType<typeof forOneOf<(typeof files)[number]>>;
    others: Held["files"];
    unread: ReadonlyMap<number, UnreadMonth>;
  }
  const ofSentence = new Map<number, Held>();
  for (const [at, sentence] of sentences.entries()) {
    const wanted = (askedOf[at] ?? []).flatMap((period) => monthsIn(period, year));
    const holding = forOneOf(
      files,
      wanted.sort((a, b) => a - b),
    );
    if (new Set(holding.map((file) => file.at)).size < 2) continue;
    const query = queryOf(sentence);
    const among = holding.map(({ id }) => id);
    const key = `${among.join()}:${query}`;
    let hits = hitsOf.get(key);
    if (!hits) {
      turnStarted = await yieldTurnIfLong(turnStarted);
      hits = await deps.search(query, among, FIGURE_SEARCH_PARAMETERS);
      hitsOf.set(key, hits);
    }
    const terms = keywordTerms(query).filter((term) => /\p{L}/u.test(term));
    const likeOf = ({ text = "" }: P) =>
      matchingTerms(terms, text).length + rowsNamed(text, sentence.text);
    const like = Math.max(0, ...hits.map(likeOf));
    // A line of the board's deck is as near a store count as any sheet: the months are for a
    // figure whose own words a sheet has, or one of its rows.
    const ofRow = hits.some(({ text = "" }) => rowsNamed(text, sentence.text) > 0);
    const most = Math.max(...(found[at] ?? []).map(likeOf), 0);
    if (like === 0 || (!ofRow && like * 2 < most)) continue;
    const [shown] = byRank(hits.filter((each) => likeOf(each) === like));
    const kind = holding.find(({ id }) => id === shown?.documentId)?.kind;
    const alike = holding.filter((file) => file.kind === kind).sort((a, b) => a.at - b.at);
    if (shown && new Set(alike.map((file) => file.at)).size > 1) {
      const alikeUnread = forOneOf(unread, wanted).filter((file) => file.kind === kind);
      ofSentence.set(at, {
        shown,
        likeOf,
        files: alike,
        others: holding.filter((file) => file.kind !== kind),
        unread: new Map(
          alikeUnread.map(({ at: month, name, reading }) => [month, { name, reading }]),
        ),
      });
    }
  }

  return (at, inScope, picked) => {
    const of = ofSentence.get(at);
    const text = sentences[at]?.text ?? "";
    const reached = of?.files.filter(({ id }) => inScope.has(id)) ?? [];
    if (!of || reached.length < 2) return { picked };
    const names = reached.map(({ name }) => name);
    const listed = reached.map(({ id, name, folder, at: month }) => ({
      documentId: id,
      name,
      ...(folder && names.indexOf(name) !== names.lastIndexOf(name) && { folder }),
      month: monthLabel(month),
    }));
    const there = new Set(reached.map((file) => file.at));
    const own = ownOf[at];
    const spansOf = (asked: readonly Period[]) =>
      asked.map((period) => spanOf(period, text, own, year, there));
    const asked = askedOf[at] ?? [];
    const months: PeriodMonths = {
      files: listed,
      starts: year.starts,
      gaps: new Map(
        missingOf(spansOf(narrowest(asked)), there).map((each) => [
          each,
          of.unread.get(each) ?? null,
        ]),
      ),
      held: {
        text,
        spans: spansOf(asked),
        files: new Map(
          [...reached, ...of.others.filter(({ id }) => inScope.has(id))].map((file) => [
            file.id,
            { at: file.at, kind: file.kind },
          ]),
        ),
        named: periodsNamed(text, own).flatMap((each) =>
          isLonger(each) ? [] : monthsIn(each, year),
        ),
        unread: of.unread,
      },
    };
    const ids = new Set(reached.map(({ id }) => id));
    if (!inScope.has(of.shown.documentId) || picked.some(({ documentId }) => ids.has(documentId))) {
      return { picked, months };
    }
    const likes = picked.map(of.likeOf);
    const weakest = Math.min(...likes.slice(1));
    const place = likes.lastIndexOf(weakest);
    if (place < 1 || of.likeOf(of.shown) < weakest) return { picked, months };
    return { picked: picked.map((each, index) => (index === place ? of.shown : each)), months };
  };
}

/** The Passages of the periods each sentence is about, in place of the weakest picked for it. */
export async function periodPassages<P extends WorkbookPassageCandidate>(
  sentences: readonly AgentCheckSentence[],
  found: readonly (readonly P[])[],
  queryOf: (sentence: AgentCheckSentence) => string,
  deps: ResolveWorkbookPassagesDeps<P>,
): Promise<(at: number, inScope: ReadonlySet<string>, picked: readonly P[]) => OfMonths<P>> {
  const ofOwn = await ownPeriodSwap(sentences, found, queryOf, deps);
  const ofMonths = await monthFileFinder(sentences, found, queryOf, deps);
  return (at, inScope, picked) => ofMonths(at, inScope, ofOwn(at, inScope, picked));
}

const MOST_NAMED = 36;

const MONTH_FILES_LINE =
  "The workbooks below each hold one month, and every one of them is there to read. A total, an average, a growth, or a best or worst month over a longer period is worked out from all of that period's months in one `run_analysis`, taking the item's own row from each; a budget, a plan or one month never stands for it. An average may be divided by the number of months it reads.";

const yearLine = (starts: number) =>
  `The text's own year begins in month ${starts}, as it says itself, so its halves and quarters count from there too; that needs no source.`;

/** `how` with the months' workbooks the page's sentences need, each named once. */
export function withMonthFiles(
  how: string,
  entries: readonly SentencePassages[],
  sentences: readonly AgentCheckSentence[],
): string {
  const shown = new Set(sentences.map(({ n }) => n));
  const given = entries.flatMap(({ sentence, months }) =>
    months && shown.has(sentence.n) ? [months] : [],
  );
  const files = new Map(given.flatMap((each) => each.files.map((file) => [file.documentId, file])));
  const missing = gapLines(new Map(given.flatMap(({ gaps }) => [...gaps])));
  if (files.size === 0) return how;
  if (files.size > MOST_NAMED) return [how, ...missing].join("\n");
  const listed = [...files.values()]
    .sort((a, b) => a.month.localeCompare(b.month))
    .map(
      ({ documentId, name, folder, month }) =>
        `${month}: ${JSON.stringify(name)}${folder ? ` in ${JSON.stringify(folder)}` : ""} (documentId ${documentId})`,
    );
  const starts = given[0]?.starts ?? 1;
  return [
    how,
    MONTH_FILES_LINE,
    ...(starts > 1 ? [yearLine(starts)] : []),
    ...listed,
    ...missing,
  ].join("\n");
}

/** What a page says to do, with what stands on this page alone. */
export const howBeside = (
  how: string,
  entries: readonly SentencePassages[],
  sentences: readonly AgentCheckSentence[],
  evidenceOmitted = false,
): string =>
  withMonthFiles(
    evidenceOmitted ? `${how}\n${WORKBOOK_EVIDENCE_OMITTED_NOTE}` : how,
    entries,
    sentences,
  );
