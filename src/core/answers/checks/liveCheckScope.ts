import type { EvidenceScope } from "../../documents/evidence";
import type { ClaimCheckDependencies, ClaimCheckRequest } from "./claimCheck";
import { searchableIdsOf } from "./claimCheckDocuments";

type WallDeps = Pick<
  ClaimCheckDependencies,
  "documents" | "hasWallOutside" | "mayRecheckIn" | "blockedDocuments"
>;
type Place = Pick<ClaimCheckRequest, "mindId" | "scope">;

const allDocuments = (deps: WallDeps): readonly string[] =>
  deps.documents.names?.().map((document) => document.id) ?? searchableIdsOf(deps.documents, null);

const scopes = new WeakMap<
  EvidenceScope,
  {
    documents: WallDeps["documents"];
    blocked: ReadonlySet<string>;
    current: EvidenceScope;
    narrowed: boolean;
  }
>();

function scopedWith(deps: WallDeps, scope: EvidenceScope, blocked: ReadonlySet<string>) {
  const previous = scopes.get(scope);
  if (previous?.blocked === blocked && previous.documents === deps.documents) return previous;
  const ids = scope.documentIds ?? allDocuments(deps);
  const documentIds = ids.filter((id) => !blocked.has(id));
  const excluded = new Map([...scope.excluded].filter(([id]) => !blocked.has(id)));
  const narrowed = documentIds.length !== ids.length || excluded.size !== scope.excluded.size;
  const current = !narrowed && scope.documentIds !== null ? scope : { documentIds, excluded };
  const value = { documents: deps.documents, blocked, current, narrowed };
  scopes.set(scope, value);
  return value;
}

export function readableNow(
  deps: WallDeps,
  mindId: string | undefined,
  documentId: string,
): boolean {
  return (
    !mindId ||
    !deps.mayRecheckIn ||
    (deps.hasWallOutside !== undefined && !deps.hasWallOutside(mindId)) ||
    (deps.blockedDocuments
      ? !deps.blockedDocuments(mindId).has(documentId)
      : deps.mayRecheckIn(mindId, documentId))
  );
}

function readerBehindWall(deps: WallDeps, mindId: string): (id: string) => boolean {
  if (deps.blockedDocuments) {
    const blocked = deps.blockedDocuments(mindId);
    return (id) => !blocked.has(id);
  }
  return (id) => readableNow(deps, mindId, id);
}

export function readableDocuments(
  deps: WallDeps,
  mindId: string | undefined,
): (id: string) => boolean {
  return !mindId || (deps.hasWallOutside && !deps.hasWallOutside(mindId))
    ? () => true
    : readerBehindWall(deps, mindId);
}

export function liveCheckScope(deps: WallDeps, request: Place): EvidenceScope {
  const { mindId, scope } = request;
  if (!mindId || !deps.mayRecheckIn || (deps.hasWallOutside && !deps.hasWallOutside(mindId))) {
    return scope;
  }
  if (deps.blockedDocuments) return scopedWith(deps, scope, deps.blockedDocuments(mindId)).current;
  const mayRead = readerBehindWall(deps, mindId);
  const ids = scope.documentIds ?? allDocuments(deps);
  return {
    documentIds: ids.filter(mayRead),
    excluded: new Map([...scope.excluded].filter(([id]) => mayRead(id))),
  };
}

export function scopeNarrowed(deps: WallDeps, request: Place): boolean {
  const { mindId, scope } = request;
  if (!mindId || !deps.mayRecheckIn || (deps.hasWallOutside && !deps.hasWallOutside(mindId)))
    return false;
  if (deps.blockedDocuments) return scopedWith(deps, scope, deps.blockedDocuments(mindId)).narrowed;
  const mayRead = readerBehindWall(deps, mindId);
  if ([...scope.excluded.keys()].some((id) => !mayRead(id))) return true;
  const ids = scope.documentIds ?? allDocuments(deps);
  return ids.some((id) => !mayRead(id));
}
