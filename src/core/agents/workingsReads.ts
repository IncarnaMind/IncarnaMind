import type { AnalysisEnd } from "../../shared/analysis";
import { isUnrunAnalysisWait } from "../analysis/recorder";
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

/** Phase reported when an analysis wait ended before running code, or null if it ran (#4213). */
export function unrunAnalysisPhase(end: AnalysisEnd): "still-starting" | "busy" | null {
  if (!isUnrunAnalysisWait(end)) return null;
  return end.kind === "unavailable" && end.reason === "busy" ? "busy" : "still-starting";
}

/** Keeps bounded stored reports in memory, evicting oldest entries first (#3941). */
export function keepStoredReport<T extends { report: string }>(
  reports: Map<string, T>,
  id: string,
  entry: T,
  maxCount = 500,
  maxChars = 5 * 1024 * 1024,
): void {
  reports.set(id, entry);
  let keptChars = 0;
  for (const each of reports.values()) keptChars += each.report.length;
  for (const [old, each] of reports) {
    if (reports.size <= maxCount && keptChars <= maxChars) break;
    if (old === id) continue;
    keptChars -= each.report.length;
    reports.delete(old);
  }
}
