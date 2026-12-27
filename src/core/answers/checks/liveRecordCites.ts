import type { ClaimCheckResult } from "../../api";
import type { ClaimCheckDependencies, ClaimCheckRequest } from "./claimCheck";
import { guardedCheckModel } from "./liveCheckModel";
import { liveCheckScope, readableNow } from "./liveCheckScope";
import { type RecordCiteDependencies, withRecordCites } from "./recordCites";

export function liveRecordCites(
  check: (request: ClaimCheckRequest) => Promise<ClaimCheckResult>,
  deps: ClaimCheckDependencies,
  documents: RecordCiteDependencies["documents"],
) {
  return withRecordCites(check, {
    language: deps.language,
    documents,
    scopeNow: (request) => liveCheckScope(deps, request),
    modelFor: (request, result) => ({
      ...request.model,
      model: guardedCheckModel(request.model.model, () => {
        if (result.documentId && !readableNow(deps, request.mindId, result.documentId)) {
          throw new Error("A Document is no longer available to this check.");
        }
      }),
    }),
  });
}
