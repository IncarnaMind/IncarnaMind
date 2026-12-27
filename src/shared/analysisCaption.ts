import type * as Y from "yjs";
import {
  ANALYSIS_TABLE_ATTRIBUTE,
  ANALYSIS_TABLE_NODE,
  type RetainedFigureAnalysis,
} from "../core/api";
import type { Language } from "../core/language";
import { sameTableKey } from "./analysis";
import { figureRunsFor, readTableBinding } from "./figureRuns";
import { figureText } from "./figures";
import { translate } from "./i18n";

/** The Analysis's own name for a caption marker, if its run is still kept. */
export function analysisCaptionTitle(
  doc: Y.Doc | null,
  attributes: Record<string, unknown>,
): string | null {
  const binding = readTableBinding(attributes[ANALYSIS_TABLE_ATTRIBUTE]);
  if (!doc || !binding) return null;
  const runs = figureRunsFor(doc, [{ type: ANALYSIS_TABLE_NODE, attrs: attributes }]);
  return (
    runs.flatMap((run) => run.tables ?? []).find((table) => sameTableKey(table.key, binding.table))
      ?.label ?? null
  );
}

/**
 * An Analysis table's footnote in Word, PDF and Markdown (#2378): the Analysis, and the rows of
 * each file it read, "from 40 rows of Orders.csv and 4 rows of Regions.csv".
 */
export function analysisTableNote(
  run: Pick<RetainedFigureAnalysis, "title" | "inputs">,
  language: Language,
): string {
  const ranges = run.inputs.flatMap((input) =>
    input.kind === "range" ? [{ rows: input.rows, file: input.citation.documentName }] : [],
  );
  const named = ranges.map(({ rows, file }) =>
    translate(language, rows === 1 ? "export.table.source.one" : "export.table.source.other", {
      count: figureText(language, rows),
      file,
    }),
  );
  const last = named.at(-1) ?? "";
  const sources =
    named.length < 2
      ? last
      : `${named.slice(0, -1).join(translate(language, "export.table.comma"))}${translate(language, "export.table.and")}${last}`;
  return translate(language, "export.table.analysis", { title: run.title, sources });
}

/** A footed total under its column: "The rows above add to 35,550", in footing's own words. */
export const footedLine = (footed: { sum: string }, language: Language) =>
  translate(language, "figures.foot.rows", { value: footed.sum });
