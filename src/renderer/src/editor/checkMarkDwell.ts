import { useEffect } from "react";
import { recordUsage } from "../usage";

/** How long a check mark's card stays open before it counts as read (#4048). */
export const CHECK_MARK_DWELL_MS = 2_000;

/** Mark ids already recorded in this window session so re-opening one never double-counts. */
const seenMarkIds = new Set<string>();

/** Clears the session deduplication set (for tests). */
export function resetReadCheckMarks(): void {
  seenMarkIds.clear();
}

/**
 * Records `check_mark_opened` once per `markId` in a window session after its card stays open for
 * `CHECK_MARK_DWELL_MS`, skipping cards opened automatically rather than by the User.
 */
export function useRecordCheckMarkDwell(options: {
  markId: string;
  open: boolean;
  eligible: boolean;
}): void {
  const { markId, open, eligible } = options;
  useEffect(() => {
    if (!open || !eligible || seenMarkIds.has(markId)) return;
    const timer = setTimeout(() => {
      if (seenMarkIds.has(markId)) return;
      seenMarkIds.add(markId);
      recordUsage({ event: "check_mark_opened", fields: {} });
    }, CHECK_MARK_DWELL_MS);
    return () => clearTimeout(timer);
  }, [markId, open, eligible]);
}
