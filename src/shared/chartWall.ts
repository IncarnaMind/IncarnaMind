import type { CalculatedFigureAttributes, CitationAttributes } from "../core/api";
import { type ChartAttributes, listedRows, valueCitations } from "./charts";

/** Whether any value in `chart` (drawn or cut) came from an Analysis table. */
export const hasAnalysisValue = (chart: Pick<ChartAttributes, "data">): boolean =>
  listedRows(chart.data).some((row) => row.values.some((value) => value?.fromAnalysis === true));

/**
 * True when any value in `chart` (drawn or cut) cites or calculates from a blocked Document.
 * Evaluates every value rather than short-circuiting so stateful wall gates record every source.
 */
export function chartHasBlockedValue(
  chart: ChartAttributes,
  citationBlocked: (citation: Partial<CitationAttributes>) => boolean,
  figureBlocked?: (figure: CalculatedFigureAttributes) => boolean,
): boolean {
  let blocked = false;
  for (const row of listedRows(chart.data)) {
    for (const value of row.values) {
      if (!value) continue;
      const cites = [
        ...valueCitations(value),
        ...(value.inputs ?? []),
        ...(value.citation ? [value.citation] : []),
        ...(value.citations ?? []),
      ];
      for (const cite of cites) {
        if (citationBlocked(cite)) blocked = true;
      }
      if (value.figure && figureBlocked?.(value.figure)) blocked = true;
    }
  }
  return blocked;
}
