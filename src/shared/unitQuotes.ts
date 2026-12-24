/** The text of cited Units as the check reads it, and where a quote is in it. */
import { asReadBefore } from "./drawnRadicals";
import { hasPictureText, ownPart } from "./pictureText";
import type { MatchOptions, TextRange } from "./quoteMatch";
import { quoteInText } from "./quoteWindows";
import type { UnitText } from "./units";

/** The text of cited Units as the check reads it, joined by line breaks, with where each starts. */
export function joinUnits(units: readonly UnitText[]): { text: string; starts: number[] } {
  let text = "";
  const starts: number[] = [];
  units.forEach((unit, index) => {
    if (index > 0) text += "\n";
    starts.push(text.length);
    text += unit.text;
  });
  return { text, starts };
}

type QuoteOptions = Pick<MatchOptions, "lostLigatures" | "unique"> & { near?: TextRange };

/**
 * Where a quote is in the text of Units (see `joinUnits`), matched as the
 * Citation check matches it, number formatting normalised in sheets' rows,
 * and in slides when the quote isn't found as it is (see `numbersIn`; and
 * lost f-ligatures forgiven with `lostLigatures`; `near`: see `quoteInText`); null if not there.
 *
 * The file's own text is looked through first, as it reads without its pictures' words: a quote
 * found before the pictures were read is found in the same place after (#5038).
 */
export function quoteInUnits(
  units: readonly UnitText[],
  quote: string,
  options: QuoteOptions = {},
): TextRange[] | null {
  if (units.some(hasPictureText)) {
    const found = quoteInOwnText(units, quote, options);
    if (found) return found;
  }
  return quoteInJoined(units, quote, options);
}

function quoteInJoined(
  units: readonly UnitText[],
  quote: string,
  options: QuoteOptions,
): TextRange[] | null {
  const { text } = joinUnits(units);
  const matching = { ...options, numbers: numbersIn(units) };
  const found = quoteInText(text, quote, matching);
  const before = found ? null : asReadBefore(text, quote);
  return before === null ? found : quoteInText(before, quote, matching);
}

/** `quoteInJoined` over the Units without their pictures' words, its places as `joinUnits` has them. */
function quoteInOwnText(
  units: readonly UnitText[],
  quote: string,
  { near, ...options }: QuoteOptions,
): TextRange[] | null {
  const own = units.map(ownPart);
  const { starts: ownStarts } = joinUnits(own);
  const { starts } = joinUnits(units);
  const lengthOf = (index: number) => own[index]?.text.length ?? 0;
  const inOwn = (offset: number): number => {
    const index = starts.findLastIndex((start) => start <= offset);
    const within = Math.min(offset - (starts[index] ?? 0), lengthOf(index));
    return (ownStarts[index] ?? 0) + within;
  };
  const nearOwn = near && { start: inOwn(near.start), end: inOwn(near.end) };
  if (nearOwn && nearOwn.start >= nearOwn.end) return null;
  const found = quoteInJoined(own, quote, { ...options, ...(nearOwn && { near: nearOwn }) });
  return (
    found?.flatMap((range) =>
      units.flatMap((_, index) => {
        const base = ownStarts[index] ?? 0;
        const from = Math.max(range.start, base);
        const to = Math.min(range.end, base + lengthOf(index));
        const moved = (starts[index] ?? 0) - base;
        return from < to ? [{ ...range, start: from + moved, end: to + moved }] : [];
      }),
    ) ?? null
  );
}

/**
 * How number formatting is matched in Units: normalised in sheets' rows; in
 * slides, whose charts are stored as the values the file caches and drawn in
 * its number formats, only when a quote isn't found as it is (#76).
 */
export function numbersIn(units: readonly Pick<UnitText, "kind">[]): MatchOptions["numbers"] {
  if (units.some((unit) => unit.kind === "rows")) return true;
  return units.some((unit) => unit.kind === "slide") ? "if-needed" : false;
}
