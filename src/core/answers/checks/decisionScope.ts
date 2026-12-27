import { caseCitations } from "../../../shared/caseCitations";
import type { WindowedPassage } from "../../documents/search";
import { recordCiteSpans } from "../../recordCites/parser";
import { citedOutsideScope, keptInside } from "./checkSetup";
import type { ClaimCheckDependencies, ClaimCheckRequest } from "./claimCheck";

/**
 * Whether the sentence's check reads only Passages, which a decision model can read too. A figure
 * IncarnaMind worked out rests on its calculation's record, which a decision model is never given.
 */
export function readsPassages(deps: ClaimCheckDependencies, request: ClaimCheckRequest): boolean {
  return (
    request.claim.trim() !== "" &&
    !request.figures?.length &&
    recordCiteSpans(request.claim).length === 0 &&
    caseCitations(request.claim).length === 0 &&
    keptInside(deps, request) === null &&
    citedOutsideScope(deps, request) === null
  );
}

/**
 * Whether the sentence's check may run code where Python runs: over a data file's rows
 * ("analysis-results"), in a check the User started (#3282), or over the Library's lists
 * ("library-counts"), in a check that runs by itself too (#3357).
 */
export const mayRun = (
  deps: ClaimCheckDependencies,
  request: ClaimCheckRequest,
  kind: "analysis-results" | "library-counts",
): boolean =>
  deps.analysisRuntime !== undefined &&
  (request.sends === undefined || request.sends.includes(kind));

/** Whether any of `passages` is of a sheet or a CSV file. */
export function readsSheet(
  deps: ClaimCheckDependencies,
  passages: readonly WindowedPassage[],
): boolean {
  const ids = [...new Set(passages.map((each) => each.documentId))];
  return (deps.documents.getMany?.(ids) ?? []).some(
    (document) => document.kind === "xlsx" || document.kind === "csv",
  );
}
