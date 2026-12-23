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

function figuresIn(text: string, context: FigureContext): Figure[] {
  if (!MAY_HOLD_FIGURE.test(text)) return [];
  try {
    return readFigures(text, context);
  } catch (error) {
    console.error("A figure left in an exported file couldn't be looked for.", error);
    return [];
  }
}

/** A whole figure with its unit and sign: "4.2 million" and "4.2m" are one, "4.2%" and "14.2" others. */
const keyOf = ({ value, rangeTo, unit }: Figure): string =>
  [value, rangeTo ?? "", unit.kind, measureOf(unit) ?? ""].join("|");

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
    const read = new Set(figuresIn(now, context).map(keyOf));
    const before = figuresIn(words, context);
    const stood = new Set(before.map(keyOf));
    // A figure taken out and not replaced is a sentence cut, not a figure corrected.
    if ([...read].every((key) => stood.has(key))) continue;
    for (const figure of before) {
      const key = keyOf(figure);
      if (!read.has(key) && !corrected.has(key)) corrected.set(key, figure);
    }
  }
  if (corrected.size === 0) return null;
  for (const each of text())
    for (const figure of figuresIn(each, context)) corrected.delete(keyOf(figure));
  const found = new Set<string>();
  const kinds = new Set<PlaceText["kind"]>();
  for (const { kind, text: held, plotted } of places) {
    const here = plotted
      ? [...corrected].flatMap(([key, figure]) =>
          TELLING.test(figure.chars) && drawnAs(figure, Number(held)) ? [key] : [],
        )
      : figuresIn(held, context)
          .map(keyOf)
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
