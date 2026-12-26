/**
 * Documents in use already whose file couldn't be read as its last scanned pages were to be: the
 * look at the file finds the bytes it knows, which queues nothing, so they are read on after a
 * rest, longer each time, instead of at the next start (#5195).
 */
import { createWriteRest } from "../refusedWrites";

export function createRefusedScans(options: {
  /** Queues the pages of a Document in use that are still to be read, if there are any. */
  readOn(documentId: string): void;
  reportError(error: unknown): void;
}) {
  const refused = new Set<string>();
  const rest = createWriteRest(() => {
    const again = [...refused];
    refused.clear();
    for (const id of again) options.readOn(id);
  }, options.reportError);
  return {
    add(documentId: string): void {
      refused.add(documentId);
      rest.begin();
    },
    close(): void {
      rest.end();
      refused.clear();
    },
  };
}
