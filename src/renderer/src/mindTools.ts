import { create } from "zustand";
import { frontTabOfMind, groupsMerged } from "./layoutSlice";
import { useAppStore } from "./store";

/**
 * Which Mind shows its find bar, and in which of the tabs that show it (none: in each).
 * Commands set it; the Mind's editor draws it.
 * `findRequests` counts the ⌘F and ⌥⌘F presses, so a press on an open bar
 * puts the cursor back in its field; `findReplace` says whether the bar shows
 * Replace too.
 */
interface MindTools {
  findMindId: string | null;
  findTabId: string | null;
  findRequests: number;
  findReplace: boolean;
  showFind(mindId: string, options?: { replace?: boolean }): void;
  hideFind(): void;
}

export const useMindTools = create<MindTools>((set) => ({
  findMindId: null,
  findTabId: null,
  findRequests: 0,
  findReplace: false,
  showFind: (mindId, options) =>
    set((state) => ({
      findMindId: mindId,
      findTabId: frontTabOfMind(useAppStore.getState().layout, mindId, groupsMerged())?.id ?? null,
      findRequests: state.findRequests + 1,
      findReplace: options?.replace === true,
    })),
  hideFind: () => set({ findMindId: null, findTabId: null }),
}));
