import { create } from "zustand";
import { currentTabOf, sameTabItem } from "./layoutSlice";
import { useAppStore } from "./store";
import { useUndo } from "./undo";

/** The files added since something was last opened: what the empty page speaks about (#4956). */
export const useJustAdded = create<{ ids: ReadonlySet<string> }>(() => ({ ids: new Set() }));

useUndo.subscribe(({ line }, before) => {
  const added = line === before.line ? undefined : line?.change?.addedDocuments;
  if (added) useJustAdded.setState(({ ids }) => ({ ids: new Set([...ids, ...added]) }));
});

useAppStore.subscribe(({ layout }, before) => {
  if (layout === before.layout || useJustAdded.getState().ids.size === 0) return;
  const front = currentTabOf(layout);
  const wasOpen = before.layout?.groups.some((group) =>
    group.tabs.some((tab) => sameTabItem(tab.item, front?.item ?? null)),
  );
  if (front && !wasOpen) useJustAdded.setState({ ids: new Set() });
});
