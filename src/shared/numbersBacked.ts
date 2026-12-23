import { writtenNumbers } from "../core/transcription/spokenNumbers";
import { type FigureContext, type FigureUnit, readFigures } from "./figures";
import { sameNumber } from "./formula";
import { withoutListNumbers } from "./listNumbers";
import { normaliseText } from "./text";

/** A number as written: digits, with the points and commas between them. */
const NUMBER = /\d+(?:[.,]\d+)*/g;

/** The numbers written in digits in a text, compared without thousands separators ("1,240,000" is 1240000). */
export const writtenDigits = (text: string): string[] =>
  (normaliseText(text).match(NUMBER) ?? []).map((number) =>
    number.replace(/,(?=\d{3}(?!\d))/g, ""),
  );

/** A share, a difference of shares and a multiple each stand apart; every other figure is an amount. */
const measureOf = (unit: FigureUnit): "percent" | "points" | "times" | "amount" =>
  unit.kind === "percent" || unit.kind === "points" || unit.kind === "times" ? unit.kind : "amount";

interface Value {
  value: number;
  measure: ReturnType<typeof measureOf>;
  /** What its scale word multiplies by: 1e3 for "£830k", 1e4 for "126万"; 1 with none. */
  scale: number;
  /** A plain number with no scale word, which a table's header may give a scale ("单位：万元"). */
  bare: boolean;
}

interface Read {
  /** Each figure, as every value it can be read as. */
  figures: { values: Value[]; digits: string[] }[];
  /** Digits written outside any figure: a date, a year, an ordinal, "5-10", "(5)" in a table. */
  loose: string[];
}

function read(text: string, context: FigureContext): Read {
  const written = normaliseText(writtenNumbers(withoutListNumbers(text), { points: true }));
  let rest = written;
  const figures = readFigures(written, context).map((figure) => {
    rest = `${rest.slice(0, figure.start)}${" ".repeat(figure.end - figure.start)}${rest.slice(figure.end)}`;
    // Read with a decimal comma, "£5,000" is 5, which any bare 5 in a quote would back.
    const readings = [
      figure,
      ...figure.ambiguous.flatMap((each) => (each.kind === "separator" ? [] : each.readings)),
    ];
    const values = readings.flatMap((reading): Value[] => {
      const measure = measureOf(reading.unit);
      const { scale } = reading;
      const bare = reading.unit.kind === "plain" && reading.scaleWord === null;
      const to = figure.rangeTo === null ? [] : [{ value: figure.rangeTo, measure, scale, bare }];
      return [{ value: reading.value, measure, scale, bare }, ...to];
    });
    return { values, digits: writtenDigits(figure.chars) };
  });
  return { figures, loose: writtenDigits(rest) };
}

/**
 * A value written with a sign is backed only by the same sign; one written without, by either. A
 * quote cut from a table leaves its header behind, so a bare number backs it at the scale the
 * sentence writes: "Proposal 17 830" backs "£830k".
 */
function backs(stated: Value, given: Value): boolean {
  if (stated.measure !== given.measure) return false;
  const value = stated.value < 0 ? given.value : Math.abs(given.value);
  return (
    sameNumber(stated.value, value) ||
    (given.bare && sameNumber(stated.value, value * stated.scale))
  );
}

/**
 * Whether every number `text` writes is in one of `backing` (#4346). Both sides are read as figures,
 * in digits, words or Chinese numerals, so "two point four million", "2,400,000" and "£2.4 million"
 * are one value, while "-5" isn't "5" and "20%" isn't "20". A figure no figure of `backing` gives is
 * still backed by its digits where `backing` writes them outside any figure ("(5)" in a table row);
 * a number that is no figure (a date, a year, "5-10"), by its digits anywhere in `backing`.
 */
export function numbersBacked(text: string, ...backing: readonly string[]): boolean {
  const sentence = read(text, {});
  if (sentence.figures.length === 0 && sentence.loose.length === 0) return true;
  const quotes = backing.map((each) => read(each, { midLine: true }));
  const values = quotes.flatMap((quote) => quote.figures.flatMap((figure) => figure.values));
  const loose = new Set(quotes.flatMap((quote) => quote.loose));
  const digits = new Set([
    ...loose,
    ...quotes.flatMap((quote) => quote.figures.flatMap((figure) => figure.digits)),
  ]);
  return (
    sentence.figures.every(
      (figure) =>
        figure.values.some((stated) => values.some((given) => backs(stated, given))) ||
        figure.digits.every((each) => loose.has(each)),
    ) && sentence.loose.every((each) => digits.has(each))
  );
}
