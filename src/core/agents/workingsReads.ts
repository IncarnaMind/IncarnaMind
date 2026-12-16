import type { AnalysisCodeRead } from "../analysis/tool";
import type { RunCallRead } from "./readCoverage";

/** Maps `analysisTool` workbook/table coverage entries into `RunCallRead` entries for turn coverage tracking (#3977). */
export function runCallReadsFromCode(rawCodeReads: readonly AnalysisCodeRead[]): RunCallRead[] {
  return rawCodeReads.map((each) => ({
    documentId: each.documentId,
    contentHash: each.contentHash,
    totalParts: 0,
    via: "code" as const,
    ...(each.sheet !== null && each.requiredSheets !== null
      ? {
          codeSheets: {
            sheet: each.sheet,
            requiredSheets: each.requiredSheets,
            wholeSheet: each.wholeSheet,
          },
        }
      : { codePartialOnly: true as const }),
  }));
}
