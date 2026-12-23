/**
 * Optimistic Library delete mutations built on `mutate` (#231): Documents, Minds, Folders,
 * and Canvases leave the UI immediately and coordinate with Undo (including Undo pressed while
 * the core call is still in flight).
 */
import type { Document, LibrarySnapshot, RestoreRef } from "../../core/api";
import { displayName } from "../../shared/documentNames";
import { mindName } from "../../shared/naming";
import { canvasOf, useCanvases } from "./canvases";
import { deleted } from "./changes";
import { describeDocumentDelete } from "./citedIn";
import { core } from "./core";
import { applyAssignments } from "./documentUpdates";
import { isInsideFolder } from "./folders";
import { languageNow } from "./i18n";
import type { LibraryMutationHost } from "./libraryRenames";
import type { Words } from "./lineNames";
import { formatCount, folderName as linkedFolderName } from "./linkedFolders";
import { isListedDocument } from "./meetingTranscript";
import {
  type ActionPlace,
  activeActionPlace,
  createMutationControl,
  mutate,
  mutationProblem,
  reapplyPendingOverlays,
  withOverlay,
} from "./mutate";
import type { Translate } from "./objects";
import { sayWhileSlow, type Undoable, useUndo } from "./undo";

interface OptimisticDeleteOptions {
  place: ActionPlace;
  shown: string | Words;
  refs: RestoreRef[];
  takeOut(): void;
  putBack(): void;
  remove(): Promise<unknown>;
  retry(): Promise<void>;
  beforeApply?(): void;
  afterRestore?(): Promise<void>;
  decorate?(step: Undoable): void;
}

/** Runs an optimistic delete with instant Undo (even while the delete is still in flight). */
async function runOptimisticDelete(options: OptimisticDeleteOptions): Promise<boolean> {
  const { place, shown, refs, takeOut, putBack, remove, retry, beforeApply, afterRestore } =
    options;
  const control = createMutationControl();
  const base = deleted(
    shown,
    refs,
    async () => {
      beforeApply?.();
      takeOut();
      try {
        await withOverlay(takeOut, remove);
      } catch (error) {
        putBack();
        reapplyPendingOverlays();
        throw error;
      }
    },
    { putBack, takeOut },
  );
  options.decorate?.(base);

  let settled = false;
  const step: Undoable = {
    ...base,
    undo: async () => {
      if (settled) {
        await withOverlay(putBack, async () => {
          await base.undo();
          await afterRestore?.();
        });
        reapplyPendingOverlays();
        return;
      }
      settled = true;
      control.undone = true;
      control.stopOverlay();
      putBack();
      await withOverlay(putBack, async () => {
        if (!(await control.settled)) {
          useUndo.getState().withdraw(step);
          return;
        }
        await base.undo();
        await afterRestore?.();
      });
      reapplyPendingOverlays();
    },
  };
  control.onRefused = () => useUndo.getState().withdraw(step);
  void control.settled.then(() => {
    settled = true;
  });

  const result = await mutate({
    place,
    control,
    apply: () => {
      beforeApply?.();
      takeOut();
      useUndo.getState().push(step);
    },
    overlay: takeOut,
    revert: putBack,
    call: remove,
    problem: (error) => mutationProblem(place, error, retry),
  });
  return result.ok;
}

/** Optimistically deletes Documents (to Recently deleted), with instant Undo and safe in-flight Undo. */
export async function optimisticDeleteDocuments(
  host: LibraryMutationHost,
  ids: readonly string[],
): Promise<void> {
  const before = host.get().documents;
  const asked = new Set(ids);
  const live = before.filter((each) => asked.has(each.id)).map((each) => each.id);
  if (live.length === 0) return;

  const first = before.find((each) => each.id === live[0]);
  const gone = new Set(live);
  const removed = before.filter((each) => gone.has(each.id));
  const at = new Map(before.map((each, index) => [each.id, index]));
  const placeOf = (document: Document) => at.get(document.id) ?? before.length;
  const takeOut = () =>
    host.set((state) => ({ documents: state.documents.filter((each) => !gone.has(each.id)) }));
  const putBack = () =>
    host.set((state) => {
      const here = new Set(state.documents.map((each) => each.id));
      const back = [...state.documents, ...removed.filter((each) => !here.has(each.id))];
      return { documents: back.sort((a, b) => placeOf(a) - placeOf(b)) };
    });

  const shown = first ? displayName(first) : "";
  const onDisk = host.get().linkedFolders.find((each) => each.id === first?.linkedFolderId);
  await runOptimisticDelete({
    place: activeActionPlace("library"),
    shown,
    refs: live.map((id) => ({ kind: "document" as const, id })),
    beforeApply: () => host.flushDocumentUpdates(),
    takeOut,
    putBack,
    remove: () =>
      live.length > 1
        ? sayWhileSlow(
            (t) =>
              t("object.deleting.documents", { count: formatCount(live.length, languageNow()) }),
            () => core.deleteDocuments(live),
          )
        : core.deleteDocuments(live),
    retry: () => optimisticDeleteDocuments(host, ids),
    decorate: (step) =>
      describeDocumentDelete(step, live, shown, onDisk ? linkedFolderName(onDisk.path) : null),
  });
}

/** Optimistically deletes a Mind (to Recently deleted), with instant Undo. */
export async function optimisticDeleteMind(host: LibraryMutationHost, id: string): Promise<void> {
  const before = host.get().minds;
  const index = before.findIndex((each) => each.id === id);
  const mind = index >= 0 ? before[index] : undefined;
  const takeOut = () =>
    host.set((state) => ({ minds: state.minds.filter((each) => each.id !== id) }));
  const putBack = () => {
    if (!mind) return;
    host.set((state) => {
      if (state.minds.some((each) => each.id === id)) return {};
      const next = [...state.minds];
      next.splice(Math.min(index, next.length), 0, mind);
      return { minds: next };
    });
  };
  await runOptimisticDelete({
    place: activeActionPlace("library"),
    shown: (t) => (mind && mindName(mind)) || t("mind.untitled"),
    refs: [{ kind: "mind", id }],
    takeOut,
    putBack,
    remove: () => core.deleteMind(id),
    retry: () => optimisticDeleteMind(host, id),
  });
}

/** What a deleted Folder's line adds: its files and Notes are not deleted with it. */
function withWhatStays(t: Translate, said: string, files: number, notes: number): string {
  if (files + notes === 0) return said;
  const count = (n: number) => formatCount(n, languageNow());
  const filesSaid = t(files === 1 ? "info.files.one" : "info.files.other", { count: count(files) });
  const notesSaid = t(notes === 1 ? "info.citedIn.notes.one" : "info.citedIn.notes.other", {
    count: count(notes),
  });
  const inside =
    files > 0 && notes > 0
      ? t("object.deleted.folderKeeps.both", { first: filesSaid, second: notesSaid })
      : files > 0
        ? filesSaid
        : notesSaid;
  const key = files + notes === 1 ? "object.deleted.folderKeeps.one" : "object.deleted.folderKeeps";
  return t(key, { said, inside });
}

/** Optimistically deletes a Folder (to Recently deleted), with instant Undo. */
export async function optimisticDeleteFolder(
  host: LibraryMutationHost,
  folderId: string,
): Promise<void> {
  const { documents, library, minds } = host.get();
  const folder = library?.groups.find((group) => group.id === folderId);
  if (!folder || !library) return;
  const at = new Map(library.groups.map((group, index) => [group.id, index]));
  const placeOf = (id: string) => at.get(id) ?? library.groups.length;
  const inside = library.groups.filter((g) => isInsideFolder(library.groups, g.id, folderId));
  const going = new Set<string | null>(inside.map((g) => g.id));
  const priorAssignments = library.assignments.filter((a) => going.has(a.groupId));
  const priorMinds = new Map(
    minds.filter((m) => going.has(m.folderId)).map((m) => [m.id, m.folderId]),
  );
  const listed = new Set(documents.filter(isListedDocument).map((each) => each.id));
  const takeOut = () =>
    host.set((state) => {
      const nextMinds =
        priorMinds.size > 0
          ? state.minds.map((m) => (going.has(m.folderId) ? { ...m, folderId: null } : m))
          : state.minds;
      if (!state.library) return { minds: nextMinds };
      const nextLibrary: LibrarySnapshot = {
        ...state.library,
        groups: state.library.groups.filter((g) => !going.has(g.id)),
        assignments: state.library.assignments.map((a) =>
          going.has(a.groupId) ? { ...a, groupId: null } : a,
        ),
      };
      return { minds: nextMinds, library: nextLibrary };
    });
  const putBack = () =>
    host.set((state) => {
      const nextMinds =
        priorMinds.size > 0
          ? state.minds.map((m) =>
              priorMinds.has(m.id) ? { ...m, folderId: priorMinds.get(m.id) ?? null } : m,
            )
          : state.minds;
      if (!state.library) return { minds: nextMinds };
      const here = new Set(state.library.groups.map((g) => g.id));
      const groups = [...state.library.groups];
      for (const folder of inside) {
        if (!here.has(folder.id)) groups.splice(placeOf(folder.id), 0, folder);
      }
      const restoredAssignments = applyAssignments(
        { ...state.library, groups },
        new Map(priorAssignments.map((a) => [a.documentId, a])),
      );
      return { minds: nextMinds, library: restoredAssignments };
    });

  const dropped = host.invalidateLibraryRefresh();
  const ok = await runOptimisticDelete({
    place: activeActionPlace("sidebar"),
    shown: folder.name,
    refs: [{ kind: "folder", id: folderId }],
    takeOut,
    putBack,
    remove: () => core.deleteLibraryGroup(folderId),
    afterRestore: () => host.get().refreshLibrary(),
    retry: () => optimisticDeleteFolder(host, folderId),
    decorate: (step) => {
      const { said } = step;
      const files = priorAssignments.filter((a) => listed.has(a.documentId)).length;
      step.said = (t, cut) => withWhatStays(t, said(t, cut), files, priorMinds.size);
    },
  });
  if (ok && dropped) void host.get().refreshLibrary().catch(host.get().reportError);
}

/** Optimistically deletes a Canvas (to Recently deleted), with instant Undo. */
export async function optimisticDeleteCanvas(id: string): Promise<void> {
  const before = useCanvases.getState().canvases;
  const index = before.findIndex((each) => each.id === id);
  const canvas = index >= 0 ? before[index] : canvasOf(id);
  const title = canvas?.title ?? "";
  const takeOut = () =>
    useCanvases.setState((state) => ({
      canvases: state.canvases.filter((each) => each.id !== id),
    }));
  const putBack = () => {
    if (!canvas) return;
    useCanvases.setState((state) => {
      if (state.canvases.some((each) => each.id === id)) return {};
      const next = [...state.canvases];
      next.splice(Math.min(index, next.length), 0, canvas);
      return { canvases: next };
    });
  };
  await runOptimisticDelete({
    place: activeActionPlace("library"),
    shown: (t) => title || t("canvas.untitled"),
    refs: [{ kind: "canvas", id }],
    takeOut,
    putBack,
    remove: () => core.deleteCanvas(id),
    retry: () => optimisticDeleteCanvas(id),
  });
}
