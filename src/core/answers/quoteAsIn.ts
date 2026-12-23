import { quoteInUnits } from "../../shared/locations";
import { numberedWords } from "../../shared/numberedQuotes";
import { quoteInVaultUnits } from "../../shared/obsidianQuote";
import type { MatchOptions } from "../../shared/quoteMatch";
import type { PageText } from "../documents/passages";
import { fromData } from "../promptData";
import { withoutCellLabels } from "./wideRows";
import { quoteWithoutWorkedValues } from "./workedQuotes";

/**
 * A model's quote as these Units hold it: as written, else with the prompt tags its Passage was
 * shown with defused (#2423) taken back, else without the labels a wide sheet's rows were given
 * out with, else without the formula results IncarnaMind filled in (#3963), else (for an Obsidian
 * vault note, #576) matched against its shown words and mapped back to the file's raw characters.
 */
export function quoteAsIn(
  units: readonly PageText[],
  written: string,
  matching: Pick<MatchOptions, "lostLigatures">,
  obsidianVault = false,
): string {
  const decoded = fromData(written);
  const readings = new Set([
    written,
    decoded,
    withoutCellLabels(written, units),
    withoutCellLabels(decoded, units),
  ]);
  for (const quote of readings) {
    const found = quoteInUnits(units, quote, matching);
    if (found) return numberedWords(units, quote, found) ?? quote;
  }
  for (const quote of readings) {
    const stored = quoteWithoutWorkedValues(units, quote, matching);
    if (stored) return stored;
  }
  if (obsidianVault) {
    for (const quote of readings) {
      const raw = quoteInVaultUnits(units, quote, matching);
      if (raw) return raw;
    }
  }
  return written;
}
