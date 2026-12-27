import type { EvidenceScope } from "../../documents/evidence";
import type { ClaimCheckDependencies, ClaimCheckRequest } from "./claimCheck";
import { searchableIdsOf } from "./claimCheckDocuments";

type WallDeps = Pick<ClaimCheckDependencies, "documents" | "hasWallOutside" | "mayRecheckIn">;
type Place = Pick<ClaimCheckRequest, "mindId" | "scope">;

const allDocuments = (deps: WallDeps): readonly string[] =>
  deps.documents.names?.().map((document) => document.id) ?? searchableIdsOf(deps.documents, null);

export function readableNow(
  deps: WallDeps,
  mindId: string | undefined,
  documentId: string,
): boolean {
  return (
    !mindId ||
    !deps.mayRecheckIn ||
    (deps.hasWallOutside !== undefined && !deps.hasWallOutside(mindId)) ||
    deps.mayRecheckIn(mindId, documentId)
  );
}

export function liveCheckScope(deps: WallDeps, request: Place): EvidenceScope {
  const { mindId, scope } = request;
  if (!mindId || !deps.mayRecheckIn || (deps.hasWallOutside && !deps.hasWallOutside(mindId))) {
    return scope;
  }
  const mayRead = deps.mayRecheckIn;
  const ids = scope.documentIds ?? allDocuments(deps);
  return {
    documentIds: ids.filter((id) => mayRead(mindId, id)),
    excluded: new Map([...scope.excluded].filter(([id]) => mayRead(mindId, id))),
  };
}

export function scopeNarrowed(deps: WallDeps, request: Place): boolean {
  const { mindId, scope } = request;
  const mayRead = deps.mayRecheckIn;
  if (!mindId || !mayRead || (deps.hasWallOutside && !deps.hasWallOutside(mindId))) return false;
  if ([...scope.excluded.keys()].some((id) => !mayRead(mindId, id))) return true;
  const ids = scope.documentIds ?? allDocuments(deps);
  return ids.some((id) => !mayRead(mindId, id));
}
