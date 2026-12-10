import {
  type AgentPairing,
  ALL_SHARED_ID,
  type Document,
  type LibraryGroup,
  NOT_IN_A_FOLDER_ID,
  type NoteScopeOutside,
  type SearchScope,
} from "../../core/api";
import { hasSearchScope } from "../../shared/searchScope";
import { folderByDocumentMap } from "./askScopeReach";
import { folderReachable } from "./askYourAiStore";
import { folderWallOf } from "./folders";

type GroupRow = Pick<LibraryGroup, "id" | "name" | "parentId" | "keepInside">;

/**
 * Whether a Note's chosen Search scope names any live Folder or Document that `pairing` cannot
 * read, matching `resolveNoteScopeOutside` in core so the Note's quiet line appears and clears
 * reactively beside the scope chip (#4292).
 */
export function noteScopeOutsideOf(
  scope: SearchScope | null | undefined,
  pairing: AgentPairing | null | undefined,
  groups: readonly GroupRow[],
  documents: readonly Pick<Document, "id">[],
  assignments?: readonly { documentId: string; groupId: string | null }[],
  tagDocumentIds: readonly string[] = [],
): NoteScopeOutside | null {
  if (!scope || !hasSearchScope(scope) || !pairing) return null;
  const liveGroupIds = new Set(groups.map((each) => each.id));
  const wantedFolders = scope.folderIds.filter((id) => liveGroupIds.has(id));
  const liveDocIds = new Set(documents.map((each) => each.id));
  const wantedDocs = [...new Set([...scope.documentIds, ...tagDocumentIds])].filter((id) =>
    liveDocIds.has(id),
  );
  if (wantedFolders.length === 0 && wantedDocs.length === 0) return null;

  const sharesAll = pairing.folderIds.includes(ALL_SHARED_ID);
  const sharesUnfiled = sharesAll || pairing.folderIds.includes(NOT_IN_A_FOLDER_ID);
  const outsideFolders = wantedFolders.filter(
    (id) => !folderReachable(groups, pairing.folderIds, id),
  );
  if (outsideFolders.length > 0) {
    const walled = sharesAll && outsideFolders.every((id) => folderWallOf(groups, id) !== null);
    return { target: "folder", ...(walled && { walled: true }) };
  }

  const folderByDoc = folderByDocumentMap(assignments);
  const outsideDocs = wantedDocs.filter((id) => {
    const folderId = folderByDoc.get(id) ?? null;
    return folderId === null
      ? !sharesUnfiled
      : !folderReachable(groups, pairing.folderIds, folderId);
  });
  if (outsideDocs.length > 0) {
    const walled =
      sharesAll &&
      outsideDocs.every((id) => {
        const folderId = folderByDoc.get(id) ?? null;
        return folderId !== null && folderWallOf(groups, folderId) !== null;
      });
    return {
      target: outsideDocs.length === 1 ? "document" : "documents",
      ...(walled && { walled: true }),
    };
  }
  return null;
}
