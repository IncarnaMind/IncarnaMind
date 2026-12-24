import { moveIntoFolder } from "../folderDrag";
import { itemsOf, type MoveItems } from "../moves";
import { useSelection } from "../selection";
import { nameOfMoved, titleOfMoved, useSidebarMove } from "../sidebarMoves";
import { useAppStore } from "../store";
import { MoveToPicker } from "./MoveToPicker";

// Several chosen to move together are done with, as after a drag.
const doneWith = (items: MoveItems) => {
  const { mindIds, documentIds } = itemsOf(items);
  if (mindIds.length + documentIds.length > 1) useSelection.getState().clear();
};

const moveThere = (items: MoveItems, folderId: string | null) => {
  doneWith(items);
  return moveIntoFolder(items, folderId);
};

const moveIntoNew = async (items: MoveItems, name: string) => {
  if (await useAppStore.getState().createFolder(items, name)) doneWith(items);
};

const moveFolderThere = (folderId: string, parentId: string | null) =>
  useAppStore.getState().moveFolder(folderId, parentId);

export function SidebarMoveTo() {
  const request = useSidebarMove((state) => state.request);
  const groups = useAppStore((state) => state.library?.groups);
  const minds = useAppStore((state) => state.minds);
  const assignments = useAppStore((state) => state.library?.assignments);
  const { mindIds, documentIds } = itemsOf(request?.items ?? {});
  const folders = new Set([
    ...mindIds.map((id) => minds.find((mind) => mind.id === id)?.folderId ?? null),
    ...documentIds.map(
      (id) => assignments?.find((each) => each.documentId === id)?.groupId ?? null,
    ),
  ]);
  const [current] = folders;
  // Only while asked for: the Library has a picker of its own, and a page has one at a time.
  if (!request) return null;
  const moving = request.folderId
    ? (groups ?? []).find((group) => group.id === request.folderId)
    : undefined;
  // The Folder went (deleted as this opened): there is nothing to move.
  if (request.folderId !== undefined && moving === undefined) return null;
  return (
    <MoveToPicker
      anchor={request.anchor}
      name={moving ? moving.name : nameOfMoved(request.items)}
      title={mindIds.length + documentIds.length > 1 ? titleOfMoved(request.items) : undefined}
      current={moving ? moving.parentId : folders.size === 1 ? (current ?? null) : undefined}
      forFolder={moving}
      onChoose={(folderId) =>
        moving ? void moveFolderThere(moving.id, folderId) : void moveThere(request.items, folderId)
      }
      onCreate={
        moving
          ? undefined
          : (name) => {
              void moveIntoNew(request.items, name);
            }
      }
      onClose={() => useSidebarMove.getState().hide()}
    />
  );
}
