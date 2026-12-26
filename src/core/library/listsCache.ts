import { translate } from "../../shared/i18n";
import { mindName } from "../../shared/naming";
import { readAlikeEntries } from "../../shared/readAlike";
import { savedPageEntries } from "../../shared/savedPages";
import type { AgentReach } from "../agents/workings";
import type { DocumentKind, LibrarySource, Mind } from "../api";
import { readAlikeOfAll } from "../documents/readAlike";
import { restatedQuotes } from "../documents/restatedQuotes";
import { savedPagesOfAll } from "../documents/savedPages";
import { documentDataStamp } from "../documents/searchCatalog";
import { transcriptVersions } from "../documents/transcriptVersions";
import type { Language } from "../language";
import type { Database } from "../storage";
import { type LibraryLists, libraryLists, libraryVersion } from "./lists";
import type { LibraryGroup } from "./types";

interface ListedDocRow {
  id: string;
  name: string;
  kind: DocumentKind;
}

interface BaseSnapshot {
  stamp: string;
  listedDocs: readonly ListedDocRow[];
  folders: readonly LibraryGroup[];
  parentOf: ReadonlyMap<string, string | null>;
  assigned: ReadonlyMap<string, string>;
  minds: readonly Mind[];
}

interface AgentListsEntry {
  source: LibrarySource;
  documentIds: readonly string[];
  folderIds: readonly string[];
  mindIds: readonly string[];
  lists: LibraryLists;
}

const MAX_AGENT_LISTS_CACHE = 8;

const sameStrings = (a: readonly string[], b: readonly string[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
};

const sameSource = (a: LibrarySource, b: LibrarySource): boolean => {
  if (a.kind !== b.kind) return false;
  if (a.kind === "scope" && b.kind === "scope") return a.name === b.name && a.more === b.more;
  if (a.kind === "left-out" && b.kind === "left-out") return a.folders === b.folders;
  return true;
};

/**
 * Stamp-keyed cache for `documentVersions`, `libraryListsOf`, `userLibraryVersion`, and
 * `agentLibraryLists`. Every entry invalidates automatically whenever `documentDataStamp(db)`
 * advances on any Document, Folder, assignment, Wall or Note write.
 */
export function createLibraryListsCache(
  db: Database,
  deps: {
    folders: () => LibraryGroup[];
    assignments: () => readonly { documentId: string; groupId: string | null }[];
    minds: () => Mind[];
    walledFolder: (mindId: string | null) => string | null;
    walledFolderId: (folderId: string | null) => string | null;
    scopeDocuments: (scope: null, mindId: string | null) => string[] | null;
    language: () => Language;
    exampleIds: () => readonly string[];
    isFileCheck: (mindId: string | null) => boolean;
  },
) {
  let cachedVersions: { stamp: string; versions: ReadonlyMap<string, string> } | null = null;
  let cachedBase: BaseSnapshot | null = null;
  let userListsStamp = "";
  const userListsByKey = new Map<string, LibraryLists>();
  let agentListsKey = "";
  const agentListsEntries: AgentListsEntry[] = [];

  const baseFor = (stamp: string): BaseSnapshot => {
    if (cachedBase?.stamp === stamp) return cachedBase;
    const listedDocs = db.all<ListedDocRow>(
      `SELECT id, name, kind FROM documents
       WHERE deleted_at IS NULL AND meeting_mind_id IS NULL
       ORDER BY created_at DESC, rowid DESC`,
    );
    const folders = deps.folders();
    const parentOf = new Map(folders.map((folder) => [folder.id, folder.parentId]));
    const assigned = new Map<string, string>();
    for (const { documentId, groupId } of deps.assignments()) {
      if (groupId !== null) assigned.set(documentId, groupId);
    }
    cachedBase = { stamp, listedDocs, folders, parentOf, assigned, minds: deps.minds() };
    return cachedBase;
  };

  const documentVersions = (): ReadonlyMap<string, string> => {
    const stamp = documentDataStamp(db);
    if (cachedVersions?.stamp === stamp) return cachedVersions.versions;
    const versions = new Map<string, string>();
    const alike = readAlikeOfAll(db);
    const transcripts = transcriptVersions(db);
    const restated = restatedQuotes(db);
    for (const row of db.all<{ id: string; content_hash: string; not_cited: number }>(
      "SELECT id, content_hash, not_cited FROM documents WHERE deleted_at IS NULL",
    )) {
      versions.set(row.id, row.content_hash);
      for (const [key, now] of readAlikeEntries({
        id: row.id,
        contentHash: row.content_hash,
        notCited: row.not_cited === 1,
        readAlike: alike.get(row.id),
        transcript: transcripts.get(row.id),
        restated: restated.get(row.id),
      }))
        versions.set(key, now);
    }
    for (const [key, ids] of savedPageEntries(savedPagesOfAll(db))) versions.set(key, ids);
    cachedVersions = { stamp, versions };
    return versions;
  };

  const libraryListsOf = (mindId: string | null): LibraryLists => {
    const stamp = documentDataStamp(db);
    const language = deps.language();
    const exampleIds = deps.exampleIds();
    const stampLang = `${stamp}\0${language}\0${exampleIds.join(",")}`;
    if (userListsStamp !== stampLang) {
      userListsStamp = stampLang;
      userListsByKey.clear();
    }
    const cacheable = mindId === null || (exampleIds.length === 0 && !deps.isFileCheck(mindId));
    const cacheKey = mindId ?? "\0";
    if (cacheable) {
      const hit = userListsByKey.get(cacheKey);
      if (hit) return hit;
    }

    const base = baseFor(stamp);
    const ownWall = deps.walledFolder(mindId);
    const sees = (folderId: string | null) => deps.walledFolderId(folderId) === ownWall;
    const scoped = deps.scopeDocuments(null, mindId);
    const scopedSet = scoped === null ? null : new Set(scoped);
    const seen =
      scopedSet === null ? base.listedDocs : base.listedDocs.filter((row) => scopedSet.has(row.id));
    const walls = base.folders.filter((folder) => folder.keepInside).length;
    const untitled = translate(language, "mind.untitled");
    const lists = libraryLists({
      source:
        ownWall !== null
          ? {
              kind: "scope",
              name: base.folders.find((folder) => folder.id === ownWall)?.name ?? "",
              more: 0,
            }
          : walls > 0
            ? { kind: "left-out", folders: walls }
            : { kind: "library" },
      documents: seen,
      folders: base.folders.filter((folder) => sees(folder.id)),
      folderOf: base.assigned,
      notes: base.minds
        .filter((mind) => mind.id !== mindId && sees(mind.folderId))
        .map((mind) => ({
          name: mindName(mind) || untitled,
          folderId: mind.folderId,
        })),
    });
    if (cacheable) userListsByKey.set(cacheKey, lists);
    return lists;
  };

  const userLibraryVersion = (mindId: string | null): string =>
    libraryVersion(libraryListsOf(mindId));

  const agentLibraryLists = ({
    source,
    documentIds,
    folderIds,
    mindIds,
  }: AgentReach & { source: LibrarySource }): LibraryLists => {
    const stamp = documentDataStamp(db);
    const language = deps.language();
    const stampLang = `${stamp}\0${language}`;
    if (agentListsKey !== stampLang) {
      agentListsKey = stampLang;
      agentListsEntries.length = 0;
    }
    for (const entry of agentListsEntries) {
      if (
        sameSource(entry.source, source) &&
        sameStrings(entry.folderIds, folderIds) &&
        sameStrings(entry.mindIds, mindIds) &&
        sameStrings(entry.documentIds, documentIds)
      ) {
        return entry.lists;
      }
    }

    const base = baseFor(stamp);
    const folderSet = new Set(folderIds);
    const mindSet = new Set(mindIds);
    const granted = base.folders.filter((folder) => folderSet.has(folder.id));
    const grantedAbove = (folderId: string | null): string | null => {
      for (let at = folderId; at !== null; at = base.parentOf.get(at) ?? null) {
        if (folderSet.has(at)) return at;
      }
      return null;
    };
    // A meeting is counted once, as its Note (#2528, #3384).
    const grantedIds = new Set(documentIds);
    const listed = base.listedDocs.filter((document) => grantedIds.has(document.id));
    const folderOf = new Map<string, string>();
    for (const { id: documentId } of listed) {
      const folder = grantedAbove(base.assigned.get(documentId) ?? null);
      if (folder !== null) folderOf.set(documentId, folder);
    }
    const untitled = translate(language, "mind.untitled");
    const lists = libraryLists({
      source,
      documents: listed,
      folders: granted.map((folder) => ({ ...folder, parentId: grantedAbove(folder.parentId) })),
      folderOf,
      notes: base.minds
        .filter((mind) => mindSet.has(mind.id))
        .map((mind) => ({
          name: mindName(mind) || untitled,
          folderId: mind.folderId !== null && folderSet.has(mind.folderId) ? mind.folderId : null,
        })),
    });
    if (agentListsEntries.length >= MAX_AGENT_LISTS_CACHE) agentListsEntries.shift();
    agentListsEntries.push({
      source,
      documentIds: [...documentIds],
      folderIds: [...folderIds],
      mindIds: [...mindIds],
      lists,
    });
    return lists;
  };

  return {
    documentVersions,
    libraryListsOf,
    userLibraryVersion,
    agentLibraryLists,
  };
}
