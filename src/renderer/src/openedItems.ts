import { create } from "zustand";
import type { TabItem } from "../../core/api";
import { currentTabOf } from "./layoutSlice";
import { useAppStore } from "./store";

const KEY = "incarnamind.opened";
/** Enough for every item a large Library opens; the oldest are forgotten first. */
const MOST = 5000;

/** The key All gives an item, as the selection does: `mind:…`, `document:…`, `canvas:…`. */
export function openedKeyOf(item: TabItem | undefined): string | null {
  if (item?.kind === "mind") return `mind:${item.mindId}`;
  if (item?.kind === "document") return `document:${item.documentId}`;
  if (item?.kind === "canvas") return `canvas:${item.canvasId}`;
  return null;
}

function read(): ReadonlyMap<string, string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return new Map();
    return new Map(
      Object.entries(saved).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  } catch {
    return new Map();
  }
}

function save(opened: ReadonlyMap<string, string>): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(opened)));
  } catch {
    // Not remembered, then: All sorts what it can't place by when each item changed.
  }
}

/** When each item was last shown in this window's front tab, on this computer (ISO 8601). */
export const useOpened = create<{ opened: ReadonlyMap<string, string> }>()(() => ({
  opened: read(),
}));

export function noteOpened(key: string, at: string): void {
  const next = new Map(useOpened.getState().opened);
  next.delete(key);
  next.set(key, at);
  while (next.size > MOST) {
    const [oldest] = next.keys();
    if (oldest === undefined) break;
    next.delete(oldest);
  }
  useOpened.setState({ opened: next });
  save(next);
}

let last: string | null = null;
useAppStore.subscribe((state) => {
  const key = openedKeyOf(currentTabOf(state.layout)?.item);
  if (key === null || key === last) {
    last = key;
    return;
  }
  last = key;
  noteOpened(key, new Date().toISOString());
});
