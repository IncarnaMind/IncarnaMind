import { create } from "zustand";
import { ALL_SORTS, type AllFilter, type AllKind, type AllSort } from "./allItems";

const KEY = "incarnamind.all";

type Shown = "grid" | "list";

interface Saved {
  shown: Shown;
  sort: AllSort;
}

function read(): Saved {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Saved> | null;
    return {
      shown: saved?.shown === "list" ? "list" : "grid",
      sort: ALL_SORTS.find((each) => each === saved?.sort) ?? "opened",
    };
  } catch {
    return { shown: "grid", sort: "opened" };
  }
}

function save(saved: Saved): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(saved));
  } catch {
    // Not remembered, then: All opens as a grid sorted by last opened.
  }
}

interface AllView extends Saved {
  filter: AllFilter;
  search: string;
  folderIds: ReadonlySet<string>;
  kinds: ReadonlySet<AllKind>;
  tagIds: ReadonlySet<string>;
  /** Recently deleted's rows, shown under its line at the foot. */
  deletedOpen: boolean;
  /** Asks the search field for the focus: `/`, or ⌘K's Search All. */
  searchAsked: number;
  setShown(shown: Shown): void;
  setSort(sort: AllSort): void;
  toggleFolder(folderId: string): void;
  toggleKind(kind: AllKind): void;
  toggleTag(tagId: string): void;
  setTags(tagIds: Iterable<string>): void;
  clearFilters(): void;
}

const NONE = new Set<never>();

const toggled = <T>(set: ReadonlySet<T>, value: T): ReadonlySet<T> => {
  const next = new Set(set);
  if (!next.delete(value)) next.add(value);
  return next;
};

/** What All shows, for this window: the grid or list and the order are remembered on this computer. */
export const useAllView = create<AllView>()((set, get) => ({
  ...read(),
  filter: "all",
  search: "",
  folderIds: NONE,
  kinds: NONE,
  tagIds: NONE,
  deletedOpen: false,
  searchAsked: 0,
  setShown: (shown) => {
    set({ shown });
    save({ shown, sort: get().sort });
  },
  setSort: (sort) => {
    set({ sort });
    save({ shown: get().shown, sort });
  },
  toggleFolder: (folderId) => set({ folderIds: toggled(get().folderIds, folderId) }),
  toggleKind: (kind) => set({ kinds: toggled(get().kinds, kind) }),
  toggleTag: (tagId) => set({ tagIds: toggled(get().tagIds, tagId) }),
  setTags: (tagIds) => set({ tagIds: new Set(tagIds) }),
  clearFilters: () => set({ folderIds: NONE, kinds: NONE, tagIds: NONE }),
}));

/** All, showing one Folder (a Folder's Open, Home's Folder cards) or everything (null). */
export function showAllOf(folderId: string | null): void {
  useAllView.setState({
    filter: "all",
    search: "",
    folderIds: folderId === null ? NONE : new Set([folderId]),
    kinds: NONE,
    tagIds: NONE,
  });
}

/** All, showing only the Documents with this Tag: the Tags window's count, whose number is what shows. */
export function showTagged(tagId: string): void {
  useAllView.setState({
    filter: "all",
    search: "",
    folderIds: NONE,
    kinds: NONE,
    tagIds: new Set([tagId]),
  });
}

/** The one Folder All is filtered to, if it is filtered to exactly one. */
export const onlyFolderOf = (view: Pick<AllView, "folderIds">): string | null =>
  view.folderIds.size === 1 ? ([...view.folderIds][0] ?? null) : null;
