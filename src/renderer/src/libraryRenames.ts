/**
 * Optimistic Library rename mutations built on `mutate` (#231): Document, Mind, and Folder
 * renames update the store immediately, coordinate with Undo/Redo, and roll back with an
 * in-place problem line when the core refuses.
 */
import type { Document, LibraryGroupInput } from "../../core/api";
import { displayName } from "../../shared/documentNames";
import { mindName } from "../../shared/naming";
import { core } from "./core";
import {
  activeActionPlace,
  createMutationControl,
  mutate,
  mutationProblem,
  reapplyPendingOverlays,
  startOf,
  withOverlay,
} from "./mutate";
import type { AppState } from "./store";
import { type Undoable, useUndo } from "./undo";

export interface LibraryMutationHost {
  get(): AppState;
  set(partial: Partial<AppState> | ((state: AppState) => Partial<AppState>)): void;
  flushDocumentUpdates(): void;
  invalidateLibraryRefresh(): boolean;
  refuseIfDeleted(folderIds: readonly string[], names: ReadonlyMap<string, string>): void;
}

const upsertDoc = (documents: Document[], item: Document) =>
  documents.some((each) => each.id === item.id)
    ? documents.map((each) => (each.id === item.id ? item : each))
    : [item, ...documents];

const setDocName = (host: LibraryMutationHost, id: string, name: string) =>
  host.set((state) => ({
    documents: state.documents.map((each) => (each.id === id ? { ...each, name } : each)),
  }));

const setMindTitle = (host: LibraryMutationHost, id: string, title: string) =>
  host.set((state) => ({
    minds: state.minds.map((each) => (each.id === id ? { ...each, title } : each)),
  }));

const setFolderName = (host: LibraryMutationHost, id: string, name: string) =>
  host.set((state) =>
    state.library
      ? {
          library: {
            ...state.library,
            groups: state.library.groups.map((each) => (each.id === id ? { ...each, name } : each)),
          },
        }
      : {},
  );

/** Optimistically renames a Document; Undo/Redo apply at once too. */
export async function optimisticRenameDocument(
  host: LibraryMutationHost,
  id: string,
  name: string,
): Promise<void> {
  const shown = host.get().documents.find((each) => each.id === id)?.name;
  const trimmed = name.trim();
  if (shown === undefined || shown === trimmed) return;
  const place = activeActionPlace("library");
  const control = createMutationControl();
  const before = startOf(`document.name:${id}`, shown, control);

  const applyToCore = async (target: string, from: string) => {
    host.flushDocumentUpdates();
    const overlay = () => setDocName(host, id, target);
    overlay();
    try {
      const document = await withOverlay(overlay, () => core.renameDocument(id, target));
      host.flushDocumentUpdates();
      host.set((state) => ({ documents: upsertDoc(state.documents, document) }));
      reapplyPendingOverlays();
    } catch (error) {
      setDocName(host, id, from);
      reapplyPendingOverlays();
      throw error;
    }
  };

  let after = trimmed;
  const step: Undoable = {
    said: (t) => t("object.renamed", { name: displayName({ name: after }) }),
    name: (t) => t("undo.name.rename"),
    undo: async () => {
      control.undone = true;
      control.stopOverlay();
      const overlay = () => setDocName(host, id, before());
      overlay();
      await withOverlay(overlay, async () => {
        if (!(await control.settled)) {
          useUndo.getState().withdraw(step);
          return;
        }
        try {
          const document = await core.renameDocument(id, before());
          host.flushDocumentUpdates();
          host.set((state) => ({ documents: upsertDoc(state.documents, document) }));
        } catch (error) {
          setDocName(host, id, after);
          throw error;
        }
      });
      reapplyPendingOverlays();
    },
    redo: () => applyToCore(after, before()),
  };
  control.onRefused = () => useUndo.getState().withdraw(step);

  const result = await mutate({
    place,
    control,
    apply: () => {
      host.flushDocumentUpdates();
      setDocName(host, id, trimmed);
      useUndo.getState().push(step);
    },
    overlay: () => setDocName(host, id, trimmed),
    revert: () => setDocName(host, id, before()),
    call: () => core.renameDocument(id, name),
    problem: (error) =>
      mutationProblem(place, error, () => optimisticRenameDocument(host, id, name)),
  });
  if (result.ok) {
    after = result.value.name;
    if (!control.undone) {
      host.flushDocumentUpdates();
      host.set((state) => ({ documents: upsertDoc(state.documents, result.value) }));
      reapplyPendingOverlays();
    }
  }
}

/** Optimistically renames a Mind; Undo/Redo apply at once too. */
export async function optimisticRenameMind(
  host: LibraryMutationHost,
  id: string,
  title: string,
): Promise<void> {
  const existing = host.get().minds.find((each) => each.id === id);
  if (!existing) return;
  const trimmed = title.trim();
  if (existing.title === trimmed) return;
  const place = activeActionPlace("library");
  const control = createMutationControl();
  const before = startOf(`mind.title:${id}`, existing.title, control);
  let after = trimmed;

  const step: Undoable = {
    said: (t) =>
      t("object.renamed", {
        name: mindName({ ...existing, title: after }) || t("mind.untitled"),
      }),
    name: (t) => t("undo.name.rename"),
    undo: async () => {
      control.undone = true;
      control.stopOverlay();
      const overlay = () => setMindTitle(host, id, before());
      overlay();
      await withOverlay(overlay, async () => {
        if (!(await control.settled)) {
          useUndo.getState().withdraw(step);
          return;
        }
        try {
          await core.renameMind(id, before());
        } catch (error) {
          setMindTitle(host, id, after);
          throw error;
        }
      });
      reapplyPendingOverlays();
    },
    redo: async () => {
      const overlay = () => setMindTitle(host, id, after);
      overlay();
      try {
        await withOverlay(overlay, () => core.renameMind(id, after));
      } catch (error) {
        setMindTitle(host, id, before());
        reapplyPendingOverlays();
        throw error;
      }
    },
  };
  control.onRefused = () => useUndo.getState().withdraw(step);

  const result = await mutate({
    place,
    control,
    apply: () => {
      setMindTitle(host, id, trimmed);
      useUndo.getState().push(step);
    },
    overlay: () => setMindTitle(host, id, trimmed),
    revert: () => setMindTitle(host, id, before()),
    call: () => core.renameMind(id, title),
    problem: (error) => mutationProblem(place, error, () => optimisticRenameMind(host, id, title)),
  });
  if (result.ok) after = result.value.title;
}

export interface ReplaceFolderStep {
  previous: Undoable;
  replacement: Undoable;
  onApply(): void;
  onRevert(): void;
}

/** Optimistically renames a Folder; Undo/Redo apply at once too. */
export async function optimisticRenameFolder(
  host: LibraryMutationHost,
  folderId: string,
  name: string,
  replaceStep?: ReplaceFolderStep,
): Promise<void> {
  const folder = host.get().library?.groups.find((group) => group.id === folderId);
  const trimmed = name.trim();
  if (!folder || !trimmed || trimmed === folder.name) return;
  const input: LibraryGroupInput = { name: trimmed, description: folder.description };
  const place = activeActionPlace("library");
  const control = createMutationControl();
  const before = startOf(`folder.name:${folderId}`, folder.name, control);

  const renameStep: Undoable = {
    said: (t) => t("object.renamed", { name: trimmed }),
    name: (t) => t("undo.name.rename"),
    undo: async () => {
      control.undone = true;
      control.stopOverlay();
      const overlay = () => setFolderName(host, folderId, before());
      overlay();
      await withOverlay(overlay, async () => {
        if (!(await control.settled)) {
          useUndo.getState().withdraw(renameStep);
          return;
        }
        try {
          await core.updateLibraryGroup(folderId, {
            name: before(),
            description: folder.description,
          });
          await host.get().refreshLibrary();
        } catch (error) {
          setFolderName(host, folderId, trimmed);
          throw error;
        }
      });
      reapplyPendingOverlays();
    },
    redo: async () => {
      const overlay = () => setFolderName(host, folderId, trimmed);
      overlay();
      try {
        await withOverlay(overlay, async () => {
          await core.updateLibraryGroup(folderId, input);
          await host.get().refreshLibrary();
        });
      } catch (error) {
        setFolderName(host, folderId, before());
        reapplyPendingOverlays();
        throw error;
      }
    },
  };

  // Its Undo takes the new Folder away: the core has it named, or refused the name, by then.
  const named = replaceStep && {
    ...replaceStep.replacement,
    undo: async () => {
      control.undone = true;
      await control.settled;
      await replaceStep.replacement.undo();
    },
  };
  control.onRefused = () => {
    if (replaceStep && named) {
      if (control.undone) return;
      useUndo.getState().withdraw(named);
      useUndo.getState().push(replaceStep.previous);
      replaceStep.onRevert();
    } else {
      useUndo.getState().withdraw(renameStep);
    }
  };

  const dropped = host.invalidateLibraryRefresh();
  const result = await mutate({
    place,
    control,
    apply: () => {
      setFolderName(host, folderId, trimmed);
      if (replaceStep && named) {
        replaceStep.onApply();
        useUndo.getState().withdraw(replaceStep.previous);
        useUndo.getState().push(named);
      } else {
        useUndo.getState().push(renameStep);
      }
    },
    overlay: () => setFolderName(host, folderId, trimmed),
    revert: () => setFolderName(host, folderId, before()),
    call: () => core.updateLibraryGroup(folderId, input),
    problem: (error) =>
      mutationProblem(place, error, () => optimisticRenameFolder(host, folderId, name)),
  });
  if (result.ok && dropped) void host.get().refreshLibrary().catch(host.get().reportError);
}
