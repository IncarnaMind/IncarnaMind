import { isRefusedWrite } from "../refusedWrites";
import type { Database } from "../storage";
import { NOT_STOPPED } from "./libraryHelpers";

const STOPPED_MESSAGE = "The app stopped while it was being read.";

/**
 * Which files the app has open by itself, and how often it stopped with one open (#5195).
 * `documents.opened` is written before the first job opens a file and taken off once the last lets
 * go of it, so a stop leaves it there: the next start counts one in `documents.stops`, whatever
 * number of jobs had the file (`countStops`). The end of one job doesn't clear the stops while
 * another still waits for the file, as that one may be what stops the app.
 */
export function createOpenings(db: Database, reportError: (error: unknown) => void) {
  /** What has a file open now, a job or the like, and whose file it is. */
  const open = new Map<object, string>();
  /** The files whose mark is on disk: one that couldn't be taken off is with the next that can. */
  const marked = new Set<string>();
  const waits: ((documentId: string) => boolean)[] = [];
  const isOpen = (documentId: string) => [...open.values()].includes(documentId);
  const mark = (documentId: string, opened: boolean) =>
    db.run("UPDATE documents SET opened = ? WHERE id = ?", [opened ? 1n : 0n, documentId]);

  const rested = (documentId: string): void => {
    const stopped = db.get("SELECT 1 FROM documents WHERE id = ? AND stops > 0", [documentId]);
    if (!stopped || isOpen(documentId) || waits.some((waitsFor) => waitsFor(documentId))) return;
    db.run("UPDATE documents SET stops = 0 WHERE id = ?", [documentId]);
  };
  const takeMarksOff = (): void => {
    for (const id of [...marked].filter((each) => !isOpen(each))) {
      mark(id, false);
      marked.delete(id);
      rested(id);
    }
  };
  const closed = (by: object): void => {
    const documentId = open.get(by);
    if (documentId === undefined) return;
    open.delete(by);
    try {
      db.background(() => {
        takeMarksOff();
        rested(documentId);
      });
    } catch (error) {
      reportError(error);
    }
  };

  return {
    /** Tells of a kind of job that opens files by itself: whether one of it waits for this file. */
    addJobs(waitsFor: (documentId: string) => boolean): void {
      waits.push(waitsFor);
    },
    /** Whether the app may open a Document's file by itself. In a query it is `NOT_STOPPED`. */
    mayOpen: (documentId: string): boolean =>
      db.get(`SELECT 1 FROM documents WHERE id = ? AND ${NOT_STOPPED}`, [documentId]) !== undefined,
    /** Throws when the mark can't be written: the file isn't to be opened then. */
    opened(by: object, documentId: string): void {
      if (open.has(by)) return;
      if (!marked.has(documentId)) db.background(() => mark(documentId, true));
      marked.add(documentId);
      open.set(by, documentId);
    },
    /** Told once what the job came to is stored: only then does it no longer wait for the file. */
    closed,
    /** The last of a Document is stored after its job let go of the file. */
    rested: (documentId: string): void => db.background(() => rested(documentId)),
    /**
     * At a start, once every kind of job is told of: a stop counts no longer for a file that nothing
     * waits for, as no job would ever say that it is done with it.
     */
    restAll(): void {
      const stopped = db.all<{ id: string }>(
        `SELECT id FROM documents WHERE deleted_at IS NULL AND stops > 0 AND ${NOT_STOPPED}`,
      );
      try {
        db.background(() => {
          for (const { id } of stopped) rested(id);
        });
      } catch (error) {
        if (!isRefusedWrite(error)) throw error;
        reportError(error);
      }
    },
    /** The User asks for the file again, or it changed: its pictures may be looked for again too. */
    forget(documentId: string): void {
      db.run("UPDATE documents SET stops = 0 WHERE id = ?", [documentId]);
      db.run(
        `UPDATE documents SET pictures_read = NULL
         WHERE id = ? AND pictures_read IN ('started', 'started again')`,
        [documentId],
      );
    },
    /**
     * The app ends in good order: nothing open now is what stopped it. No later try can take the
     * marks off, so these writes wait for another program as long as the User's own.
     */
    putAllOff(): void {
      open.clear();
      try {
        takeMarksOff();
      } catch (error) {
        reportError(error);
      }
    },
  };
}

export type Openings = ReturnType<typeof createOpenings>;

/**
 * At a start, before any job: one stop more for each file that was open, or being stored, as the
 * app ended. After the second its Document is put aside, whatever was to be done with it: it waits
 * for Retry, a version indexed before (`indexed` says its status) still in use.
 */
export function countStops(
  db: Database,
  now: () => string,
  indexed: (documentId: string) => string | null,
): void {
  db.transaction(() => {
    db.run(
      `UPDATE documents SET stops = stops + 1, opened = 0
       WHERE opened = 1 OR (status = 'extracting' AND deleted_at IS NULL)`,
    );
    db.run(
      `UPDATE documents SET status = 'queued', updated_at = ?
       WHERE deleted_at IS NULL AND status = 'extracting'`,
      [now()],
    );
    for (const { id, status } of db.all<{ id: string; status: string }>(
      `SELECT id, status FROM documents WHERE deleted_at IS NULL AND stops >= 2 AND ${NOT_STOPPED}`,
    )) {
      db.run(
        `UPDATE documents SET status = ?, failure_reason = 'app-stopped', failure_message = ?,
           updated_at = ?
         WHERE id = ?`,
        [status === "queued" ? (indexed(id) ?? "failed") : status, STOPPED_MESSAGE, now(), id],
      );
    }
  });
}
