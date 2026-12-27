import { partWithResult, resultFromParts } from "../../../shared/claimParts";
import type { Citation, ClaimCheckResult } from "../../api";
import { citedBehindWall, withoutWalledCitation } from "./checkCitations";
import type { ClaimCheckDependencies, ClaimCheckRequest } from "./claimCheck";
import { explainedIn } from "./explanations";
import { guardedCheckModel } from "./liveCheckModel";
import type { LiveNoteCheck } from "./liveCheckNote";
import { noteRequestChanged } from "./liveCheckNote";
import { liveCheckScope, scopeNarrowed } from "./liveCheckScope";
import { keepScanQuotes } from "./scanQuotes";

const asWhole = (
  claim: string,
  { more, retryRefusal: _retry, retryWall: _wall, ...result }: Judged,
): ClaimCheckResult =>
  claim.length === 0
    ? { ...result, parts: [] }
    : keepScanQuotes(
        resultFromParts([
          partWithResult({ kind: "fact", span: { start: 0, end: claim.length } }, result, more),
        ]),
        result,
      );

/** A sentence's result, with the quotes that decide it beside the first, which its card shows too. */
export type Judged = ClaimCheckResult & {
  more?: readonly Citation[];
  retryRefusal?: true;
  retryWall?: true;
};

export function wrapClaimCheck(
  deps: ClaimCheckDependencies,
  judged: (deps: ClaimCheckDependencies, request: ClaimCheckRequest) => Promise<Judged>,
) {
  return async (request: ClaimCheckRequest): Promise<ClaimCheckResult> => {
    const prepare = (): LiveNoteCheck => {
      const note = deps.refreshNote?.(request);
      if (note?.detail !== undefined) return note;
      const current = note?.request ?? request;
      return { request: { ...current, scope: liveCheckScope(deps, current) } };
    };
    let prepared = prepare();
    if (prepared.detail !== undefined) {
      return asWhole(request.claim, {
        verdict: "not-checked",
        reason: "kept-inside",
        detail: prepared.detail,
        versions: [],
        excluded: [],
      });
    }
    const hiddenOf = (current: ClaimCheckRequest) =>
      request.cited
        ?.map((citation) => citedBehindWall(deps, citation, current.scope))
        .find((id) => id !== null);
    let current = prepared.request;
    let hidden = hiddenOf(current);
    let result = await judged(deps, current);
    if (result.retryWall && !request.signal.aborted) {
      prepared = prepare();
      if (prepared.detail !== undefined) {
        return asWhole(request.claim, {
          verdict: "not-checked",
          reason: "kept-inside",
          detail: prepared.detail,
          versions: [],
          excluded: [],
        });
      }
      current = prepared.request;
      hidden = hiddenOf(current);
      result = await judged(deps, current);
    }
    // A provider can refuse one request in a concurrent Note check with a passing 400 (#3339):
    // try the check once more from a clean Run before leaving the sentence Not checked.
    if (result.retryRefusal && !request.signal.aborted) {
      prepared = prepare();
      if (prepared.detail !== undefined) {
        return asWhole(request.claim, {
          verdict: "not-checked",
          reason: "kept-inside",
          detail: prepared.detail,
          versions: [],
          excluded: [],
        });
      }
      current = prepared.request;
      hidden = hiddenOf(current);
      result = await judged(deps, current);
    }
    result = withoutWalledCitation(result, hidden ? (deps.walledFolderName(hidden) ?? "") : null);
    const mayRestate = () => {
      const note = deps.refreshNote?.(current);
      return (
        !scopeNarrowed(deps, current) &&
        hiddenOf(current) === hidden &&
        (!note || !noteRequestChanged(current, note))
      );
    };
    const model = guardedCheckModel(request.model.model, () => {
      if (!mayRestate()) throw new Error("A Document is no longer available to this check.");
    });
    const explained = await explainedIn(result, {
      language: deps.language(),
      model: { ...request.model, model },
      signal: request.signal,
      mayRestate: mayRestate(),
    });
    return asWhole(request.claim, explained);
  };
}
