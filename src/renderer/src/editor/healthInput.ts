import type * as Y from "yjs";
import { mailThreadChecked } from "../../../shared/mailThread";
import { mindCheckOf } from "../../../shared/mindCheck";
import { verificationOf } from "../../../shared/verification";
import type { NoteHealthInput } from "./healthCounts";

/** What of a Note's own settings decides which of its lines count as sentences to check. */
export function countedLinesOf(
  doc: Y.Doc,
): Pick<
  NoteHealthInput,
  "verification" | "headings" | "threadChecked" | "wasChecked" | "checkReads"
> {
  const verification = verificationOf(doc);
  const check = mindCheckOf(doc);
  return {
    verification,
    headings: verification !== null,
    threadChecked: mailThreadChecked(doc),
    wasChecked: check !== null,
    checkReads: check?.reads,
  };
}
