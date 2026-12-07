import { NOT_IN_A_FOLDER_ID } from "../api";
import { documentDataStamp, reachStamps } from "../documents/searchCatalog";
import type { Database } from "../storage";

export interface AgentScopeCacheDeps {
  readonly db: Database;
  readonly documentIdsIn: (folderIds: readonly string[]) => string[];
  readonly unfiledDocumentIds: () => string[];
  readonly walledFolderId: (folderId: string) => string | null;
  readonly walledDocuments: () => string[];
  readonly exampleDocumentIds: () => readonly string[];
  readonly exampleNoteIds: () => readonly string[];
  readonly nonSourceIds: () => string[];
  readonly hasLiveMeetings: () => boolean;
  readonly hasNoteTranscripts: () => boolean;
  readonly allOpenSearchableCount: () => number | null;
}

/**
 * Stamp-cached `documentsIn` and zero-array `allOpenDocumentCount` for agent searches (#3989):
 * invalidated automatically by `documentDataStamp(db)` whenever Documents, Passages, Folders,
 * Walls, or Transcripts change, without rebuilding on unrelated activity/usage writes.
 */
export function createAgentScopeCache(deps: AgentScopeCacheDeps) {
  let docsStamp = "";
  const docsCache = new Map<string, string[]>();
  let openStamp = "";
  let openCount: number | null = null;

  return {
    documentsIn(folderIds: readonly string[]): string[] {
      const examples = deps.exampleDocumentIds();
      const stamp = `${documentDataStamp(deps.db)}:${examples.join(",")}`;
      if (stamp !== docsStamp) {
        docsStamp = stamp;
        docsCache.clear();
      }
      const key = [...folderIds].sort().join("\0");
      const hit = docsCache.get(key);
      if (hit) return hit;
      const folders = folderIds.filter((id) => id !== NOT_IN_A_FOLDER_ID);
      const includeUnfiled = folderIds.includes(NOT_IN_A_FOLDER_ID);
      const filed = deps.documentIdsIn(folders);
      // A file written from a walled Note stays behind its wall wherever it is indexed (#1934).
      const behind = folders.some((id) => deps.walledFolderId(id) !== null);
      const walled = new Set(!behind || includeUnfiled ? deps.walledDocuments() : []);
      const outside = behind ? filed : filed.filter((id) => !walled.has(id));
      // The app's own examples are not the User's Documents, in no Folder or out of one (#3364).
      const leftOut = new Set([...walled, ...examples]);
      const unfiled = includeUnfiled
        ? deps.unfiledDocumentIds().filter((id) => !leftOut.has(id))
        : [];
      const reached = [...new Set([...outside, ...unfiled])];
      const nonSources = reached.length === 0 ? new Set<string>() : new Set(deps.nonSourceIds());
      const result = reached.length === 0 ? [] : reached.filter((id) => !nonSources.has(id));
      if (docsCache.size >= 16) docsCache.clear();
      docsCache.set(key, result);
      return result;
    },

    allOpenDocumentCount(): number | null {
      if (deps.hasLiveMeetings() || deps.exampleDocumentIds().length > 0) return null;
      const stamp = documentDataStamp(deps.db);
      if (stamp === openStamp) return openCount;
      const next =
        deps.walledDocuments().length === 0 && !deps.hasNoteTranscripts()
          ? deps.allOpenSearchableCount()
          : null;
      openCount = next;
      openStamp = stamp;
      return openCount;
    },

    reachVersion: () => {
      const { docStamp, lendVersion } = reachStamps(deps.db);
      return `${docStamp}:${lendVersion}:${deps.exampleNoteIds().join(",")}|${deps.exampleDocumentIds().join(",")}`;
    },
  };
}
