import { parseUnreadParts } from "../../shared/unreadFiles";
import type { ProcessingResult } from "./processing";

type Read = Exclude<ProcessingResult, { outcome: "stopped" }>;

/**
 * A new version of a Document already indexed that names a sheet damaged which its last good
 * version didn't is read as a version that can't be read (ADR-0010, #3963): it replaces nothing,
 * and the last good one stays searched with the failure shown. The same bytes read again, a
 * Document with no version indexed, and a reading that leaves out hidden sheets the last good one
 * read keep the sheets read before the damage.
 */
export function withNewDamage(
  last: { content_hash: string | null; unread_parts: string | null },
  indexed: () => boolean,
  result: Read,
): Read {
  if (result.outcome !== "ready" || result.contentHash === last.content_hash) return result;
  const lastParts = parseUnreadParts(last.unread_parts);
  // Leaving out hidden sheets the last good version read is the User taking their reading back:
  // that version's text of them must not stay searched.
  const read = new Set(lastParts?.hiddenSheets ?? []);
  if ((result.parts?.hiddenSheets ?? []).some((name) => !read.has(name))) return result;
  const before = new Set(lastParts?.damagedSheets ?? []);
  const damaged = (result.parts?.damagedSheets ?? []).filter((name) => !before.has(name));
  if (damaged.length === 0 || !indexed()) return result;
  return {
    ...result,
    outcome: "failed",
    reason: "unreadable",
    message: `Sheets that couldn't be read whole: ${damaged.join(", ")}.`,
  };
}
