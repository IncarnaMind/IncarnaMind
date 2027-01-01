/**
 * Where the User was in each open tab, kept through a restart in the window's own store: ids and
 * places only, never words. A tab that closes, or shows something else, takes its place with it.
 */
import { WINDOW_ID } from "./layoutSlice";
import { useAppStore } from "./store";
import { storedIn } from "./storedInWindow";

const KEY = `incarnamind.tabPlaces.${WINDOW_ID}`;

interface KeptPlace {
  /** What the tab showed: a place in one Note or Document means nothing in another. */
  of: string;
  place: unknown;
}

const stored = storedIn(() => localStorage);
let places: Map<string, KeptPlace> | null = null;

function read(): Map<string, KeptPlace> {
  const kept = stored.read(KEY);
  const isPlace = (value: unknown): value is KeptPlace =>
    typeof value === "object" && value !== null && "of" in value && "place" in value;
  return new Map(
    Object.entries(typeof kept === "object" && kept !== null ? kept : {}).filter(
      (entry): entry is [string, KeptPlace] => isPlace(entry[1]),
    ),
  );
}

function all(): Map<string, KeptPlace> {
  if (places) return places;
  places = read();
  useAppStore.subscribe(({ layout }, before) => {
    if (layout && layout !== before.layout) dropClosed();
  });
  return places;
}

const save = () => stored.write(KEY, places?.size ? Object.fromEntries(places) : null);

function dropClosed(): void {
  const { layout } = useAppStore.getState();
  if (!layout || !places) return;
  const open = new Set(layout.groups.flatMap(({ tabs }) => tabs.map(({ id }) => id)));
  const closed = [...places.keys()].filter((id) => !open.has(id));
  if (closed.length === 0) return;
  for (const id of closed) places.delete(id);
  save();
}

export function keepTabPlace(tabId: string, of: string, place: unknown): void {
  all().set(tabId, { of, place });
  save();
}

/** The place kept for a tab that shows `of`; null for none. */
export function keptTabPlace(tabId: string, of: string): unknown {
  const kept = all().get(tabId);
  return kept?.of === of ? kept.place : null;
}

/** Runs `remember` once what calls `soon` has been still for a moment, so a scroll writes its end only. */
export function onceStill(remember: () => void): { soon: () => void; stop: () => void } {
  let timer = 0;
  const stop = () => window.clearTimeout(timer);
  return {
    soon: () => {
      stop();
      timer = window.setTimeout(remember, 250);
    },
    stop,
  };
}
