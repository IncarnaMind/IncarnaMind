/**
 * Walled Folder scope helper (#2529).
 */
import type { SearchScope } from "../api";

/**
 * Whether a scope is exactly one wall's Folders, picked alone: the search then
 * reads inside that wall rather than leaving them out.
 */
export function explicitWalledFolderScope(
  scope: SearchScope,
  mindId: string | null,
  walledFolderId: (folderId: string | null) => string | null,
): boolean {
  if (mindId !== null || scope.tagIds.length > 0 || scope.documentIds.length > 0) return false;
  if (scope.folderIds.length === 0) return false;
  const walls = new Set(scope.folderIds.map((id) => walledFolderId(id)));
  return walls.size === 1 && !walls.has(null);
}
