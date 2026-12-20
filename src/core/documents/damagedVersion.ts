import { parseUnreadParts } from "../../shared/unreadFiles";
import { parseFileProperties } from "./fileProperties";
import type { ProcessingResult } from "./processing";

type Read = Exclude<ProcessingResult, { outcome: "stopped" }>;

/**
 * A new version of a Document already indexed that names a sheet damaged which its last good
 * version didn't is read as a version that can't be read (ADR-0010, #3963): it replaces nothing,
 * and the last good one stays searched with the failure shown. A sheet left out because it is
 * hidden is separate from damage and never bypasses this guard on its own. Only the same bytes
 * read again, a Document with no version indexed, or a reading after the User turned hidden
 * sheets off on a version that had indexed hidden sheets replaces it (so withdrawn hidden-sheet
 * text leaves search at once).
 */
export function withNewDamage(
  last: {
    content_hash: string | null;
    unread_parts: string | null;
    file_properties: string | null;
    indexed_read_hidden_sheets: number;
  },
  indexed: () => boolean,
  result: Read,
  readHiddenSheets: boolean,
): Read {
  if (result.outcome !== "ready" || result.contentHash === last.content_hash) return result;
  const lastHadHidden = parseFileProperties(last.file_properties)?.sheets?.hidden !== 0;
  if (last.indexed_read_hidden_sheets === 1 && !readHiddenSheets && lastHadHidden) return result;
  const lastParts = parseUnreadParts(last.unread_parts);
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
