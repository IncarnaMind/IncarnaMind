import {
  type Figure,
  type FigureContext,
  figureContextOf,
  MAY_HOLD_FIGURE,
  measureOf,
  readFigures,
} from "../../../shared/figures";
import type { LeftFigures } from "../../api";

/** A paragraph of the text the User corrects, as it read before and reads now. */
export interface ChangedText {
  before: string;
  now: string;
}

/** Words of the file the User can't reach on the page. */
export interface PlaceText {
  kind: LeftFigures["places"][number];
  text: string;
  /** The text is a number a chart draws, whose unit is on its axis or in its title. */
  plotted?: true;
}

/** Stands for what a text holds that isn't its words, so the figures beside it aren't read as one. */
export const NOT_WORDS = "￼";

/** `MAY_HOLD_FIGURE`, of full-width digits too. */
export const mayHoldFigure = (text: string): boolean =>
  MAY_HOLD_FIGURE.test(text.normalize("NFKC"));

export function figuresIn(text: string, context: FigureContext = {}): Figure[] {
  if (!mayHoldFigure(text)) return [];
  try {
    return readFigures(text, context);
  } catch (error) {
    console.error("An exported file's figures couldn't be read.", error);
    return [];
  }
}

/** A whole figure with its unit and sign: "4.2 million" and "4.2m" are one, "4.2%" and "14.2" others. */
const keyOf = ({ value, rangeTo, unit }: Figure): string =>
  [value, rangeTo ?? "", unit.kind, measureOf(unit) ?? ""].join("|");

const currencyOf = ({ unit }: Figure): string => (unit.kind === "currency" ? unit.code : "");

/** The figure in its own currency, for one corrected in its currency alone. */
const inCurrency = (figure: Figure): string => `${keyOf(figure)}|${currencyOf(figure)}`;

function counted(figures: readonly Figure[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const key of figures.map(inCurrency)) counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
}

/** "7" is in many charts by chance; "4.2" and "4200000" seldom are. */
const TELLING = /[1-9]\D*\d/;

/** Whether a chart draws `figure`: its value, or the number as written ("4.2" of "4.2 million"). */
const drawnAs = ({ value, scale, unit }: Figure, plotted: number): boolean => {
  const written = [value, value / scale, ...(unit.kind === "percent" ? [value * 100] : [])];
  return written.some((each) => Math.abs(each - plotted) <= Math.abs(each) * 1e-9);
};

/**
 * The figures the User corrected that stand nowhere in the text any more and still stand elsewhere
 * in the file, as they were written, and where. Null for none.
 */
export function leftFigures(
  changed: readonly ChangedText[],
  text: () => Iterable<string>,
  places: readonly PlaceText[],
): LeftFigures | null {
  if (changed.length === 0 || places.length === 0) return null;
  const context = figureContextOf(changed.map(({ before }) => before).join("\n"));
  const corrected = new Map<string, Figure>();
  for (const { before: words, now } of changed) {
    const before = figuresIn(words, context);
    const after = figuresIn(now, context);
    const [stood, read] = [counted(before), counted(after)];
    // A figure taken out and not replaced is a sentence cut, not a figure corrected.
    if (![...read].some(([key, count]) => count > (stood.get(key) ?? 0))) continue;
    const values = new Set(after.map(keyOf));
    for (const figure of before) {
      if (read.has(inCurrency(figure))) continue;
      const key = values.has(keyOf(figure)) ? inCurrency(figure) : keyOf(figure);
      if (!corrected.has(key)) corrected.set(key, figure);
    }
  }
  if (corrected.size === 0) return null;
  for (const each of text())
    for (const figure of figuresIn(each, context))
      for (const key of [keyOf(figure), inCurrency(figure)]) corrected.delete(key);
  const found = new Set<string>();
  const kinds = new Set<PlaceText["kind"]>();
  for (const { kind, text: held, plotted } of places) {
    const here = plotted
      ? [...corrected].flatMap(([key, figure]) =>
          // A chart's bare number says no currency, so one corrected in that alone is right there.
          key === keyOf(figure) &&
          TELLING.test(figure.chars.normalize("NFKC")) &&
          drawnAs(figure, Number(held))
            ? [key]
            : [],
        )
      : figuresIn(held, context)
          .flatMap((figure) => [keyOf(figure), inCurrency(figure)])
          .filter((key) => corrected.has(key));
    for (const key of here) found.add(key);
    if (here.length > 0) kinds.add(kind);
  }
  return found.size === 0
    ? null
    : {
        figures: [...corrected].flatMap(([key, { chars }]) => (found.has(key) ? [chars] : [])),
        places: [...kinds],
      };
}
