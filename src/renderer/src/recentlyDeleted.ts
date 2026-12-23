import { create } from "zustand";
import type { DeletedItem, LibrarySnapshot, RestoreResult } from "../../core/api";
import { expiredKey } from "./changes";
import { core } from "./core";
import { logCaught } from "./errorLog";
import { folderPathLabel } from "./folders";
import { languageNow, translateNow as t } from "./i18n";
import type { Words, WordsInLine } from "./lineNames";
import { formatCount } from "./linkedFolders";
import {
  createMutationControl,
  mutate,
  mutationProblem,
  onReadAgain,
  reapplyPendingOverlays,
  withOverlay,
} from "./mutate";
import { useAppStore } from "./store";
import { sayWhileSlow, type Undoable, useUndo } from "./undo";
import { dropUnsentOfGoneNotes } from "./unsentWords";
import { wallLines } from "./walls";

/**
 * Recently deleted (CONTEXT.md) as the Library shows it: what the core lists,
 * newest first, read again whenever something may have changed it. Restoring
 * is one change on the undo stack, taken back by deleting again; deleting
 * permanently can't be taken back, and is asked about first.
 */
interface DeletedState {
  /** Null until first read. */
  items: readonly DeletedItem[] | null;
  refresh(): Promise<void>;
}

let reads = 0;

export const useDeleted = create<DeletedState>()((set) => ({
  items: null,
  async refresh() {
    const ticket = ++reads;
    // A Tag an earlier version deleted has nowhere to come back to: it isn't listed.
    const items = (await core.listDeleted()).filter((item) => item.kind !== "tag");
    if (ticket === reads) {
      set({ items });
      reapplyPendingOverlays();
    }
  },
}));

const refresh = () => useDeleted.getState().refresh();

onReadAgain(async () => {
  if (useDeleted.getState().items !== null) await refresh();
});

/** A name as the Library shows it: a Mind or conversation may have none yet. */
export function deletedName(item: Pick<DeletedItem, "kind" | "name">): string {
  if (item.name !== "") return item.name;
  if (item.kind === "mind") return t("mind.untitled");
  if (item.kind === "conversation") return t("conversation.untitled");
  if (item.kind === "canvas") return t("canvas.untitled");
  return "";
}

const refsOf = (items: readonly DeletedItem[]) => items.map(({ kind, id }) => ({ kind, id }));

/** Deletes again what a restore brought back, at the time each was deleted before it. */
async function deleteAgain(items: readonly DeletedItem[]): Promise<void> {
  await core.deleteAgain(items.map(({ kind, id, deletedAt }) => ({ kind, id, deletedAt })));
}

/**
 * What the undo line says a restore did: where one item went back to, if it was in a Folder still
 * there, and when a Meeting came back without its audio, and why (#1253), as `audio` says.
 */
function restoredMessage(items: readonly DeletedItem[], audio: () => RestoreResult): WordsInLine {
  const without = () => {
    const { audioLost, audioExpired } = audio();
    return audioLost.length > 0 ? "lost" : audioExpired.length > 0 ? "expired" : null;
  };
  const expiredOf = () => audio().audioExpired[0];
  const [only] = items;
  if (!only || items.length > 1) {
    return (t) => {
      const count = formatCount(items.length, languageNow());
      const why = without();
      return t(
        why === "lost"
          ? "meetings.audio.someNotRestored"
          : why === "expired"
            ? "meetings.audio.someExpired"
            : "object.restored.count",
        { count },
      );
    };
  }
  const folder = useAppStore.getState().library?.groups.find((group) => group.id === only.groupId);
  return (t) => {
    const name = deletedName(only);
    const why = without();
    if (why === "lost") return t("meetings.audio.notRestored", { name });
    const expired = expiredOf();
    if (expired) return t(expiredKey(expired), { name });
    return folder
      ? t("object.restoredTo", { name, folder: folder.name })
      : t("object.restored", { name });
  };
}

/** The walled Folder `id` is behind, by the path Move to… shows, reading Recently deleted too. */
function wallIn(library: LibrarySnapshot | null | undefined, id: string): string | null {
  if (!library) return null;
  const folders = [...library.groups, ...library.deletedGroups];
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const seen = new Set<string>();
  let at: string | null = id;
  let wall: string | null = null;
  while (at !== null && !seen.has(at)) {
    seen.add(at);
    const folder = byId.get(at);
    if (!folder) return null;
    if (folder.keepInside) {
      wall = folder.id;
      break;
    }
    at = folder.parentId;
  }
  // A Folder that keeps its own work inside it is still behind itself at the top level: nothing left.
  return wall === null || wall === id ? null : folderPathLabel(folders, wall);
}

/** Puts each back where it was at once, and says so; Undo deletes them again. */
export async function restoreItems(items: readonly DeletedItem[]): Promise<void> {
  if (items.length === 0) return;
  const before = useDeleted.getState().items ?? [];
  const restoringIds = new Set(items.map((item) => item.id));
  const at = new Map(before.map((each, index) => [each.id, index]));
  const placeOf = (item: DeletedItem) => at.get(item.id) ?? before.length;
  const takeOut = () =>
    useDeleted.setState((state) => ({
      items: state.items ? state.items.filter((each) => !restoringIds.has(each.id)) : state.items,
    }));
  const putBack = () =>
    useDeleted.setState((state) => {
      if (!state.items) return state;
      const here = new Set(state.items.map((each) => each.id));
      const back = [...state.items, ...items.filter((each) => !here.has(each.id))];
      return { items: back.sort((a, b) => placeOf(a) - placeOf(b)) };
    });

  // A Folder restored to the top level, its parent still in Recently deleted, may leave a wall.
  const wallsBefore = new Map(
    items.flatMap((item) =>
      item.kind === "folder"
        ? [[item.id, wallIn(useAppStore.getState().library, item.id)] as const]
        : [],
    ),
  );
  const leftWalls = (result: RestoreResult) => [
    ...new Set(
      (result.toTopLevel ?? []).flatMap((id) => {
        const wall = wallsBefore.get(id);
        return wall ? [wall] : [];
      }),
    ),
  ];
  const count = () => formatCount(items.length, languageNow());
  const slow = (said: Words, work: () => Promise<void>) =>
    items.length > 1 ? sayWhileSlow(said, work) : work();
  let audio: RestoreResult = { audioLost: [], audioExpired: [] };
  const restore = () =>
    slow(
      (t) => t("object.restoring.count", { count: count() }),
      async () => {
        audio = await core.restore(refsOf(items));
        await refresh();
      },
    );

  const control = createMutationControl();
  const step: Undoable = {
    said: (t, cut) => {
      const message = restoredMessage(items, () => audio)(t, cut);
      const suffix = wallLines(t, null, leftWalls(audio));
      return suffix ? `${message}${t("text.sentenceBreak")}${suffix}` : message;
    },
    name: (t) => t("undo.name.restore"),
    undo: async () => {
      control.undone = true;
      control.stopOverlay();
      putBack();
      await withOverlay(putBack, async () => {
        if (!(await control.settled)) {
          useUndo.getState().withdraw(step);
          return;
        }
        try {
          await slow(
            (t) => t("object.deleting.count", { count: count() }),
            async () => {
              await deleteAgain(items);
              await refresh();
            },
          );
        } catch (error) {
          takeOut();
          throw error;
        }
      });
      reapplyPendingOverlays();
    },
    redo: async () => {
      takeOut();
      try {
        await withOverlay(takeOut, restore);
      } catch (error) {
        putBack();
        reapplyPendingOverlays();
        throw error;
      }
    },
  };
  control.onRefused = () => useUndo.getState().withdraw(step);

  await mutate({
    place: "deleted",
    control,
    apply: () => {
      takeOut();
      useUndo.getState().push(step);
    },
    overlay: takeOut,
    revert: putBack,
    call: restore,
    problem: (error) => mutationProblem("deleted", error, () => restoreItems(items)),
  });
}

/** Drops what each holds for good: they can't be restored afterwards. */
export async function deleteItemsPermanently(items: readonly DeletedItem[]): Promise<void> {
  if (items.length === 0) return;
  try {
    await core.deletePermanently(refsOf(items));
  } finally {
    // Gone even when a file of theirs couldn't be removed yet, which the problem then says.
    await refresh();
    await dropUnsentOfGoneNotes().catch(logCaught);
  }
}

/** The events and changes that may add to or take from the list. */
export function watchDeleted(onChange: () => void): () => void {
  const stops = [
    core.on("minds.changed", onChange),
    core.on("conversations.changed", onChange),
    core.on("library.changed", onChange),
    core.on("documents.removed", onChange),
    // A Document's restore is told only as its status, as every step of reading one is.
    core.on("document.status", ({ id }) => {
      if (useDeleted.getState().items?.some((item) => item.id === id)) onChange();
    }),
    core.on("canvases.changed", onChange),
    useUndo.subscribe((state, before) => {
      if (state.line !== before.line) onChange();
    }),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}
