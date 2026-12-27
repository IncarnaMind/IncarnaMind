import type { WorkWallOptions } from "./workWallFiles";

export function createBlockedDocuments(
  library: WorkWallOptions["library"],
  wallOfNote: (mindId: string) => string | null,
  behindWall: (folderId: string) => string[],
  wallVersion?: () => string | undefined,
) {
  let cached: { version: string; mindId: string; blocked: ReadonlySet<string> } | null = null;
  return (mindId: string): ReadonlySet<string> => {
    const version = wallVersion?.();
    if (version !== undefined && cached?.version === version && cached.mindId === mindId) {
      return cached.blocked;
    }
    const own = wallOfNote(mindId);
    const seen = new Set<string>();
    const blocked = new Set<string>();
    for (const folder of library().folders()) {
      if (!folder.keepInside) continue;
      for (const id of behindWall(folder.id)) {
        if (seen.has(id)) continue;
        seen.add(id);
        if (folder.id !== own) blocked.add(id);
      }
    }
    for (const { documentId, folderId } of library().deletedDocumentFolders?.() ?? []) {
      const wall = library().wallOf(folderId);
      if (!seen.has(documentId) && wall !== null && wall !== own) blocked.add(documentId);
    }
    if (version !== undefined) cached = { version, mindId, blocked };
    return blocked;
  };
}
