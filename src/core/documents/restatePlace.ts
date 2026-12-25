import { locationOf } from "../../shared/locations";
import type { TextRange } from "../../shared/quoteMatch";
import { quoteInText } from "../../shared/quoteWindows";
import type { RestatedPlace } from "../../shared/restated";
import { joinUnits, numbersIn, quoteInUnits } from "../../shared/unitQuotes";
import type { PageText } from "./passages";

export interface Restated {
  now: RestatedPlace;
  reworded: boolean;
  leftOut: boolean;
}

/** The two readings of a Document's file, ready to look its quotes up in. */
export interface Readings {
  was: readonly PageText[];
  now: readonly PageText[];
}

/** Where the quote stands, in the stretch `near` rather than elsewhere: "14:03" is in many rows. */
export function quoteNear(
  units: readonly PageText[],
  quote: string,
  near: TextRange | undefined,
): TextRange[] | null {
  const text = near && joinUnits(units).text.slice(near.start, near.end);
  const found = text ? quoteInText(text, quote, { numbers: numbersIn(units) }) : null;
  return near && found
    ? found.map((range) => ({
        ...range,
        start: range.start + near.start,
        end: range.end + near.start,
      }))
    : quoteInUnits(units, quote);
}

/** `ranges`: where the quote is known to stand. */
export const placed = (
  units: readonly PageText[],
  quote: string,
  { near, ranges }: { near?: TextRange | undefined; ranges?: readonly TextRange[] } = {},
): RestatedPlace | null => {
  const found = quoteNear(units, quote, near);
  return found
    ? {
        quote,
        pageFrom: units[0]?.page ?? null,
        pageTo: units.at(-1)?.page ?? null,
        location: locationOf(units, ranges ?? found),
      }
    : null;
};
