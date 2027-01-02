import { create } from "zustand";
import { currentTabOf, sameTabItem } from "./layoutSlice";
import { useAppStore } from "./store";
import { useUndo } from "./undo";

interface JustAdded {
  /** The files added since something was last opened: what the empty page speaks about (#4956). */
  ids: ReadonlySet<string>;
  /** The same files, kept once something is opened: Home still offers their draft's Check. */
  last: ReadonlySet<string>;
  /** `last` by the add each file came in, the first add first. */
  adds: readonly ReadonlySet<string>[];
}

export const useJustAdded = create<JustAdded>(() => ({
  ids: new Set(),
  last: new Set(),
  adds: [],
}));

export function clearJustAdded(): void {
  if (useJustAdded.getState().ids.size > 0) useJustAdded.setState({ ids: new Set() });
}

useUndo.subscribe(({ line }, before) => {
  const added =
    line === before.line || !line?.change || line.restored ? undefined : line.change.addedDocuments;
  if (!added) return;
  const { ids: earlier, adds } = useJustAdded.getState();
  const ids = new Set([...earlier, ...added]);
  useJustAdded.setState({
    ids,
    last: ids,
    adds: earlier.size === 0 ? [added] : [...adds, added],
  });
});

useAppStore.subscribe?.(({ layout }, before) => {
  if (layout === before.layout || useJustAdded.getState().ids.size === 0) return;
  const front = currentTabOf(layout);
  const wasOpen = before.layout?.groups.some((group) =>
    group.tabs.some((tab) => sameTabItem(tab.item, front?.item ?? null)),
  );
  if (front && !wasOpen) useJustAdded.setState({ ids: new Set() });
});

useAppStore.subscribe?.(({ documents }, before) => {
  const { ids, adds, last } = useJustAdded.getState();
  if (documents === before.documents || last.size === 0) return;
  const removed = before.documents.filter(
    ({ id }) => last.has(id) && !documents.some((document) => document.id === id),
  );
  if (removed.length === 0) return;
  const gone = new Set(removed.map(({ id }) => id));
  const left = (each: ReadonlySet<string>) => new Set([...each].filter((id) => !gone.has(id)));
  useJustAdded.setState({ ids: left(ids), last: left(last), adds: adds.map(left) });
});
