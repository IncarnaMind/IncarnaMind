import { parseUnreadParts } from "../../shared/unreadFiles";
import type { ProcessingResult } from "./processing";

type Read = Exclude<ProcessingResult, { outcome: "stopped" }>;

/**
 * A new version of a Document already indexed that names a sheet damaged which its last good
 * version didn't is read as a version that can't be read (ADR-0010, #3963): it replaces nothing,
 * and the last good one stays searched with the failure shown. The same bytes read again, and a
 * Document with no version indexed, keep the sheets read before the damage.
 */
export function withNewDamage(
  last: { content_hash: string | null; unread_parts: string | null },
  indexed: () => boolean,
  result: Read,
): Read {
  if (result.outcome !== "ready" || result.contentHash === last.content_hash) return result;
  const before = new Set(parseUnreadParts(last.unread_parts)?.damagedSheets ?? []);
  const damaged = (result.parts?.damagedSheets ?? []).filter((name) => !before.has(name));
  if (damaged.length === 0 || !indexed()) return result;
  return {
    ...result,
    outcome: "failed",
    reason: "unreadable",
    message: `Sheets that couldn't be read whole: ${damaged.join(", ")}.`,
  };
}
