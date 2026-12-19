import type { AskedQuote } from "../../../core/api";
import { citationLocation, formatLocation, type Translate } from "../../../shared/locations";

/** An area's chip says "Figure · p. 7", or just "Figure" where its Location names no place. */
export function areaLabel(quote: AskedQuote, t: Translate): { where: string; label: string } {
  const location = citationLocation(quote);
  const where = location ? formatLocation(location, t) : "";
  return {
    where,
    label: where ? t("composer.chip.area", { location: where }) : t("composer.chip.figure"),
  };
}
