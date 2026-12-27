import { type DocumentWall, NOT_IN_A_FOLDER_ID } from "./api";
import type { WorkWallOptions } from "./workWallFiles";

export interface WallFolder {
  readonly id: string;
  readonly name: string;
  readonly keepInside: boolean;
}

export interface WallSnapshot {
  readonly hasAnyWall: boolean;
  readonly walledFolders: readonly WallFolder[];
  readonly walls: ReadonlyMap<string, string | null>;
  readonly byDocument: ReadonlyMap<string, WallFolder>;
  readonly liveWalledDocuments: readonly string[];
  readonly liveWalledSet: ReadonlySet<string>;
  readonly hasDeletedIndex: boolean;
  walledByDocument(): Record<string, DocumentWall>;
  documentWalls(): Map<string, string[]>;
  blockedFor(ownWall: string | null): ReadonlySet<string>;
  wallOfNote(mindId: string): string | null;
}

const EMPTY_WALLS: ReadonlyMap<string, string | null> = new Map();
const EMPTY_BY_DOCUMENT: ReadonlyMap<string, WallFolder> = new Map();
const EMPTY_STRING_LIST: readonly string[] = [];
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

const EMPTY_SNAPSHOT: WallSnapshot = {
  hasAnyWall: false,
  walledFolders: [],
  walls: EMPTY_WALLS,
  byDocument: EMPTY_BY_DOCUMENT,
  liveWalledDocuments: EMPTY_STRING_LIST,
  liveWalledSet: EMPTY_STRING_SET,
  hasDeletedIndex: true,
  walledByDocument: () => ({}),
  documentWalls: () => new Map(),
  blockedFor: () => EMPTY_STRING_SET,
  wallOfNote: () => null,
};

/**
 * Single-stamp index of every Document behind a kept-inside Folder: built once per `wallVersion`
 * (and rebuilt on every call when `wallVersion` is omitted or returns `undefined`).
 */
export function createWallIndex(
  options: Pick<WorkWallOptions, "library" | "ownFiles" | "folderOfNote" | "wallVersion">,
): () => WallSnapshot {
  const { library, ownFiles, folderOfNote, wallVersion } = options;
  let cached: { version: string; snapshot: WallSnapshot } | null = null;

  const build = (): WallSnapshot => {
    const lib = library();
    const folders = lib.folders();
    const walledFolders = folders.filter((folder) => folder.keepInside);
    if (walledFolders.length === 0) return EMPTY_SNAPSHOT;

    const rawWalls = lib.wallsOf();
    const walls: ReadonlyMap<string, string | null> =
      rawWalls.size > 0
        ? rawWalls
        : new Map(folders.map((folder) => [folder.id, lib.wallOf(folder.id)]));
    const insideByWall = new Map<string, string[]>();
    for (const [id, wall] of walls) {
      if (wall === null) continue;
      const list = insideByWall.get(wall);
      if (list) list.push(id);
      else insideByWall.set(wall, [id]);
    }
    const folderById = new Map<string, WallFolder>(folders.map((folder) => [folder.id, folder]));
    const byDocument = new Map<string, WallFolder>();
    const allWallsByDocument = new Map<string, string[]>();
    const liveWalledDocuments: string[] = [];
    const liveWalledSet = new Set<string>();
    const behindByWall = new Map<string, string[]>();

    for (const folder of walledFolders) {
      const inside = insideByWall.get(folder.id) ?? [];
      const behind = [...lib.allTreeDocumentIds(folder.id), ...ownFiles.writtenFrom(inside)];
      behindByWall.set(folder.id, behind);
      const seenInFolder = new Set<string>();
      for (const id of behind) {
        liveWalledDocuments.push(id);
        liveWalledSet.add(id);
        if (!byDocument.has(id)) byDocument.set(id, folder);
        if (!seenInFolder.has(id)) {
          seenInFolder.add(id);
          const list = allWallsByDocument.get(id);
          if (list) list.push(folder.id);
          else allWallsByDocument.set(id, [folder.id]);
        }
      }
    }

    const deletedFolders = lib.deletedDocumentFolders;
    const hasDeletedIndex = deletedFolders !== undefined;
    if (deletedFolders) {
      for (const { documentId, folderId } of deletedFolders()) {
        if (byDocument.has(documentId)) continue;
        const wallId = walls.get(folderId) ?? null;
        if (wallId === null) continue;
        const folder = folderById.get(wallId);
        if (folder) byDocument.set(documentId, folder);
      }
    }

    let walledByDocCache: Record<string, DocumentWall> | null = null;
    const walledByDocument = (): Record<string, DocumentWall> => {
      if (walledByDocCache === null) {
        const found: Record<string, DocumentWall> = {};
        const currentLib = library();
        for (const folder of walledFolders) {
          const byUser = new Set(currentLib.treeDocumentIds(folder.id));
          for (const id of behindByWall.get(folder.id) ?? EMPTY_STRING_LIST) {
            found[id] ??= { wallId: folder.id, byUser: byUser.has(id) };
          }
        }
        walledByDocCache = found;
      }
      return { ...walledByDocCache };
    };

    const documentWalls = (): Map<string, string[]> => {
      const copy = new Map<string, string[]>();
      for (const [id, list] of allWallsByDocument) copy.set(id, [...list]);
      return copy;
    };

    const blockedCache = new Map<string, ReadonlySet<string>>();
    const blockedFor = (ownWall: string | null): ReadonlySet<string> => {
      const key = ownWall ?? "";
      let found = blockedCache.get(key);
      if (!found) {
        const blocked = new Set<string>();
        for (const [id, folder] of byDocument) {
          if (folder.id !== ownWall) blocked.add(id);
        }
        found = blocked;
        blockedCache.set(key, found);
      }
      return found;
    };

    const noteWallCache = new Map<string, string | null>();
    const wallOfNote = (mindId: string): string | null => {
      // File/Canvas check targets (`file:<id>`) may read tables outside documentDataStamp (canvases).
      if (mindId.includes(":")) {
        const folderId = folderOfNote(mindId);
        return folderId === null || folderId === NOT_IN_A_FOLDER_ID
          ? null
          : (walls.get(folderId) ?? null);
      }
      if (noteWallCache.has(mindId)) return noteWallCache.get(mindId) ?? null;
      const folderId = folderOfNote(mindId);
      const wall =
        folderId === null || folderId === NOT_IN_A_FOLDER_ID ? null : (walls.get(folderId) ?? null);
      noteWallCache.set(mindId, wall);
      return wall;
    };

    return {
      hasAnyWall: true,
      walledFolders,
      walls,
      byDocument,
      liveWalledDocuments,
      liveWalledSet,
      hasDeletedIndex,
      walledByDocument,
      documentWalls,
      blockedFor,
      wallOfNote,
    };
  };

  return (): WallSnapshot => {
    const version = wallVersion?.();
    if (version !== undefined && cached?.version === version) return cached.snapshot;
    const snapshot = build();
    if (version !== undefined) cached = { version, snapshot };
    return snapshot;
  };
}
