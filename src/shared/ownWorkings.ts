import type { ClaimCheckAttributes, ClaimCheckPart, UnsupportedReason } from "../core/api";
import type { ClaimCheckShown } from "./claimChecks";

const hasCitedReason = (why: UnsupportedReason | null | undefined): boolean =>
  Boolean(
    why?.found ||
      why?.quoted != null ||
      why?.word === "overstated" ||
      why?.word === "partly-supported" ||
      why?.kind != null ||
      (why?.covered && why.uncovered),
  );

/**
 * Whether an unsupported sentence rests only on the User's own workings (`Not cited`): no cited
 * Document was quoted or judged, no court decision is unchecked, and the check gave no specific
 * verdict word or kind (Overstated, Partly supported, Units may differ, Sign differs).
 */
export function onlyOwnWorkings(shown: ClaimCheckShown, check: ClaimCheckAttributes): boolean {
  return (
    shown.state === "unsupported" &&
    check.excluded.some((left) => left.reason === "own-workings") &&
    check.evidence === null &&
    !check.citedCaseUnchecked &&
    !hasCitedReason(check.unsupported)
  );
}

/** Single-part counterpart of `onlyOwnWorkings`, for per-part not-found checks. */
export function partOnlyOwnWorkings(part: ClaimCheckPart): boolean {
  return (
    part.verdict === "unsupported" &&
    part.excluded.some((left) => left.reason === "own-workings") &&
    part.evidence.length === 0 &&
    !part.citedCaseUnchecked &&
    !hasCitedReason(part.unsupported)
  );
}
