/** A quote that holds, or covers, the numbers Word draws before paragraphs (#5023). */
import { holdsListNumber, withoutListNumbers } from "./listNumbers";
import { joinUnits, quoteInUnits } from "./locations";
import type { TextRange } from "./quoteMatch";
import { quoteInText } from "./quoteWindows";
import type { UnitText } from "./units";

/**
 * The Units' own words where a quote that gives such a number was `found`, told there from a
 * figure; null for a quote that gives none, which still holds once its clause has another number.
 */
export function numberedWords(
  units: readonly UnitText[],
  quote: string,
  found: readonly TextRange[],
): string | null {
  const { text } = joinUnits(units);
  const words = found.map(({ start, end }) => text.slice(start, end)).join(" … ");
  if (!holdsListNumber(words) || quoteInText(withoutListNumbers(words), quote, {})) return null;
  return words;
}

/** A quote as a page has its words where it draws those numbers but holds none of their characters. */
export function quoteAsDrawn(units: readonly UnitText[], quote: string): string {
  if (!units.some((unit) => holdsListNumber(unit.text))) return quote;
  const found = quoteInUnits(units, quote);
  return withoutListNumbers((found && numberedWords(units, quote, found)) ?? quote);
}

export const quotesAsDrawn = <T extends { quote: string }>(
  units: readonly UnitText[],
  quoting: readonly T[],
): T[] => quoting.map((each) => ({ ...each, quote: quoteAsDrawn(units, each.quote) }));
