/** What the Documents as they are now say of a result: whether it is out of date, and which new ones could change it. */
import type { ClaimCheckAttributes } from "../core/api";
import type { ClaimCheckShown, RecheckReason } from "./claimChecks";
import type { NoteHealth } from "./noteHealth";

/** Why a result no longer holds though its writer changed nothing it reads. */
const OUT_OF_DATE: ReadonlySet<RecheckReason> = new Set([
  "new-version",
  "document-removed",
  "document-not-cited",
  "library",
  "scope",
  "search-scope",
  "figures",
  "linked-page",
]);

/** Whether what a result rests on, or where it looked, has changed since the check. */
export const isOutOfDate = (shown: ClaimCheckShown): boolean =>
  shown.state === "needs-recheck" && OUT_OF_DATE.has(shown.why);

/**
 * Whether an out-of-date result was one that needs a look: it goes on needing one until it is asked
 * again. Not where it looked somewhere else, which may hold what it didn't find (#2313).
 */
export const outOfDateLook = (
  shown: ClaimCheckShown,
  check: Pick<ClaimCheckAttributes, "state" | "unsupported">,
): boolean =>
  isOutOfDate(shown) &&
  shown.state === "needs-recheck" &&
  shown.why !== "scope" &&
  shown.why !== "search-scope" &&
  (check.state === "contradicted" ||
    (check.state === "unsupported" && check.unsupported?.word !== "own-view"));

/** Counts the result at `from` as out of date, where it is; `looked`: it is among the looks already. */
export function countOutOfDate(
  health: Pick<NoteHealth, "outdated" | "outdatedLook" | "lookClaims">,
  from: number,
  { shown, check }: { shown: ClaimCheckShown; check: ClaimCheckAttributes },
  looked: boolean,
): void {
  if (!isOutOfDate(shown)) return;
  health.outdated = [...(health.outdated ?? []), from];
  if (looked || !outOfDateLook(shown, check)) return;
  health.lookClaims.push(from);
  health.outdatedLook = [...(health.outdatedLook ?? []), from];
}

/**
 * Whether Documents added to its scope since could change a check (#993): one
 * found unsupported or not checked. A supported or contradicted one already
 * has its evidence, as have one whose ✓ waits on the Passage it found becoming
 * a Citation and one beside the assistant's own conclusion (#3019), unless an
 * absence read whole backs it, which a new Document can still disprove;
 * contradiction watch makes its own checks again, and a whole read covered
 * only the User's pick.
 */
export const addedCouldChange = (check: ClaimCheckAttributes, shown: ClaimCheckShown): boolean =>
  check.action !== "contradiction-watch" &&
  check.action !== "check-against-document" &&
  check.checkedAt !== "" &&
  (shown.state === "unsupported" ||
    (shown.state === "not-checked" &&
      shown.reason !== "found-elsewhere" &&
      shown.reason !== "assistant-conclusion" &&
      shown.reason !== "library-unsettled") ||
    ((shown.state === "supported" ||
      (shown.state === "not-checked" && shown.reason === "assistant-conclusion")) &&
      (check.readDocuments?.length ?? 0) > 0));

/**
 * Whether a Document added since that shares the text of one a result rests on, so may be that
 * one's newer version, could change the result, as it couldn't change a result with other evidence.
 */
export const newerCouldChange = (check: ClaimCheckAttributes, shown: ClaimCheckShown): boolean =>
  check.action !== "contradiction-watch" &&
  check.action !== "check-against-document" &&
  check.checkedAt !== "" &&
  (shown.state === "supported" || shown.state === "contradicted");
