import { create } from "zustand";
import { isListedMind } from "../../shared/listedMinds";
import { isInsideFolder } from "./folders";
import type { ObjectRef } from "./objects";
import { exampleMindIds, useAppStore } from "./store";

interface NotesToExport {
  mindIds: readonly string[];
  /** The Folder they are all in, when it is what is exported. */
  folderId: string | null;
}

/** The Notes the window for exporting several asks about; null while it is closed. */
export const useNotesExport = create<{
  asked: NotesToExport | null;
  open(mindIds: readonly string[], folderId?: string | null): void;
  close(): void;
}>()((set) => ({
  asked: null,
  open: (mindIds, folderId = null) => set({ asked: { mindIds, folderId } }),
  close: () => set({ asked: null }),
}));

/** The Notes among `refs`, and those in its Folders and the Folders inside them. */
export function notesOf(refs: readonly ObjectRef[]): string[] {
  const { minds, library } = useAppStore.getState();
  const groups = library?.groups ?? [];
  const chosen = new Set(refs.flatMap((ref) => (ref.kind === "mind" ? [ref.id] : [])));
  const roots = refs.flatMap((ref) => (ref.kind === "folder" ? [ref.id] : []));
  const isIn = (folderId: string) =>
    roots.some((root) => root === folderId || isInsideFolder(groups, folderId, root));
  return minds
    .filter(
      (mind) =>
        isListedMind(mind) &&
        (chosen.has(mind.id) || (mind.folderId !== null && isIn(mind.folderId))),
    )
    .map((mind) => mind.id);
}

/** Every Note of the User's: the examples aren't theirs. */
export function allNotes(): string[] {
  const state = useAppStore.getState();
  const examples = new Set(exampleMindIds(state));
  return state.minds
    .filter((mind) => isListedMind(mind) && !examples.has(mind.id))
    .map((mind) => mind.id);
}
