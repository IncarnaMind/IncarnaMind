import type * as Y from "yjs";
import { mailThreadChecked } from "../../../shared/mailThread";
import { verificationOf } from "../../../shared/verification";
import type { NoteHealthInput } from "./healthCounts";

/** What of a Note's own settings decides which of its lines count as sentences to check. */
export function countedLinesOf(
  doc: Y.Doc,
): Pick<NoteHealthInput, "verification" | "headings" | "threadChecked"> {
  const verification = verificationOf(doc);
  return {
    verification,
    headings: verification !== null,
    threadChecked: mailThreadChecked(doc),
  };
}
