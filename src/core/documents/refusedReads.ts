/**
 * Documents read whose text the disk or another program refused to let be written. Each says so
 * instead of staying "being read", and is read again by itself, less and less often, until its
 * text is kept. The refusal may be all a full disk lets us say, so it is held here too.
 */
import type { UnreadFile } from "../api";
import { createWriteRest } from "../refusedWrites";
import type { Database } from "../storage";
import { unsavedReason } from "../unsavedChanges";

interface Row {
  id: string;
  status: string;
  failure_reason: string | null;
  failure_message: string | null;
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export function createRefusedReads(deps: {
  db: Database;
  now: () => string;
  /** The status of the version read before, which a Document keeps. */
  keptStatus(documentId: string): string | null;
  announce(documentId: string): void;
  readAgain(documentId: string): void;
  reportError(error: unknown): void;
}) {
  /** What each is told to have failed with; null while the refusal may pass in a moment. */
  const refused = new Map<string, string | null>();
  const rest = createWriteRest(() => {
    try {
      for (const id of [...refused.keys()]) deps.db.background(() => deps.readAgain(id));
    } catch (error) {
      if (!rest.passing()) sayFailed(error);
      throw error;
    }
  }, deps.reportError);

  /** The refusal didn't pass in a moment: each it was held back for says so now. */
  function sayFailed(error: unknown): void {
    for (const [id, told] of refused) {
      if (told !== null) continue;
      refused.set(id, messageOf(error));
      deps.announce(id);
    }
  }

  return {
    matching(ids: readonly string[], allowed?: readonly string[]): string[] {
      const wanted = allowed === undefined ? null : new Set(allowed);
      return [
        ...new Set([
          ...ids,
          ...[...refused].flatMap(([id, message]) =>
            message !== null && (wanted === null || wanted.has(id)) ? [id] : [],
          ),
        ]),
      ];
    },
    unread(file: UnreadFile): UnreadFile {
      return refused.get(file.id) != null && file.reason === "damaged"
        ? { ...file, reason: "not-saved" }
        : file;
    },
    add(documentId: string, error: unknown): void {
      deps.reportError(error);
      if (unsavedReason(error) === "busy" && rest.passing()) {
        refused.set(documentId, null);
        rest.begin();
        return;
      }
      const message = messageOf(error);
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
      if (unsavedReason(error) !== "other") rest.begin();
    },
    /** It is queued again, or gone. */
    forget(documentId: string): void {
      refused.delete(documentId);
    },
    stored(documentId: string): void {
      refused.delete(documentId);
      rest.written();
    },
    /** The row as it is told: failed, when the failure itself couldn't be written. */
    shown<T extends Row>(row: T): T {
      const message = refused.get(row.id);
      return message == null || (row.status !== "extracting" && row.status !== "queued")
        ? row
        : {
            ...row,
            status: "failed",
            failure_reason: "processing-error",
            failure_message: message,
          };
    },
    close(): void {
      rest.end();
      refused.clear();
    },
  };
}
