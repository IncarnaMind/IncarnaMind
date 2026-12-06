/**
 * A number an Answer types that its Analyses' code printed becomes the figure it is, calculated
 * by code and not checked (#2351, ADR-0025 decision 3): models copy what code prints. It matches
 * as the figure check matches a sentence's number to a calculated figure, and the Answer reads
 * the same, the number's own characters being the figure's shown text.
 */
import { ANALYSIS_LIMITS } from "../../shared/analysis";
import { FENCE, paragraphsOf } from "../../shared/answerSentences";
import { type PlacedFigure, withFigureText } from "../../shared/figureMarkers";
import {
  type Figure,
  type FigureUnit,
  figureContextOf,
  readFigures,
  readingsOf,
} from "../../shared/figures";
import {
  evaluateFormula,
  FORMULA_VERSION,
  type FormulaInput,
  sameNumber,
} from "../../shared/formula";
import { hasTablePipe, tableCellRanges, tableStart } from "../../shared/markdownTables";
import { type PrintedValue, printedValues } from "../../shared/printedFigures";
import type { AnswerAnalysis, CalculatedFigure } from "../api";
import type { Language } from "../language";

/** A heading names what follows: its numbers are no figures of the Answer's own. */
const HEADING = /^\s*#{1,6}\s/;
const MATH_FENCE = /^\s*\$\$\s*$/;
/**
 * What a number inside is no figure the Answer gives: code, markers, links and addresses; and
 * scientific notation ("1.5e+10"), which the figure reader would read as two numbers.
 */
const NOT_PROSE =
  /`[^`\n]*`|\[\^\d{1,4}\]|\[=[^\]\n]*\]|\[[^\]\n]*\](?:\([^)\n]*\)|\[[^\]\n]*\])|<[^>\n]*>|\bhttps?:\/\/\S+|\d[\d.]*[eE][+-]?\d+/g;
const CITATION = /\[\^(\d{1,4})\]/g;
const FIGURE_MARKER = /\[=(\d{1,4})\]/g;
/** Emphasis around a number, which a footnote mark's reading would take in: "**12.3**". */
const EMPHASIS_AFTER = /[*_~]+$/u;
const WORD = /[\p{L}\p{N}_/.-]+/gu;
const FIGURE_AFTER = /^\s*\[=\d{1,4}\]/;
/** Stands for the figure being tried while its text is compared: no figure has it. */
const TRIED = 0;

interface Candidate extends PrintedValue {
  analysis: number;
}

interface Span {
  start: number;
  end: number;
}

/** Whether a sentence's number and a printed value measure the same kind of thing, so they can be compared. */
function comparable(stated: FigureUnit, printed: FigureUnit): boolean {
  switch (stated.kind) {
    case "percent":
    case "points":
      return printed.kind === stated.kind;
    case "times":
      return printed.kind === "times" || printed.kind === "plain";
    case "currency":
      return (
        (printed.kind === "currency" && printed.code === stated.code) || printed.kind === "plain"
      );
    case "other":
      return (printed.kind === "other" && printed.word === stated.word) || printed.kind === "plain";
    // A bare number isn't a ratio's: "42" could be 0.42 or 42%, so it is compared only with an amount.
    case "plain":
      return printed.kind === "plain" || printed.kind === "currency" || printed.kind === "other";
  }
}

/**
 * How far a number may be from the value it was rounded from: half its last
 * place as written ("1.1x", 0.05; "25%", half a percent; "£131.9m", £50,000).
 * One written as approximate is looser: "about £130m" was rounded to its last
 * digit that isn't a zero, and "about 1.3x" is a place either way more.
 */
function tolerance(stated: Figure): number {
  const place =
    (stated.unit.kind === "percent" || stated.unit.kind === "points" ? 0.01 : 1) * stated.scale;
  let step = place * 10 ** -stated.decimals;
  let more = 0;
  if (stated.approximate && stated.decimals > 0) more = step;
  else if (stated.approximate) {
    let written = Math.round(Math.abs(stated.value) / place);
    while (written >= 10 && written % 10 === 0) {
      written /= 10;
      step *= 10;
    }
  }
  return step / 2 + more + 1e-9 * Math.max(1, Math.abs(stated.value));
}

/**
 * Whether `stated` gives `value` at the precision it is shown to, or holds it when it is a range;
 * "about £130m" only to its last digit that isn't a zero. Null where they measure different things
 * or `stated` has no precision to round to.
 */
export function agreesAtShownPrecision(
  stated: Figure,
  { value, unit }: Pick<Figure, "value" | "unit">,
): boolean | null {
  if (!comparable(stated.unit, unit)) return null;
  const low = Math.min(stated.value, stated.rangeTo ?? stated.value);
  const high = Math.max(stated.value, stated.rangeTo ?? stated.value);
  if (stated.approximate) {
    const within = tolerance(stated);
    return value >= low - within && value <= high + within;
  }
  if (!Number.isFinite(value)) return null;
  if (stated.rangeTo !== null) return value >= low && value <= high;
  if (stated.precision === null) return sameNumber(value, stated.value);
  if (stated.precision === undefined || !Number.isFinite(stated.precision) || stated.precision <= 0)
    return null;
  const places = -Math.round(Math.log10(stated.precision));
  if (10 ** -places !== stated.precision) return null;
  const input = (name: string, value: number): FormulaInput => ({
    name,
    value,
    scale: 1,
    scaleWord: null,
    unit: { kind: "plain" },
    decimals: 0,
    approximate: false,
  });
  const result = evaluateFormula("ROUND(source, places) = ROUND(stated, places)", [
    input("source", value),
    input("stated", stated.value),
    input("places", places),
  ]);
  return result.ok && typeof result.value === "boolean" ? result.value : null;
}

/**
 * The figures the Answer writes as its own, by offset in `text`. A table's headings and each
 * row's label name what its figures are, as the checks read a table (`givesValue`), so they are
 * none.
 */
function proseFigures(text: string, language: Language): Figure[] {
  const found: Figure[] = [];
  const lines = text.split("\n");
  let fenced = false;
  let math = false;
  let table: "head" | "delimiter" | "body" | null = null;
  let offset = 0;
  lines.forEach((line, at) => {
    const start = offset;
    offset += line.length + 1;
    const fence = FENCE.test(line);
    const mathFence = !fenced && MATH_FENCE.test(line);
    if (fence) fenced = !fenced;
    if (mathFence) math = !math;
    if (fence || mathFence || fenced || math || HEADING.test(line)) return;
    table = tableStart(lines, at)
      ? "head"
      : table === "head"
        ? "delimiter"
        : table && hasTablePipe(line)
          ? "body"
          : null;
    if (table === "head" || table === "delimiter") return;
    let prose = line.replace(NOT_PROSE, (masked) => " ".repeat(masked.length));
    const [label, ...cells] = table === "body" ? tableCellRanges(line) : [];
    if (label && cells.some((cell) => cell.end > cell.start)) {
      prose = `${prose.slice(0, label.start)}${" ".repeat(label.end - label.start)}${prose.slice(label.end)}`;
    }
    for (const figure of readFigures(prose, { language })) {
      found.push({ ...figure, start: start + figure.start, end: start + figure.end });
    }
  });
  return found;
}

/** The sentence or table row `at` is in: what a Citation beside it cites. */
function claimAround(text: string, sentences: readonly Span[], at: number): Span {
  const sentence = sentences.find((span) => span.start <= at && at < span.end);
  if (sentence) return sentence;
  const from = text.lastIndexOf("\n", at - 1) + 1;
  const to = text.indexOf("\n", at);
  return { start: from, end: to < 0 ? text.length : to };
}

const significantDigits = (value: number) =>
  String(Math.abs(Math.round(value))).replace(/0+$/, "").length;

// "about 40" or "below 100" is as loose as its zeros: rounded that far, a count or a threshold
// would match some printed decimal ("mean 41.6", "74.5").
const wholeAsWritten = (stated: Figure) =>
  stated.decimals === 0 &&
  stated.rangeTo === null &&
  !stated.scaleWord &&
  (!stated.approximate || significantDigits(stated.value) <= 2);

function agrees(stated: Figure, reading: Pick<Figure, "value" | "unit">): boolean {
  if (wholeAsWritten(stated) && !sameNumber(reading.value, stated.value)) return false;
  return agreesAtShownPrecision(stated, reading) === true;
}

/** Only a number this near can round to `stated`; the check itself works each out with a formula. */
function nearness(stated: Figure): number {
  if (wholeAsWritten(stated)) return 0;
  if (!stated.approximate && stated.rangeTo === null && typeof stated.precision === "number")
    return stated.precision;
  return Math.abs(stated.value) / 2 + Math.abs((stated.rangeTo ?? stated.value) - stated.value);
}

/** Printed values by value and unit, in order of value: each is tried once, however often printed. */
interface PrintedGroup {
  value: number;
  reading: Figure;
  candidates: Candidate[];
}

function groupsOf(candidates: readonly Candidate[]): PrintedGroup[] {
  const groups = new Map<string, PrintedGroup>();
  for (const candidate of candidates) {
    const key = JSON.stringify([candidate.value.value, candidate.reading.unit]);
    const group = groups.get(key);
    if (group) group.candidates.push(candidate);
    else
      groups.set(key, {
        value: candidate.value.value,
        reading: candidate.reading,
        candidates: [candidate],
      });
  }
  return [...groups.values()].sort((a, b) => a.value - b.value);
}

function within(groups: readonly PrintedGroup[], value: number, near: number): PrintedGroup[] {
  let low = 0;
  let high = groups.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((groups[middle]?.value ?? 0) < value - near - 1e-9 * Math.abs(value)) low = middle + 1;
    else high = middle;
  }
  const found: PrintedGroup[] = [];
  for (let at = low; at < groups.length; at++) {
    const group = groups[at];
    if (!group || group.value > value + near + 1e-9 * Math.abs(value)) break;
    found.push(group);
  }
  return found;
}

/** The one printed value `stated` matches; null when the values it matches differ or none does. */
function matched(stated: Figure, groups: readonly PrintedGroup[]): PrintedGroup | null {
  const agreeing = within(groups, stated.value, nearness(stated)).filter((group) =>
    agrees(stated, group.reading),
  );
  const exact = agreeing.filter((group) => sameNumber(group.value, stated.value));
  const chosen = exact.length > 0 ? exact : agreeing;
  const [first] = chosen;
  if (!first) return null;
  return chosen.every((each) => sameNumber(each.value, first.value)) ? first : null;
}

/** Of the lines that printed the same value, the one sharing most words with the reply's line. */
function closest(candidates: readonly Candidate[], line: string): Candidate | undefined {
  const words = new Set(line.toLowerCase().match(WORD) ?? []);
  const shared = (candidate: Candidate) =>
    (candidate.value.label.toLowerCase().match(WORD) ?? []).filter((word) => words.has(word))
      .length;
  return candidates.reduce<Candidate | undefined>(
    (best, each) => (!best || shared(each) > shared(best) ? each : best),
    undefined,
  );
}

export interface PrintedNumbersOptions {
  language: Language;
  /** Records a figure as one of the Answer's: its marker, above `above`. */
  record(figure: CalculatedFigure, above: number): number;
}

export interface PrintedNumbersText {
  analyses: readonly AnswerAnalysis[];
  /** The quote a Citation marker stands for; null for a marker with none. */
  quoteOf(marker: number): string | null;
  /** The figure a marker already in the text stands for. */
  figureOf(marker: number): PlacedFigure | null;
}

/**
 * Marks the printed numbers of the texts it is given. A number written the same way from the
 * same printed number is recorded once, however often the text it is in is read again, as a
 * Note's text is while it is written.
 */
export function createPrintedNumbers(options: PrintedNumbersOptions) {
  const recorded = new Map<string, number>();
  const kept = new Map<number, Set<string>>();
  // A Note's text is read again as it streams, while the Analyses stay the same.
  let grouped: { runs: readonly AnswerAnalysis[]; groups: PrintedGroup[] } | null = null;
  return (text: string, given: PrintedNumbersText): string => {
    const same =
      grouped?.runs.length === given.analyses.length &&
      given.analyses.every((run, at) => grouped?.runs[at] === run);
    if (!grouped || !same) {
      const candidates = given.analyses.flatMap((analysis) =>
        printedValues(analysis).map((printed) => ({ ...printed, analysis: analysis.number })),
      );
      grouped = { runs: [...given.analyses], groups: groupsOf(candidates) };
    }
    const { groups } = grouped;
    if (groups.length === 0) return text;
    const refused = given.analyses.flatMap((analysis) =>
      (analysis.recalculations ?? []).flatMap(({ result, check }) => {
        const figure = analysis.output.results.find((each) => each.name === result);
        if (check.kind !== "differs" || figure?.kind !== "figure") return [];
        // A share is written as its fraction or in points ("0.999", "99.9"), whichever it was given.
        const share =
          figure.unit !== null && readFigures(`1${figure.unit}`)[0]?.unit.kind === "percent";
        return share ? [figure.value, figure.value / 100, figure.value * 100] : [figure.value];
      }),
    );
    // A marker the model wrote with no figure stays one: a printed figure never takes its number.
    const above = Math.max(
      0,
      ...[...text.matchAll(FIGURE_MARKER)].map((found) => Number(found[1])),
    );
    const sentences = paragraphsOf(text).flatMap((paragraph) => paragraph.sentences);
    const placed = new Map<number, PlacedFigure>();
    const figureOf = (marker: number) => placed.get(marker) ?? given.figureOf(marker);
    const cited = (stated: Figure, claim: Span) =>
      [...text.slice(claim.start, claim.end).matchAll(CITATION)].some((found) => {
        const quote = given.quoteOf(Number(found[1]));
        if (!quote) return false;
        return readFigures(quote, figureContextOf(quote)).some((figure) =>
          readingsOf(figure).some((reading) => agrees(stated, reading)),
        );
      });
    let marked = text;
    // From the end, so each number's offsets hold while the ones after it become markers.
    for (const read of proseFigures(text, options.language).reverse()) {
      const chars = read.chars.replace(EMPHASIS_AFTER, "");
      const stated = { ...read, chars, end: read.start + chars.length };
      if (stated.ambiguous.length > 0 || FIGURE_AFTER.test(text.slice(stated.end))) continue;
      if (cited(stated, claimAround(text, sentences, stated.start))) continue;
      // At the reply's own rounding even for a whole number: a mismatch is never shown as a figure.
      // In the stated number's own unit: a figure()'s unit is the code's word for it ("%", "percent").
      const refuses = (value: number) =>
        agreesAtShownPrecision(stated, { value, unit: stated.unit });
      if (refused.some(refuses)) continue;
      const group = matched(stated, groups);
      const from = marked.lastIndexOf("\n", stated.start - 1) + 1;
      const to = marked.indexOf("\n", stated.end);
      const source =
        group && closest(group.candidates, marked.slice(from, to < 0 ? undefined : to));
      if (!source) continue;
      const figure: CalculatedFigure = {
        label: source.value.label,
        formula: "",
        inputs: [],
        value: source.value.value,
        unit: source.reading.unit,
        approximate: false,
        shown: stated.chars,
        show: {
          language: options.language,
          as: null,
          decimals: stated.decimals <= 10 ? stated.decimals : null,
          scale: stated.scaleWord,
        },
        literals: [],
        engine: FORMULA_VERSION,
        written: null,
        analysis: { analysis: source.analysis, result: source.value.name },
      };
      const at = (marker: number) =>
        `${marked.slice(0, stated.start)}[=${marker}]${marked.slice(stated.end)}`;
      // A figure's place reads only its own line.
      const line = (text: string, end: number) => text.slice(from, end < 0 ? undefined : end);
      const shift = `[=${TRIED}]`.length - (stated.end - stated.start);
      const tried = withFigureText(line(at(TRIED), to < 0 ? to : to + shift), (marker) =>
        marker === TRIED ? figure : figureOf(marker),
      );
      if (tried !== withFigureText(line(marked, to), figureOf)) continue;
      const key = JSON.stringify([source.analysis, source.value.name, stated.chars]);
      const names = kept.get(source.analysis) ?? new Set<string>();
      // A Note keeps a run's values up to its results' limit: past it, it would keep none of them.
      const run = given.analyses.find((analysis) => analysis.number === source.analysis);
      const results = run?.output.results.filter((each) => each.kind === "figure").length ?? 0;
      if (!names.has(source.value.name) && names.size + results >= ANALYSIS_LIMITS.figures)
        continue;
      names.add(source.value.name);
      kept.set(source.analysis, names);
      const marker = recorded.get(key) ?? options.record(figure, above);
      recorded.set(key, marker);
      placed.set(marker, figure);
      marked = at(marker);
    }
    return marked;
  };
}
