import { parseUnreadParts } from "../../shared/unreadFiles";
import type { ProcessingResult } from "./processing";

/**
 * A new version of a Document already indexed that names a sheet damaged which its last good
 * version didn't is read as a version that can't be read (ADR-0010, #3963): it replaces nothing,
 * and the last good one stays searched with the failure shown. The same bytes read again, and a
 * Document with no version indexed, keep the sheets read before the damage.
 */
export function withNewDamage(
  last: { contentHash: string | null; unreadParts: string | null; indexed: boolean },
  result: ProcessingResult,
): ProcessingResult {
  if (result.outcome !== "ready" || !last.indexed || result.contentHash === last.contentHash)
    return result;
  const before = new Set(parseUnreadParts(last.unreadParts)?.damagedSheets ?? []);
  const damaged = (result.parts?.damagedSheets ?? []).filter((name) => !before.has(name));
  if (damaged.length === 0) return result;
  return {
    ...result,
    outcome: "failed",
    reason: "unreadable",
    message: `Sheets that couldn't be read whole: ${damaged.join(", ")}.`,
  };
}
