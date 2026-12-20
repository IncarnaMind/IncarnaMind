import { quoteInUnits } from "../../shared/locations";
import type { MatchOptions } from "../../shared/quoteMatch";
import type { PageText } from "../documents/passages";
import { fromData } from "../promptData";
import { withoutCellLabels } from "./wideRows";
import { quoteWithoutWorkedValues } from "./workedQuotes";

/**
 * A model's quote as these Units hold it: as written, else with the prompt tags its Passage was
 * shown with defused (#2423) taken back, else without the labels a wide sheet's rows were given
 * out with, else without the formula results IncarnaMind filled in (#3963). A Document's own
 * "&lt;" is never changed.
 */
export function quoteAsIn(
  units: readonly PageText[],
  written: string,
  matching: Pick<MatchOptions, "lostLigatures">,
): string {
  const decoded = fromData(written);
  const readings = new Set([
    written,
    decoded,
    withoutCellLabels(written, units),
    withoutCellLabels(decoded, units),
  ]);
  for (const quote of readings) if (quoteInUnits(units, quote, matching)) return quote;
  for (const quote of readings) {
    const stored = quoteWithoutWorkedValues(units, quote, matching);
    if (stored) return stored;
  }
  return written;
}
