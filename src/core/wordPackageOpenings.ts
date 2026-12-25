import type { Logger } from "./adapters";
import { isRefusedWrite } from "./refusedWrites";
import type { Database } from "./storage";
import { unsavedReason } from "./unsavedChanges";

/**
 * How often the app has opened a Note's Word package by itself and not come to the end of it, in
 * `word_packages.openings`: counted before the package is read, so one that stops the app isn't
 * opened at every start (#5195).
 */
export function createWordPackageOpenings({ db, log }: { db: Database; log: Logger }) {
  const notStored = (mindId: string, error: unknown): void => {
    if (!isRefusedWrite(error)) throw error;
    log.error("word.package.openingNotStored", { mindId, reason: unsavedReason(error) });
  };

  return {
    countFromStart(mindId: string): void {
      try {
        db.run("UPDATE word_packages SET openings = 0 WHERE mind_id = ? AND deleted_at IS NULL", [
          mindId,
        ]);
      } catch (error) {
        notStored(mindId, error);
      }
    },
    /**
     * False when the package isn't to be opened: after the second stop, or, until the next start,
     * when its opening can't be written.
     */
    opened(mindId: string): boolean {
      try {
        const counted = db.get(
          `UPDATE word_packages SET openings = openings + 1
           WHERE mind_id = ? AND deleted_at IS NULL AND openings < 2 RETURNING id`,
          [mindId],
        );
        if (!counted) log.error("word.import.leftStopped", { mindId });
        return counted !== undefined;
      } catch (error) {
        notStored(mindId, error);
        return false;
      }
    },
  };
}
