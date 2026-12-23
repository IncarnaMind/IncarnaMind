/** Waits for the Library to read a new version of a handed-over file (#3412). */
import type { MessageKey } from "../../shared/i18n/types";
import type { Document } from "../api";

/** How long a new version's text may take to be read before its check gives up on it. */
const READ_WAIT_MS = 120_000;

export interface VersionReadDeps {
  document(documentId: string): Document;
  now(): string;
  sleep(ms: number): Promise<void>;
  signal: AbortSignal;
  say(key: MessageKey): string;
}

/** Whether the Document's read failed, and since `was`, as it stood before the new version. */
const failedSince = (was: Document, now: Document, read: boolean): boolean =>
  now.status === "failed" &&
  (read || was.status !== "failed" || JSON.stringify(was.failure) !== JSON.stringify(now.failure));

export const createVersionRead =
  (deps: VersionReadDeps) =>
  /**
   * Waits until the Document holds `contentHash`, its text read: true, or why it couldn't be. A
   * read that failed after `was` is this version's, and ends the wait at once. Throws once the
   * core closes: reading has stopped, so the version would never come.
   */
  async (documentId: string, contentHash: string, was: Document): Promise<true | string> => {
    const until = Date.parse(deps.now()) + READ_WAIT_MS;
    let read = false;
    for (;;) {
      if (deps.signal.aborted) throw new Error("Closed.");
      const document = deps.document(documentId);
      if (document.contentHash === contentHash) return true;
      if (document.status === "queued" || document.status === "extracting") read = true;
      if (failedSince(was, document, read)) {
        return deps.say(
          document.failure?.reason === "password-protected"
            ? "agents.handOver.unread.password-protected"
            : "agents.handOver.unread.unreadable",
        );
      }
      if (Date.parse(deps.now()) > until) return deps.say("agents.handOver.unread.unreadable");
      await deps.sleep(250);
    }
  };
