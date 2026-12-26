import type { Translate } from "./objects";
import type { PaletteGroup, PaletteItem } from "./palette";

/** How many of a group show until the User asks for all of them. */
const SHOWN = 5;

/** How many matches the core is asked for in each kind of text. */
export const MOST_FOUND = 100;

export const isFull = (found: { items: readonly unknown[] } | null) =>
  found?.items.length === MOST_FOUND;

export const fullGroups = (
  notes: { items: readonly unknown[] } | null,
  passages: { items: readonly unknown[] } | null,
  annotations: { items: readonly unknown[] } | null,
): string[] => [
  ...(isFull(notes) ? ["notes"] : []),
  ...(isFull(passages) ? ["meetingText", "documentText"] : []),
  ...(isFull(annotations) ? ["annotations"] : []),
];

/** The row that shows the rest of its group, where the list is, from the one `next`. */
export interface MoreItem {
  kind: "more";
  key: string;
  groupId: string;
  next: string | null;
  name: string;
  meta: "";
}

const CUT_ALREADY: ReadonlySet<string> = new Set(["actions", "recent"]);

/**
 * The groups as listed: the first few of each and a row that shows the rest there, except in the
 * groups in `whole`. A group with one more than the few shows it in place of that row. There may be
 * more matches than those found for the groups in `full`.
 */
export function shortened(
  groups: readonly PaletteGroup[],
  whole: ReadonlySet<string>,
  t: Translate,
  full: readonly string[] = [],
): PaletteGroup[] {
  return groups.map((group) => {
    const { id, items } = group;
    if (CUT_ALREADY.has(id) || whole.has(id) || items.length <= SHOWN + 1) return group;
    const more: MoreItem = {
      kind: "more",
      key: `more:${id}`,
      groupId: id,
      next: items[SHOWN]?.key ?? null,
      name: t(full.includes(id) ? "palette.showFirst" : "palette.showAll", {
        count: String(items.length),
      }),
      meta: "",
    };
    return { ...group, items: [...items.slice(0, SHOWN), more] };
  });
}

/** Whether Enter opens this item in a preview tab that the next Document replaces. */
export function opensInPreview(item: PaletteItem | undefined): boolean {
  if (!item) return false;
  return (
    (item.kind === "object" && item.ref.kind === "document") ||
    (item.kind === "passage" && item.mindId === null) ||
    item.kind === "annotation"
  );
}
