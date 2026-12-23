/**
 * Documents read whose text the disk or another program refused to let be written. Each says so
 * instead of staying "being read", and is read again by itself, less and less often, until its
 * text is kept. The refusal may be all a full disk lets us say, so it is held here too.
 */
import type { Database } from "../storage";
import { unsavedReason } from "../unsavedChanges";

const FIRST_WAIT_MS = 30_000;
const LONGEST_WAIT_MS = 10 * 60_000;

interface Row {
  id: string;
  status: string;
  failure_reason: string | null;
  failure_message: string | null;
}

export function createRefusedReads(deps: {
  db: Database;
  now: () => string;
  /** The status of the version read before, which a Document keeps. */
  keptStatus(documentId: string): string | null;
  announce(documentId: string): void;
  readAgain(documentId: string): void;
  reportError(error: unknown): void;
}) {
  const refused = new Map<string, string>();
  let wait = FIRST_WAIT_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const plan = () => {
    if (timer !== null || refused.size === 0) return;
    timer = setTimeout(() => {
      timer = null;
      wait = Math.min(wait * 2, LONGEST_WAIT_MS);
      try {
        for (const id of [...refused.keys()]) deps.readAgain(id);
      } catch (error) {
        if (unsavedReason(error) === "other") deps.reportError(error);
        plan();
      }
    }, wait);
    timer.unref?.();
  };

  return {
    add(documentId: string, error: unknown): void {
      deps.reportError(error);
      const message = error instanceof Error ? error.message : String(error);
      try {
        deps.db.run(
          `UPDATE documents SET status = ?, failure_reason = 'processing-error',
             failure_message = ?, updated_at = ?
           WHERE id = ? AND status IN ('queued', 'extracting', 'failed')`,
          [deps.keptStatus(documentId) ?? "failed", message, deps.now(), documentId],
        );
      } catch (again) {
        if (unsavedReason(again) === "other") deps.reportError(again);
      }
      refused.set(documentId, message);
      deps.announce(documentId);
      if (unsavedReason(error) !== "other") plan();
    },
    /** It is queued again, or gone. */
    forget(documentId: string): void {
      refused.delete(documentId);
    },
    stored(documentId: string): void {
      refused.delete(documentId);
      wait = FIRST_WAIT_MS;
    },
    /** The row as it is told: failed, when the failure itself couldn't be written. */
    shown<T extends Row>(row: T): T {
      const message = refused.get(row.id);
      return message === undefined || (row.status !== "extracting" && row.status !== "queued")
        ? row
        : {
            ...row,
            status: "failed",
            failure_reason: "processing-error",
            failure_message: message,
          };
    },
    close(): void {
      if (timer !== null) clearTimeout(timer);
      refused.clear();
    },
  };
}
