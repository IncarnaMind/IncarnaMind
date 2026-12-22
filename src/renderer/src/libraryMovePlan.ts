import type { DocumentGroupAssignment } from "../../core/api";
import { itemsOf, type MoveItems, namesOfFolders, namesOfMoving } from "./moves";
import type { AppState } from "./store";
import { wallChange } from "./walls";

export interface MovePlan {
  moving: { mindIds: string[]; documentIds: string[] };
  priorMindFolders: ReadonlyMap<string, string | null>;
  priorAssignments: ReadonlyMap<string, DocumentGroupAssignment | undefined>;
  folderName: string;
  named: ReturnType<typeof namesOfMoving>;
  names: ReturnType<typeof namesOfFolders>;
  walls: ReturnType<typeof wallChange>;
}

/**
 * Reads what a move needs from the store's lists, apart from the Undo step, so the step keeps
 * only what its line shows and never the lists themselves.
 */
export function planMove(
  { minds, documents, library }: AppState,
  items: MoveItems,
  folderId: string | null,
): MovePlan | null {
  const folderOf = new Map(library?.assignments.map((each) => [each.documentId, each.groupId]));
  const mindFolder = new Map(minds.map((mind) => [mind.id, mind.folderId]));
  const mindIds = itemsOf(items).mindIds.filter((id) => mindFolder.get(id) !== folderId);
  const documentIds = itemsOf(items).documentIds.filter(
    (id) => (folderOf.get(id) ?? null) !== folderId,
  );
  if (mindIds.length + documentIds.length === 0) return null;
  const moving = { mindIds, documentIds };
  const assignmentOf = new Map(library?.assignments.map((each) => [each.documentId, each]));
  const priorMindFolders = new Map(mindIds.map((id) => [id, mindFolder.get(id) ?? null]));
  const priorAssignments = new Map(documentIds.map((id) => [id, assignmentOf.get(id)]));
  const fromFolders = [
    ...priorMindFolders.values(),
    ...[...priorAssignments.values()].map((each) => each?.groupId ?? null),
  ];
  return {
    moving,
    priorMindFolders,
    priorAssignments,
    folderName: library?.groups.find((group) => group.id === folderId)?.name ?? "",
    named: namesOfMoving(moving, { minds, documents }),
    names: namesOfFolders(library, [folderId, ...fromFolders]),
    walls: wallChange(library?.groups ?? [], fromFolders, folderId),
  };
}
