import type { Database } from "../storage";
import { NOT_STOPPED } from "./libraryHelpers";
import type { WorkerJob, WorkerResult } from "./processing";

export const STOPPED_MESSAGE = "The app stopped while it was being read.";

/**
 * How often the app has opened a Document's file by itself and not come to the end of it, in
 * `documents.openings`: counted before the file is opened, so a stop leaves it there (#5195).
 * Whichever jobs had it open, after a second stop the file waits for Retry (`leaveStopped`).
 */
export function createOpenings(db: Database) {
  /** What has a file open now, a job or the like, and whose file it is. */
  const open = new Map<object, string>();
  const openNow = (documentId: string) => [...open.values()].filter((id) => id === documentId);

  const opened = (by: object, documentId: string): void => {
    if (open.has(by)) return;
    db.run("UPDATE documents SET openings = openings + 1 WHERE id = ?", [documentId]);
    open.set(by, documentId);
  };
  const countFromStart = (documentId: string): void => {
    db.run("UPDATE documents SET openings = ? WHERE id = ?", [
      BigInt(openNow(documentId).length),
      documentId,
    ]);
  };
  /** `finished`: it came to an end with the file, whatever that was. Otherwise it was put off. */
  const closed = (by: object, finished: boolean): void => {
    const documentId = open.get(by);
    if (documentId === undefined || !open.delete(by)) return;
    if (finished) countFromStart(documentId);
    else db.run("UPDATE documents SET openings = max(openings - 1, 0) WHERE id = ?", [documentId]);
  };

  return {
    opened,
    closed,
    /** The User asks for the file again, or it changed: its pictures may be looked for again too. */
    forget(documentId: string): void {
      countFromStart(documentId);
      db.run(
        `UPDATE documents SET pictures_read = NULL
         WHERE id = ? AND pictures_read IN ('started', 'started again')`,
        [documentId],
      );
    },
    /** The app ends in good order: nothing open now is what stopped it. */
    putAllOff(): void {
      for (const by of [...open.keys()]) closed(by, false);
    },
    jobOpened(job: WorkerJob): void {
      if (job.task === "process" || job.task === "metadata") opened(job, job.documentId);
    },
    jobClosed(job: WorkerJob, { outcome }: WorkerResult): void {
      closed(job, outcome !== "stopped" && outcome !== "file-unreadable");
    },
  };
}

export type Openings = ReturnType<typeof createOpenings>;

/** At a start: the files the app stopped on twice wait for Retry, what was read of them in use. */
export function leaveStopped(db: Database, now: () => string): void {
  db.run(
    `UPDATE documents SET failure_reason = 'app-stopped', failure_message = ?, updated_at = ?
     WHERE deleted_at IS NULL AND openings >= 2 AND status NOT IN ('queued', 'extracting')
       AND ${NOT_STOPPED}`,
    [STOPPED_MESSAGE, now()],
  );
}
