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
  const readings = new Set([written, fromData(written), withoutCellLabels(written, units)]);
  const found = [...readings].find((quote) => quoteInUnits(units, quote, matching));
  return found ?? quoteWithoutWorkedValues(units, written, matching) ?? written;
}
