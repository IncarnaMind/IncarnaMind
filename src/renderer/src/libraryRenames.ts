/**
 * Optimistic Library rename mutations built on `mutate` (#231): Document, Mind, and Folder
 * renames update the store immediately, coordinate with Undo/Redo, and roll back with an
 * in-place problem line when the core refuses.
 */
import type { Document } from "../../core/api";
import { displayName } from "../../shared/documentNames";
import { mindName } from "../../shared/naming";
import { core } from "./core";
import { sameDocument } from "./documentUpdates";
import {
  activeActionPlace,
  createMutationControl,
  mutate,
  mutationProblem,
  reapplyPendingOverlays,
  startOf,
} from "./mutate";
import { changeStep } from "./mutationSteps";
import type { AppState } from "./store";
import { type Undoable, useUndo } from "./undo";

export interface LibraryMutationHost {
  get(): AppState;
  set(partial: Partial<AppState> | ((state: AppState) => Partial<AppState>)): void;
  flushDocumentUpdates(): void;
  invalidateLibraryRefresh(): boolean;
  refuseIfDeleted(folderIds: readonly string[], names: ReadonlyMap<string, string>): void;
}

const upsertDoc = (documents: Document[], item: Document) => {
  const existing = documents.find((each) => each.id === item.id);
  if (!existing) return [item, ...documents];
  if (sameDocument(existing, item)) return documents;
  return documents.map((each) => (each.id === item.id ? item : each));
};

const setDocName = (host: LibraryMutationHost, id: string, name: string) =>
  host.set((state) => {
    if (!state.documents.some((each) => each.id === id && each.name !== name)) return state;
    return {
      documents: state.documents.map((each) => (each.id === id ? { ...each, name } : each)),
    };
  });

const setMindTitle = (host: LibraryMutationHost, id: string, title: string) =>
  host.set((state) => {
    if (!state.minds.some((each) => each.id === id && each.title !== title)) return state;
    return {
      minds: state.minds.map((each) => (each.id === id ? { ...each, title } : each)),
    };
  });

const setFolderName = (host: LibraryMutationHost, id: string, name: string) =>
  host.set((state) => {
    if (!state.library?.groups.some((each) => each.id === id && each.name !== name)) return state;
    return {
      library: {
        ...state.library,
        groups: state.library.groups.map((each) => (each.id === id ? { ...each, name } : each)),
      },
    };
  });

/** Optimistically renames a Document; Undo/Redo apply at once too. */
export async function optimisticRenameDocument(
  host: LibraryMutationHost,
  id: string,
  name: string,
): Promise<boolean> {
  const shown = host.get().documents.find((each) => each.id === id)?.name;
  const trimmed = name.trim();
  if (shown === undefined || shown === trimmed) return true;
  const place = activeActionPlace("library");
  const control = createMutationControl();
  const before = startOf(`document.name:${id}`, shown, control);

  let after = trimmed;
  const showAfter = () => {
    host.flushDocumentUpdates();
    setDocName(host, id, after);
  };
  const showBefore = () => setDocName(host, id, before());
  const landed = (document: Document) => {
    host.flushDocumentUpdates();
    let changed = false;
    host.set((state) => {
      const next = upsertDoc(state.documents, document);
      if (next === state.documents) return state;
      changed = true;
      return { documents: next };
    });
    if (changed) reapplyPendingOverlays("documents");
  };
  const step = changeStep(control, {
    said: (t) => t("object.renamed", { name: displayName({ name: after }) }),
    name: (t) => t("undo.name.rename"),
    showBefore,
    showAfter,
    sendBefore: async () => landed(await core.renameDocument(id, before())),
    sendAfter: async () => landed(await core.renameDocument(id, after)),
    overlayScopes: ["documents"],
  });

  const result = await mutate({
    place,
    control,
    apply: () => {
      showAfter();
      useUndo.getState().push(step);
    },
    overlay: showAfter,
    overlayScopes: ["documents"],
    revert: showBefore,
    call: () => core.renameDocument(id, name),
    problem: (error) =>
      mutationProblem(place, error, () => optimisticRenameDocument(host, id, name)),
  });
  if (result.ok) {
    after = result.value.name;
    if (!control.undone) landed(result.value);
  }
  return result.ok;
}

/** Optimistically renames a Mind; Undo/Redo apply at once too. */
export async function optimisticRenameMind(
  host: LibraryMutationHost,
  id: string,
  title: string,
): Promise<boolean> {
  const existing = host.get().minds.find((each) => each.id === id);
  if (!existing) return true;
  const trimmed = title.trim();
  if (existing.title === trimmed) return true;
  const place = activeActionPlace("library");
  const control = createMutationControl();
  const before = startOf(`mind.title:${id}`, existing.title, control);
  let after = trimmed;

  const showBefore = () => setMindTitle(host, id, before());
  const showAfter = () => setMindTitle(host, id, after);
  const step = changeStep(control, {
    said: (t) =>
      t("object.renamed", {
        name: mindName({ ...existing, title: after }) || t("mind.untitled"),
      }),
    name: (t) => t("undo.name.rename"),
    showBefore,
    showAfter,
    sendBefore: () => core.renameMind(id, before()),
    sendAfter: () => core.renameMind(id, after),
    overlayScopes: ["minds"],
  });

  const result = await mutate({
    place,
    control,
    apply: () => {
      showAfter();
      useUndo.getState().push(step);
    },
    overlay: showAfter,
    overlayScopes: ["minds"],
    revert: showBefore,
    call: () => core.renameMind(id, title),
    problem: (error) => mutationProblem(place, error, () => optimisticRenameMind(host, id, title)),
  });
  if (result.ok) after = result.value.title;
  return result.ok;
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
): Promise<boolean> {
  const folder = host.get().library?.groups.find((group) => group.id === folderId);
  const trimmed = name.trim();
  if (!folder || !trimmed || trimmed === folder.name) return true;
  const place = activeActionPlace("library");
  const control = createMutationControl();
  const before = startOf(`folder.name:${folderId}`, folder.name, control);

  const showBefore = () => setFolderName(host, folderId, before());
  const showAfter = () => setFolderName(host, folderId, trimmed);
  const send = async (to: string) => {
    await core.updateLibraryGroup(folderId, { name: to, description: folder.description });
    await host.get().refreshLibrary();
  };
  const renameStep = changeStep(control, {
    said: (t) => t("object.renamed", { name: trimmed }),
    name: (t) => t("undo.name.rename"),
    showBefore,
    showAfter,
    sendBefore: () => send(before()),
    sendAfter: () => send(trimmed),
    overlayScopes: ["library"],
  });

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
      showAfter();
      if (replaceStep && named) {
        replaceStep.onApply();
        useUndo.getState().withdraw(replaceStep.previous);
        useUndo.getState().push(named);
      } else {
        useUndo.getState().push(renameStep);
      }
    },
    overlay: showAfter,
    overlayScopes: ["library"],
    revert: showBefore,
    call: () =>
      core.updateLibraryGroup(folderId, { name: trimmed, description: folder.description }),
    problem: (error) =>
      mutationProblem(place, error, () => optimisticRenameFolder(host, folderId, name)),
  });
  if (result.ok && dropped) void host.get().refreshLibrary().catch(host.get().reportError);
  return result.ok;
}
