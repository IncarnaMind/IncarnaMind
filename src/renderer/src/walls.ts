/**
 * Folder walls as the window sees them (#1934): which walled Folder keeps a Document inside it,
 * judged from where a Note is. The core decides what is read and filed; this only says so.
 */
import {
  ALL_SHARED_ID,
  CITATION_NODE,
  type DocumentGroupAssignment,
  type DocumentWall,
  type LibraryGroup,
  NOT_IN_A_FOLDER_ID,
  type SearchScope,
} from "../../core/api";
import { createWallGate, type WallGate } from "../../core/checkRecord/wallGate";
import type { NodeJSON } from "../../shared/blockJson";
import type { SourceDocument } from "../../shared/sources";
import { folderPathLabel, folderWallOf } from "./folders";
import type { Translate } from "./objects";

/** What of the Library the walls are read from (#3131). */
export interface WallLibrary {
  groups: readonly Pick<LibraryGroup, "id" | "name" | "parentId" | "keepInside">[];
  documentWalls?: Readonly<Record<string, DocumentWall>>;
  assignments?: readonly Pick<DocumentGroupAssignment, "documentId" | "groupId">[];
}
type Walls = WallLibrary | null;

/** The walls as the store holds them. */
export const wallsOf = (state: { library: Walls }): Walls => state.library;

/**
 * The wall each Document is behind, as the core's search reads it (#3131): the nearest Folder
 * keeping its work inside it around where the Document is filed (#246), where its Meeting's Note
 * is (#2528), or where the Note IncarnaMind wrote its file from was (#1934). `byUser`: the User
 * filed it there, so a Note behind that wall searches it. A Document behind no wall is absent.
 * Every picker, chip and Citation takes this one reading.
 */
export function documentWalls(
  library: Pick<WallLibrary, "documentWalls">,
): Map<string, DocumentWall> {
  return new Map(Object.entries(library.documentWalls ?? {}));
}

/**
 * The walls a move crosses, by the paths Move to… shows: the wall it enters and those it leaves.
 * An item already behind the wall it goes to crosses none.
 */
export function wallChange(
  groups: WallLibrary["groups"],
  fromFolders: readonly (string | null)[],
  into: string | null,
): { entered: string | null; left: string[] } {
  const after = into === null ? null : folderWallOf(groups, into);
  const crossed = fromFolders.flatMap((from) => {
    const before = from === null ? null : folderWallOf(groups, from);
    return before === after ? [] : [{ before, after }];
  });
  const path = (id: string) => folderPathLabel(groups, id);
  return {
    entered: after !== null && crossed.length > 0 ? path(after) : null,
    left: [...new Set(crossed.flatMap(({ before }) => (before === null ? [] : [path(before)])))],
  };
}

/**
 * What a move across walls says after its own line, in the ruled words: the wall it entered and
 * those it left, each by the path Move to… shows. The move's own sentence says what moved, so
 * these have no subject; a wall left for another is one sentence.
 */
export function wallLines(t: Translate, entered: string | null, left: readonly string[]): string {
  const leaving = [...new Set(left)].filter((name) => name !== entered);
  const first = leaving[0];
  if (entered !== null && first !== undefined) {
    return leaving.length === 1
      ? t("move.wallToWall", { into: entered, from: first })
      : leaving.length === 2
        ? t("move.wallToWall.many.one", { into: entered, from: first })
        : t("move.wallToWall.many", {
            into: entered,
            from: first,
            n: leaving.length - 1,
            total: leaving.length,
          });
  }
  if (entered !== null) return t("move.intoWall", { folder: entered });
  if (first === undefined) return "";
  if (leaving.length === 1) return t("move.outOfWall", { folder: first });
  return leaving.length === 2
    ? t("move.outOfWall.many.one", { folder: first })
    : t("move.outOfWall.many", { folder: first, n: leaving.length - 1, total: leaving.length });
}

/**
 * The name of the walled Folder that keeps `documentId` inside it, when work in `folderId` (null:
 * no Folder) is behind another wall or none; null when it may use the Document. A Folder inside a
 * walled Folder is behind the same wall, unless it keeps its own work inside it: then it is a
 * wall of its own, as the core reads it.
 */
export function keptInsideName(
  library: Walls | undefined,
  documentId: string | null,
  folderId: string | null,
): string | null {
  if (documentId === null || !library) return null;
  const wallId = documentWalls(library).get(documentId)?.wallId;
  if (wallId === undefined) return null;
  const own = folderId === null ? null : folderWallOf(library.groups, folderId);
  if (own === wallId) return null;
  return library.groups.find((group) => group.id === wallId)?.name ?? null;
}

/** Whether any kept-inside Folder exists outside `folderId`'s own wall (#4059); fails closed until Library state loads. */
export function hasWallOutsideFolder(library: Walls | undefined, folderId: string | null): boolean {
  if (!library) return true;
  const own = folderId === null ? null : folderWallOf(library.groups, folderId);
  return library.groups.some((group) => group.keepInside && group.id !== own);
}

/** Shared WallGate for renderer outputs; fails closed when Library state has not loaded (#4059). */
export function rendererWallGate(
  library: Walls | undefined,
  documents: readonly SourceDocument[] | null | undefined,
  folderId: string | null,
  reach?: ReadonlySet<string> | null,
): WallGate {
  if (!library) {
    return createWallGate({
      documents: documents ?? [],
      ...(reach !== undefined && { reach }),
      keptInside: () => "",
      hasWall: true,
    });
  }
  return createWallGate({
    documents: documents ?? [],
    ...(reach !== undefined && { reach }),
    keptInside: (id) => keptInsideName(library, id, folderId),
    hasWall: hasWallOutsideFolder(library, folderId),
  });
}

/** Documents a connected agent's `folderIds` reach in the renderer; fails closed when inputs are missing (#4059). */
export function rendererAgentReach(
  library: Walls | undefined,
  documents: readonly SourceDocument[] | null | undefined,
  folderIds: readonly string[] | undefined,
): Set<string> {
  if (!library || !documents || !Array.isArray(folderIds)) return new Set();
  const { groups } = library;
  const reachedFolders = new Set<string>();
  if (folderIds.includes(ALL_SHARED_ID)) {
    for (const group of groups) {
      if (folderWallOf(groups, group.id) === null) reachedFolders.add(group.id);
    }
    reachedFolders.add(NOT_IN_A_FOLDER_ID);
  } else {
    const byId = new Map(groups.map((group) => [group.id, group]));
    const insideGrant = (groupId: string, grantId: string, grantWall: string | null): boolean => {
      let current: string | null = groupId;
      while (current !== null) {
        if (current === grantId) return true;
        if (folderWallOf(groups, current) !== grantWall) return false;
        current = byId.get(current)?.parentId ?? null;
      }
      return false;
    };
    for (const grant of folderIds) {
      if (grant === NOT_IN_A_FOLDER_ID) {
        reachedFolders.add(NOT_IN_A_FOLDER_ID);
        continue;
      }
      if (!byId.has(grant)) continue;
      const grantWall = folderWallOf(groups, grant);
      for (const group of groups) {
        if (insideGrant(group.id, grant, grantWall)) reachedFolders.add(group.id);
      }
    }
  }
  const assignmentByDoc = new Map(
    (library.assignments ?? []).map((each) => [each.documentId, each.groupId]),
  );
  const walls = documentWalls(library);
  const reach = new Set<string>();
  for (const doc of documents) {
    const wall = walls.get(doc.id);
    if (wall && !reachedFolders.has(wall.wallId)) continue;
    const assigned = assignmentByDoc.get(doc.id);
    if (assigned !== undefined && assigned !== null) {
      if (reachedFolders.has(assigned)) reach.add(doc.id);
    } else if (wall) {
      if (reachedFolders.has(wall.wallId)) reach.add(doc.id);
    } else if (reachedFolders.has(NOT_IN_A_FOLDER_ID)) {
      reach.add(doc.id);
    }
  }
  return reach;
}

const citedIn = (node: NodeJSON): string[] => [
  ...(node.type === CITATION_NODE && typeof node.attrs?.documentId === "string"
    ? [node.attrs.documentId]
    : []),
  ...(node.content ?? []).flatMap(citedIn),
];

/** The walled Folder copying `blocks` into a Note in `folderId` takes Citations out of; null for none. */
export function copiedOutOf(
  library: Walls,
  blocks: readonly NodeJSON[],
  folderId: string | null,
): string | null {
  for (const documentId of blocks.flatMap(citedIn)) {
    const name = keptInsideName(library, documentId, folderId);
    if (name !== null) return name;
  }
  return null;
}

/**
 * An Answer's Search scope as a Note in `folderId` may keep it: one outside a wall never takes a
 * walled Folder or Document into its scope (#1934), as the core does for a Note not open.
 */
export function scopeOutsideWalls(
  library: Walls,
  scope: SearchScope | null,
  folderId: string | null,
): SearchScope | null {
  if (scope === null || library === null) return scope;
  const groups = library.groups;
  if (folderId !== null && folderWallOf(groups, folderId) !== null) return scope;
  const walled = documentWalls(library);
  return {
    ...scope,
    folderIds: scope.folderIds.filter((id) => folderWallOf(groups, id) === null),
    documentIds: scope.documentIds.filter((id) => !walled.has(id)),
  };
}
