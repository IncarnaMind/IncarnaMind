/**
 * Which of a run's sheets a sentence's figure comes from, and whether the run gives that figure at
 * all: a run over six companies' sheets backed six sentences, and each showed the first company's
 * sheet as its source (#5093).
 */
import {
  FiguresNotRead,
  figureResultText,
  MAY_HOLD_FIGURE,
  readFigures,
} from "../../shared/figures";
import type { MessageKey } from "../../shared/i18n";
import { digitsOf, shownCarries, writtenNumbers } from "../../shared/plainFigures";
import { rowsOf } from "../answers/checks/analysisWorking";
import type { JudgedVerdict, Worked } from "../answers/checks/judgedOutside";
import type { AnalysisRangeInput, AnswerAnalysis, Citation } from "../api";
import { askedAgain, wordsOfLine } from "./askedAgain";

/** The most numbers of its tables a run is kept with. */
const CELLS_KEPT = 5_000;

export interface RunFigure {
  name: string;
  label: string;
  value: number;
  /** As the card's line of working gives it. */
  shown: string;
  /** The sheets it was worked out from, where the code named them. */
  sheets: readonly string[] | null;
}

export interface RunGives {
  /** The sheets it read, in the order it read them. */
  sheets: readonly string[];
  /** They are one sheet of several files, such as each month's "Regions". */
  oneKind: boolean;
  /** They are one sheet of several months, so each figure rests on all of them at the widest. */
  months: boolean;
  figures: readonly RunFigure[];
  /** The numbers in its tables, and how many rows it read of each sheet. */
  others: readonly number[];
  /** The digits of each number it printed. */
  printed: ReadonlySet<string>;
}

/** `run_analysis`'s id, as `keep` makes it (./workings). */
export const isRunId = (value: unknown): value is string =>
  typeof value === "string" && /^run-[0-9a-z]+$/i.test(value.trim());

export const sheetOf = ({ documentId, location }: Citation): string =>
  `${documentId}\u0000${location?.kind === "rows" ? (location.sheet ?? "") : ""}`;

/** Another file's sheet of the same headings, or of the same title and width. */
const sameKind = (a: AnalysisRangeInput, b: AnalysisRangeInput): boolean => {
  const title = ({ citation: { location } }: AnalysisRangeInput) =>
    location?.kind === "rows" ? location.sheet : null;
  return (
    a.citation.quote === b.citation.quote ||
    (Boolean(title(a)) && title(a) === title(b) && a.columns === b.columns)
  );
};

/**
 * `lists`: it read the Library's lists too, and what its figures are called may be read from them.
 * `areMonths` tells one workbook's months from any other Documents.
 */
export function runGives(
  run: AnswerAnalysis,
  lists = false,
  areMonths: (documentIds: readonly string[]) => boolean = () => false,
): RunGives {
  const rows = rowsOf(run);
  const [first] = rows;
  const sheets = new Map(rows.map((each) => [each.name, sheetOf(each.citation)]));
  const usable = new Set(run.markers.figures.map((each) => each.result));
  const { results, printed } = run.output;
  const from = (names: readonly string[]) => {
    const found = names.flatMap((name) => sheets.get(name) ?? []);
    return found.length > 0 && found.length === names.length ? [...new Set(found)] : null;
  };
  const oneKind = first !== undefined && rows.every((each) => sameKind(first, each));
  const read = [...new Set(sheets.values())];
  const documentIds = [...new Set(rows.map((each) => each.citation.documentId))];
  return {
    sheets: read,
    oneKind,
    months: oneKind && read.length === documentIds.length && areMonths(documentIds),
    figures: results.flatMap((each) =>
      each.kind === "figure" && usable.has(each.name)
        ? [
            lists
              ? { name: "", label: "", value: each.value, shown: "", sheets: null }
              : {
                  name: each.name,
                  label: each.label,
                  value: each.value,
                  shown: `${each.label || each.name} = ${figureResultText("en", each.value, each.label)}${each.unit ? ` ${each.unit}` : ""}`,
                  sheets: from(each.of ? [each.of.input] : (each.inputs ?? [])),
                },
          ]
        : [],
    ),
    others: [
      ...rows.map((each) => each.rows),
      ...results
        .flatMap((each) => (each.kind === "table" ? each.table.rows.flat() : []))
        .filter((cell) => typeof cell === "number")
        .slice(0, CELLS_KEPT),
    ],
    printed: new Set(writtenNumbers(printed).map((each) => each.digits)),
  };
}

/** A figure of a run over months that names no sheet rests on every month the run read. */
export const restingOnMonths = (gives: RunGives): RunGives =>
  gives.months
    ? {
        ...gives,
        figures: gives.figures.map((each) => ({ ...each, sheets: each.sheets ?? gives.sheets })),
      }
    : gives;

/**
 * Whether `value` is the figure itself, moved by a power of ten or as its report writes it: a
 * working goes on calculating with it, so 4,000,000 isn't taken for 3,600,000.
 */
export const isFigure = (value: number, figure: RunFigure): boolean => {
  const digits = digitsOf(value);
  return (
    digits === digitsOf(figure.value) ||
    (shownCarries(String(value), figure.value) &&
      (digits.length >= 6 ||
        writtenNumbers(figureResultText("en", figure.value, figure.label)).some(
          (each) => each.digits === digits,
        )))
  );
};

/** The names of a run's results a sentence rests on, one a line; what isn't a name is left out. */
export const parseRunFigures = (value: unknown): string | undefined =>
  [value]
    .flat()
    .filter((each) => typeof each === "string" && each.trim() !== "")
    .join("\n") || undefined;

/** What a report says of a sentence, which the figure that decides it is read from. */
export interface SaidOfSentence {
  verdict: JudgedVerdict;
  otherwise: readonly Citation[];
  change: { with: string } | null;
  explanation: string | null;
  /** The quotes cited with it, and those cited with the report's other sentences on its run. */
  cited: readonly Citation[];
  alongside: readonly Citation[];
  /** How many of the report's sentences rest on its run. */
  onRun: number;
  /** The run's figures the report says it rests on, by name or label. */
  figure?: unknown;
}

/** The figures `text` states exactly: "over 2,000" or "2 to 3 million" can't be told from a result. */
function exactFigures(text: string): string[] {
  if (!MAY_HOLD_FIGURE.test(text)) return [];
  try {
    return readFigures(text).flatMap(({ approximate, rangeTo, chars }) =>
      approximate || rangeTo !== null || writtenNumbers(chars).length !== 1 ? [] : [chars],
    );
  } catch (error) {
    if (error instanceof FiguresNotRead) return [];
    throw error;
  }
}

const digitsIn = (text: string) => new Set(writtenNumbers(text).map((each) => each.digits));

/**
 * The figures that decide a sentence: its own where it is supported, the right ones where it is
 * contradicted. `any`: one of them is enough, as an explanation names others beside it.
 */
function decidingFigures(
  sentence: string,
  said: SaidOfSentence,
): { figures: string[]; any: boolean } {
  if (said.verdict === "supported" && said.otherwise.length === 0) {
    return { figures: exactFigures(sentence), any: false };
  }
  const own = digitsIn(sentence);
  const right = said.change?.with ?? said.explanation ?? "";
  return {
    figures: exactFigures(right).filter((each) => ![...digitsIn(each)].some((d) => own.has(d))),
    any: !said.change,
  };
}

/** What one sentence's report rests on a run for. */
export interface SentenceRun {
  worked: Worked;
  gives: RunGives;
  /** The sentences it backs already, by their lines. */
  backs: Set<string>;
  /** The figures that decide the sentence and that neither the run nor a cited quote gives. */
  missing: readonly string[];
  /** The one sheet its figure comes from; null where that can't be told. */
  sheet: string | null;
  /** The run's figures it rests on, each worked out from sheets the code named; null otherwise. */
  traced: readonly RunFigure[] | null;
  /** A figure of the run that is another item's than the sentence's, and the sentence's own. */
  mistaken: { given: string; own: string } | null;
}

const segmenter = new Intl.Segmenter("zh", { granularity: "word" });

const wordsIn = (text: string): Set<string> =>
  new Set(
    [...segmenter.segment(text.toLowerCase().replaceAll("_", " "))].flatMap((each) =>
      each.isWordLike ? [each.segment] : [],
    ),
  );

/**
 * South's figure taken for a sentence about North: the figure's label names something the sentence
 * doesn't, and what another figure's names instead, the sentence does. Only words are compared, so
 * it is asked about once and never decides. `named` are those of `rested` the report names itself:
 * "North sold 980" that names North's 1,316 rests on South's 980 by its digits alone.
 */
function takenForAnother(
  sentence: string,
  rested: readonly RunFigure[],
  named: readonly RunFigure[],
  all: readonly RunFigure[],
  states: (figure: RunFigure) => boolean,
): SentenceRun["mistaken"] {
  const said = wordsIn(sentence);
  const called = all.map((figure) => ({ figure, words: wordsIn(figure.label || figure.name) }));
  for (const given of called.filter(({ figure }) => rested.includes(figure))) {
    const own = called.find(({ figure, words }) => {
      const itsNumberUnsaid =
        named.includes(figure) && !named.includes(given.figure) && !states(figure);
      if (figure.value === given.figure.value) return false;
      if (rested.includes(figure) && !itsNumberUnsaid) return false;
      const itsOwn = [...words].filter((word) => !given.words.has(word));
      const givens = [...given.words].filter((word) => !words.has(word));
      return (
        itsOwn.length > 0 &&
        givens.length > 0 &&
        itsOwn.every((word) => said.has(word)) &&
        !givens.some((word) => said.has(word))
      );
    });
    if (own) return { given: given.figure.shown, own: own.figure.shown };
  }
  return null;
}

/** Digits alone are compared, as a working's are, so any scale or unit of the figure passes. */
export function figuresFrom(
  gives: RunGives,
  line: string,
  said: SaidOfSentence,
): Pick<SentenceRun, "missing" | "sheet" | "traced" | "mistaken"> {
  const sentence = wordsOfLine(line);
  const { figures, any } = decidingFigures(sentence, said);
  const quoted = digitsIn(said.cited.map((each) => each.quote).join("\n"));
  const given = (chars: string) =>
    [...gives.figures.map((each) => each.value), ...gives.others].some((value) =>
      shownCarries(chars, value),
    ) || [...digitsIn(chars)].some((digits) => gives.printed.has(digits) || quoted.has(digits));
  const missing = figures.filter((each) => !given(each));
  const names = (parseRunFigures(said.figure) ?? "").split("\n").map((each) => each.trim());
  const calledOneOf = (given: readonly string[]) =>
    gives.figures.filter((each) =>
      [each.name, each.label].some((name) => name && given.includes(name)),
    );
  // One text may list several names, and a label may hold a comma itself.
  const whole = calledOneOf(names);
  const named =
    whole.length > 0
      ? whole
      : calledOneOf(names.flatMap((each) => each.split(/[,，、]/).map((name) => name.trim())));
  const carried = (chars: string, by: readonly RunFigure[]) =>
    by.filter((each) => shownCarries(chars, each.value));
  const rested = [
    ...new Set([
      ...named,
      ...figures.flatMap((chars) =>
        carried(chars, named).length > 0 ? [] : carried(chars, gives.figures),
      ),
    ]),
  ];
  const elsewhere = figures.filter(
    (chars) =>
      carried(chars, rested).length === 0 &&
      ![...digitsIn(chars)].some((digits) => quoted.has(digits)),
  );
  const from = new Set(
    gives.figures
      .filter(({ value }) => figures.some((chars) => shownCarries(chars, value)))
      .map(({ sheets }) => (sheets?.length === 1 ? sheets[0] : undefined)),
  );
  const [only = null] = from;
  return {
    missing: any && missing.length < figures.length ? [] : missing,
    sheet: from.size === 1 ? only : null,
    traced:
      rested.length > 0 &&
      rested.every((each) => each.sheets) &&
      (elsewhere.length === 0 || (any && elsewhere.length < figures.length))
        ? rested
        : null,
    mistaken: takenForAnother(sentence, rested, named, gives.figures, ({ value }) =>
      figures.some((chars) => shownCarries(chars, value)),
    ),
  };
}

/**
 * The results to land: a run that read more than one sheet backs one sentence, or several where the
 * sheets are months of one, or of one kind and each sentence's figure names its own; and a run
 * gives the figure that decides its sentence. One that doesn't is asked for again, once.
 */
export function landOnRuns<R extends { n: number; verdict: JudgedVerdict }>(
  check: object | undefined,
  results: readonly R[],
  runs: ReadonlyMap<number, SentenceRun>,
  lineOf: (n: number) => string | undefined,
  workings: { n: number; problem: string }[],
  t: (key: MessageKey, params?: Record<string, string>) => string,
): R[] {
  if (!check) return [...results];
  const resting = results.flatMap(({ n, verdict }) => {
    const run = runs.get(n);
    const line = lineOf(n);
    return run && line !== undefined && (verdict === "supported" || verdict === "contradicted")
      ? [{ n, line, run }]
      : [];
  });
  const linesOn = new Map<Set<string>, Set<string>>();
  for (const { line, run } of resting) {
    linesOn.set(run.backs, (linesOn.get(run.backs) ?? new Set(run.backs)).add(line));
  }
  const told = new Set<Set<string>>();
  const again = new Set<number>();
  for (const { n, line, run } of resting) {
    const { backs, gives, missing, mistaken, traced, worked } = run;
    const shared =
      gives.sheets.length > 1 &&
      !gives.months &&
      !(gives.oneKind && traced) &&
      !backs.has(line) &&
      (linesOn.get(backs)?.size ?? 0) > 1;
    const lacks = worked.ok && missing.length > 0;
    if ((shared || lacks || (worked.ok && mistaken)) && askedAgain.first(check, line)) {
      const problem = shared
        ? t(told.has(backs) ? "agents.check.runShared.too" : "agents.check.runShared")
        : lacks || !mistaken
          ? t("agents.check.runGives", { figures: missing.join(", ") })
          : t("agents.check.runMistaken", mistaken);
      if (shared) told.add(backs);
      again.add(n);
      // Its own run settles what was to be said of this one's numbers.
      const kept = workings.filter((each) => each.n !== n);
      workings.splice(0, workings.length, ...kept, { n, problem });
    } else backs.add(line);
  }
  return results.filter(({ n }) => !again.has(n));
}
