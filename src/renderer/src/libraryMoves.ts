/**
 * Optimistic Library move mutations built on `mutate` (#231): moving Minds, Documents, and
 * Folders updates the store immediately, coordinates with Undo/Redo, and rolls back with an
 * in-place problem line when the core refuses.
 */
import type { DocumentGroupAssignment, FolderMove, LibraryGroup } from "../../core/api";
import { core } from "./core";
import { folderPathLabel, folderWallOf, isInsideFolder } from "./folders";
import type { LibraryMutationHost } from "./libraryRenames";
import {
  foldersMovedFrom,
  itemsOf,
  type MoveItems,
  movedLocally,
  moveMessage,
  moveName,
  namesOfFolders,
  namesOfMoving,
  undoMoves,
} from "./moves";
import {
  activeActionPlace,
  createMutationControl,
  mutate,
  mutationProblem,
  reapplyPendingOverlays,
  withOverlay,
} from "./mutate";
import { type Undoable, useUndo } from "./undo";
import { wallChange, wallLines } from "./walls";

/** Optimistically moves Minds and Documents into a Folder (or unfiled), with instant Undo/Redo. */
export async function optimisticMoveToFolder(
  host: LibraryMutationHost,
  items: MoveItems,
  folderId: string | null,
): Promise<Undoable | null> {
  const { minds, documents, library } = host.get();
  const folderOf = new Map(library?.assignments.map((each) => [each.documentId, each.groupId]));
  const mindIds = itemsOf(items).mindIds.filter(
    (id) => minds.find((mind) => mind.id === id)?.folderId !== folderId,
  );
  const documentIds = itemsOf(items).documentIds.filter(
    (id) => (folderOf.get(id) ?? null) !== folderId,
  );
  if (mindIds.length + documentIds.length === 0) return null;

  const moving = { mindIds, documentIds };
  const place = activeActionPlace("library");
  const priorMindFolders = new Map<string, string | null>(
    mindIds.map((id) => [id, minds.find((m) => m.id === id)?.folderId ?? null]),
  );
  const priorAssignments = new Map<string, DocumentGroupAssignment | undefined>(
    documentIds.map((id) => [id, library?.assignments.find((each) => each.documentId === id)]),
  );
  const restoreLocally = () => {
    host.set((state) => {
      const nextMinds = state.minds.map((mind) =>
        priorMindFolders.has(mind.id)
          ? { ...mind, folderId: priorMindFolders.get(mind.id) ?? null }
          : mind,
      );
      if (!state.library || documentIds.length === 0) {
        return { minds: nextMinds, library: state.library };
      }
      const docSet = new Set(documentIds);
      const kept = state.library.assignments.filter((each) => !docSet.has(each.documentId));
      for (const prev of priorAssignments.values()) {
        if (prev) kept.push(prev);
      }
      return { minds: nextMinds, library: { ...state.library, assignments: kept } };
    });
  };

  const fromFolders = [
    ...priorMindFolders.values(),
    ...[...priorAssignments.values()].map((each) => each?.groupId ?? null),
  ];
  const folderName = library?.groups.find((group) => group.id === folderId)?.name ?? "";
  const named = namesOfMoving(moving, { minds, documents });
  const names = namesOfFolders(library, [folderId, ...fromFolders]);
  const walls = wallChange(library?.groups ?? [], fromFolders, folderId);

  const control = createMutationControl();
  let done: FolderMove | null = null;
  const applyMoveLocally = () => {
    host.flushDocumentUpdates();
    host.set((state) => movedLocally(state, moving, folderId));
  };
  const moveOverlay = () => host.set((state) => movedLocally(state, moving, folderId));

  const step: Undoable = {
    said: (t) => {
      const message = moveMessage(
        t,
        moving,
        folderId === null ? t("library.unsorted") : folderName,
        named,
      );
      const suffix = wallLines(t, walls.entered, walls.left);
      return suffix ? `${message}${t("text.sentenceBreak")}${suffix}` : message;
    },
    name: (t) => moveName(t, moving, named),
    undo: async () => {
      if (done) host.refuseIfDeleted(foldersMovedFrom(done), names);
      control.undone = true;
      control.stopOverlay();
      restoreLocally();
      await withOverlay(restoreLocally, async () => {
        if (!(await control.settled) || !done) {
          useUndo.getState().withdraw(step);
          return;
        }
        try {
          host.refuseIfDeleted(foldersMovedFrom(done), names);
          for (const back of undoMoves(done)) {
            await core.moveToFolder({ ...itemsOf(back.items), folderId: back.folderId });
          }
          for (const document of done.documents) {
            await core.restoreAssignment(
              document.id,
              document.change.before,
              document.change.after,
            );
          }
        } catch (error) {
          applyMoveLocally();
          throw error;
        }
      });
      reapplyPendingOverlays();
    },
    redo: async () => {
      if (folderId !== null) host.refuseIfDeleted([folderId], names);
      applyMoveLocally();
      try {
        done = await withOverlay(moveOverlay, () =>
          core.moveToFolder({ ...itemsOf(moving), folderId }),
        );
      } catch (error) {
        restoreLocally();
        reapplyPendingOverlays();
        throw error;
      }
    },
  };
  control.onRefused = () => useUndo.getState().withdraw(step);

  const dropped = host.invalidateLibraryRefresh();
  const result = await mutate({
    place,
    control,
    apply: () => {
      applyMoveLocally();
      useUndo.getState().push(step);
    },
    overlay: moveOverlay,
    revert: restoreLocally,
    call: () => core.moveToFolder({ ...itemsOf(moving), folderId }),
    problem: (error) =>
      mutationProblem(place, error, () => optimisticMoveToFolder(host, items, folderId)),
  });
  if (!result.ok) return null;
  done = result.value;
  if (dropped) void host.get().refreshLibrary().catch(host.get().reportError);
  return step;
}

const setGroupParents = (host: LibraryMutationHost, updates: ReadonlyMap<string, string | null>) =>
  host.set((state) =>
    state.library
      ? {
          library: {
            ...state.library,
            groups: state.library.groups.map((group) =>
              updates.has(group.id) ? { ...group, parentId: updates.get(group.id) ?? null } : group,
            ),
          },
        }
      : {},
  );

/** Optimistically moves Folders to a new parent (or top level), with instant Undo/Redo. */
export async function optimisticMoveFolders(
  host: LibraryMutationHost,
  folderIds: readonly string[],
  parentId: string | null,
): Promise<void> {
  const groups = host.get().library?.groups ?? [];
  const chosen = [...new Set(folderIds)].flatMap((folderId) => {
    const folder = groups.find((group) => group.id === folderId);
    return folder ? [folder] : [];
  });
  const moving = chosen.filter(
    (folder) =>
      !chosen.some(
        (other) => other.id !== folder.id && isInsideFolder(groups, folder.id, other.id),
      ),
  );
  const changes = moving.filter((folder) => folder.parentId !== parentId);
  if (changes.length === 0) return;

  const afterWall = parentId === null ? null : folderWallOf(groups, parentId);
  const crossed = changes
    .map((folder) => ({
      before: folderWallOf(groups, folder.id),
      after: folder.keepInside ? folder.id : afterWall,
    }))
    .filter(({ before, after }) => before !== after);
  const path = (id: string) => folderPathLabel(groups, id);
  const entered = crossed.find(({ after }) => after !== null)?.after ?? null;
  const walls = {
    entered: entered === null ? null : path(entered),
    left: [...new Set(crossed.flatMap(({ before }) => (before === null ? [] : [path(before)])))],
  };

  const nextParents = new Map<string, string | null>(changes.map((f) => [f.id, parentId]));
  const prevParents = new Map<string, string | null>(changes.map((f) => [f.id, f.parentId]));
  const beforeLabel = folderPathLabel(groups, changes[0]?.parentId ?? null);
  const afterLabel = parentId === null ? null : folderPathLabel(groups, parentId);
  const place = activeActionPlace("sidebar");
  const control = createMutationControl();
  let used: readonly LibraryGroup[] = changes;

  const step: Undoable = {
    said: (t) => {
      const line =
        used.length === 1
          ? parentId === null
            ? t("folder.moved.out", { name: used[0]?.name ?? "", from: beforeLabel })
            : t("folder.moved.into", { name: used[0]?.name ?? "", into: afterLabel ?? "" })
          : parentId === null
            ? t("folder.moved.many.top", { count: used.length })
            : t("folder.moved.many.into", { count: used.length, into: afterLabel ?? "" });
      const suffix = wallLines(t, walls.entered, walls.left);
      return suffix ? `${line}${t("text.sentenceBreak")}${suffix}` : line;
    },
    name: (t) => t(used.length === 1 ? "undo.name.moveFolder" : "undo.name.moveFolders"),
    undo: async () => {
      control.undone = true;
      control.stopOverlay();
      const overlay = () => setGroupParents(host, prevParents);
      overlay();
      await withOverlay(overlay, async () => {
        if (!(await control.settled)) {
          useUndo.getState().withdraw(step);
          return;
        }
        try {
          await core.moveLibraryGroups(used.map((f) => ({ id: f.id, parentId: f.parentId })));
          await host.get().refreshLibrary();
        } catch (error) {
          setGroupParents(host, nextParents);
          throw error;
        }
      });
      reapplyPendingOverlays();
    },
    redo: async () => {
      const overlay = () => setGroupParents(host, nextParents);
      overlay();
      try {
        await withOverlay(overlay, async () => {
          await core.moveLibraryGroups(used.map((f) => ({ id: f.id, parentId })));
          await host.get().refreshLibrary();
        });
      } catch (error) {
        setGroupParents(host, prevParents);
        reapplyPendingOverlays();
        throw error;
      }
    },
  };
  control.onRefused = () => useUndo.getState().withdraw(step);

  const dropped = host.invalidateLibraryRefresh();
  const result = await mutate({
    place,
    control,
    apply: () => {
      setGroupParents(host, nextParents);
      useUndo.getState().push(step);
    },
    overlay: () => setGroupParents(host, nextParents),
    revert: () => setGroupParents(host, prevParents),
    call: () => core.moveLibraryGroups(changes.map((f) => ({ id: f.id, parentId }))),
    problem: (error) =>
      mutationProblem(place, error, () => optimisticMoveFolders(host, folderIds, parentId)),
  });
  if (result.ok) {
    const went = new Set(result.value);
    used = changes.filter((f) => went.has(f.id));
    if (used.length === 0) {
      setGroupParents(host, prevParents);
      useUndo.getState().withdraw(step);
    } else if (dropped) {
      void host.get().refreshLibrary().catch(host.get().reportError);
    }
  }
}
