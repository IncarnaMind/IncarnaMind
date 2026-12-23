import type { ClaimCheckAttributes, RecordCiteResult } from "../core/api";
import { doesntAddUp } from "./checkedSums";

/** A sentence's own record cite that doesn't back it where it points (#1709). */
const RECORD_MISSES: ReadonlySet<RecordCiteResult["outcome"]> = new Set([
  "unsupported",
  "not-found",
  "choose",
]);

/** Whether a sentence itself is wrong where it may still be Supported: a record cite, or a total. */
export const missesOfItsOwn = (
  check: Pick<ClaimCheckAttributes, "recordCites" | "sums">,
): boolean =>
  doesntAddUp(check) || (check.recordCites ?? []).some((cite) => RECORD_MISSES.has(cite.outcome));
