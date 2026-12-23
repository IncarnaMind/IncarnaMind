/**
 * Which of a run's sheets a sentence's figure comes from, and whether the run gives that figure at
 * all: a run over six companies' sheets backed six sentences, and each showed the first company's
 * sheet as its source (#5093).
 */
import { FiguresNotRead, MAY_HOLD_FIGURE, readFigures } from "../../shared/figures";
import type { MessageKey } from "../../shared/i18n";
import { shownCarries, writtenNumbers } from "../../shared/plainFigures";
import { rowsOf } from "../answers/checks/analysisWorking";
import type { JudgedVerdict, Worked } from "../answers/checks/judgedOutside";
import type { AnswerAnalysis, Citation } from "../api";
import { askedAgain, wordsOfLine } from "./askedAgain";

/** The most numbers of its tables a run is kept with. */
const CELLS_KEPT = 5_000;

export interface RunGives {
  /** The sheets it read, in the order it read them. */
  sheets: readonly string[];
  /** Its figures, each with the sheet its rows are from where the code named them. */
  figures: readonly { value: number; sheet: string | null }[];
  /** The numbers in its tables, and how many rows it read of each sheet. */
  others: readonly number[];
  /** The digits of each number it printed. */
  printed: ReadonlySet<string>;
}

export const sheetOf = ({ documentId, location }: Citation): string =>
  `${documentId}\u0000${location?.kind === "rows" ? (location.sheet ?? "") : ""}`;

export function runGives(run: AnswerAnalysis): RunGives {
  const rows = rowsOf(run);
  const sheets = new Map(rows.map((each) => [each.name, sheetOf(each.citation)]));
  const usable = new Set(run.markers.figures.map((each) => each.result));
  const { results, printed } = run.output;
  return {
    sheets: [...new Set(sheets.values())],
    figures: results.flatMap((each) =>
      each.kind === "figure" && usable.has(each.name)
        ? [{ value: each.value, sheet: (each.of && sheets.get(each.of.input)) ?? null }]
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

/** What a report says of a sentence, which the figure that decides it is read from. */
export interface SaidOfSentence {
  verdict: JudgedVerdict;
  otherwise: readonly Citation[];
  change: { with: string } | null;
  explanation: string | null;
  /** The quotes cited with it, and those cited with the report's other sentences on its run. */
  cited: readonly Citation[];
  alongside: readonly Citation[];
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
}

/** Digits alone are compared, as a working's are, so any scale or unit of the figure passes. */
export function figuresFrom(
  gives: RunGives,
  line: string,
  said: SaidOfSentence,
): Pick<SentenceRun, "missing" | "sheet"> {
  const { figures, any } = decidingFigures(wordsOfLine(line), said);
  const quoted = digitsIn(said.cited.map((each) => each.quote).join("\n"));
  const given = (chars: string) =>
    [...gives.figures.map((each) => each.value), ...gives.others].some((value) =>
      shownCarries(chars, value),
    ) || [...digitsIn(chars)].some((digits) => gives.printed.has(digits) || quoted.has(digits));
  const missing = figures.filter((each) => !given(each));
  const from = new Set(
    gives.figures.flatMap(({ value, sheet }) =>
      figures.some((chars) => shownCarries(chars, value)) ? [sheet] : [],
    ),
  );
  const [only = null] = from;
  return {
    missing: any && missing.length < figures.length ? [] : missing,
    sheet: from.size === 1 ? only : null,
  };
}

/**
 * The results to land: a run that read more than one sheet backs one sentence, and a run gives the
 * figure that decides its sentence. One that doesn't is asked for again, once.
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
    const { backs, gives, missing, worked } = run;
    const shared =
      gives.sheets.length > 1 && !backs.has(line) && (linesOn.get(backs)?.size ?? 0) > 1;
    if ((shared || (worked.ok && missing.length > 0)) && askedAgain.first(check, line)) {
      const problem = !shared
        ? t("agents.check.runGives", { figures: missing.join(", ") })
        : t(told.has(backs) ? "agents.check.runShared.too" : "agents.check.runShared");
      if (shared) told.add(backs);
      again.add(n);
      // Its own run settles what was to be said of this one's numbers.
      const kept = workings.filter((each) => each.n !== n);
      workings.splice(0, workings.length, ...kept, { n, problem });
    } else backs.add(line);
  }
  return results.filter(({ n }) => !again.has(n));
}
