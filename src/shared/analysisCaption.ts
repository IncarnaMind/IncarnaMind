import type * as Y from "yjs";
import { ANALYSIS_TABLE_ATTRIBUTE, ANALYSIS_TABLE_NODE } from "../core/api";
import { sameTableKey } from "./analysis";
import { figureRunsFor, readTableBinding } from "./figureRuns";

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
