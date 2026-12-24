import { quoteInUnits } from "../../shared/locations";
import { hasPictureText, ownPart } from "../../shared/pictureText";
import type { UnitText } from "../../shared/units";

/** Whether a quote was read from a scan, or from a picture on a page of text; null for neither. */
export function readFrom(units: readonly UnitText[], quote: string): "scan" | "picture" | null {
  const scans = units.flatMap(({ label }) => (label?.scan ? [label.scan] : []));
  if (scans.length > 0) return scans.some((scan) => !scan.picture) ? "scan" : "picture";
  if (!units.some(hasPictureText) || quoteInUnits(units.map(ownPart), quote)) return null;
  return quoteInUnits(units, quote) ? "picture" : null;
}
