import { create } from "zustand";
import { type DrawnItem, sameItem } from "../../shared/drawnItem";
import { files } from "./core";
import { logCaught } from "./errorLog";

/** What stopped the window the last time a tab drew it; null until the main process has said. */
export const useStoppedItems = create<{ items: readonly DrawnItem[] | null }>(() => ({
  items: null,
}));

export function readStoppedItems(): void {
  files.stoppedItems().then(
    (items) => useStoppedItems.setState({ items }),
    (error: unknown) => {
      logCaught(error);
      useStoppedItems.setState({ items: [] });
    },
  );
}

/** The User opens it all the same. */
export const openStopped = (item: DrawnItem): void =>
  useStoppedItems.setState(({ items }) => ({
    items: (items ?? []).filter((each) => !sameItem(each, item)),
  }));
