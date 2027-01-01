import { wordImportProgressOf } from "../shared/wordFiles";
import type { Logger } from "./adapters";
import { MIND_WORD_FIELD, type WordImportProgress } from "./api";
import type { MindContent } from "./mindContent";
import { isRefusedWrite } from "./refusedWrites";
import type { Database } from "./storage";
import { unsavedReason } from "./unsavedChanges";

/**
 * How often the app has opened a Note's Word package by itself and not come to the end of it, in
 * `word_packages.openings`: counted before the package is read, so one that stops the app isn't
 * opened at every start (#5195).
 */
export function createWordPackageOpenings({
  db,
  content,
  log,
}: {
  db: Database;
  content: Pick<MindContent, "upgrade">;
  log: Logger;
}) {
  const open = new Set<string>();

  const notStored = (mindId: string, error: unknown): void => {
    if (!isRefusedWrite(error)) throw error;
    log.error("word.package.openingNotStored", { mindId, reason: unsavedReason(error) });
  };

  const setBack = (mindId: string): void => {
    db.run(
      "UPDATE word_packages SET openings = 0 WHERE mind_id = ? AND deleted_at IS NULL AND openings > 0",
      [mindId],
    );
    open.delete(mindId);
  };

  const countFromStart = (mindId: string): void => {
    try {
      db.background(() => setBack(mindId));
    } catch (error) {
      notStored(mindId, error);
    }
  };

  return {
    countFromStart,
    /** An import's own row counts its first opening. */
    began: (mindId: string) => open.add(mindId),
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
        if (counted) open.add(mindId);
        else log.error("word.package.leftStopped", { mindId });
        return counted !== undefined;
      } catch (error) {
        notStored(mindId, error);
        return false;
      }
    },
    /**
     * The app ends in good order: no package open now is what stopped it. No later try can say so,
     * so these writes wait for another program as long as the User's own.
     */
    putAllOff(): void {
      for (const mindId of [...open]) {
        try {
          setBack(mindId);
        } catch (error) {
          notStored(mindId, error);
          return;
        }
      }
    },
    /** Has the Note say that its import has stopped, or that it goes on. */
    sayStopped(mindId: string, stopped: boolean): void {
      try {
        content.upgrade(mindId, ({ doc }) => {
          const progress = doc && wordImportProgressOf(doc);
          if (!progress || (progress.stopped === true) === stopped) return;
          const { done, total } = progress;
          doc.getMap(MIND_WORD_FIELD).set("import", {
            done,
            total,
            ...(stopped && { stopped: true }),
          } satisfies WordImportProgress);
        });
      } catch (error) {
        log.error("word.import.stateNotKept", {
          mindId,
          error: error instanceof Error ? error.name : "unknown",
        });
      }
    },
  };
}
