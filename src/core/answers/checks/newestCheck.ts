import type * as Y from "yjs";
import type { ClaimCheckAttributes } from "../../api";
import { markedSentences } from "./sentences";

/** When the newest of the results in `blocks` that `counts` landed; null with none. */
export function newestCheckedAt(
  blocks: Y.XmlFragment,
  counts: (check: ClaimCheckAttributes) => boolean,
): string | null {
  let newest: string | null = null;
  for (const { check } of markedSentences(blocks)) {
    if (counts(check) && (newest === null || check.checkedAt > newest)) newest = check.checkedAt;
  }
  return newest;
}
