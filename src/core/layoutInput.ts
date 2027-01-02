/** The smaller parts of a change to a window's layout, as the renderer sent them or as they were saved. */
import type {
  DocumentPlace,
  LayoutGroup,
  LayoutTab,
  LookedPlace,
  OpenWhere,
  TabItem,
  WindowLayout,
} from "./api";
import { InvalidInputError, isRecord } from "./errors";

export const isId = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "" && value.length <= 200;

export function requireId(value: unknown, name: string): string {
  if (!isId(value)) throw new InvalidInputError(`The change needs its ${name}.`);
  return value;
}

export function parseWhere(value: unknown): OpenWhere {
  if (value === undefined) return { in: "place" };
  if (isRecord(value)) {
    if (value.in === "place" || value.in === "beside") return { in: value.in };
    if (value.in === "replace" && isId(value.tabId)) return { in: "replace", tabId: value.tabId };
    if (value.in === "side" && (value.from === undefined || isId(value.from))) {
      return value.from === undefined ? { in: "side" } : { in: "side", from: value.from };
    }
    if (
      value.in === "group" &&
      (value.groupId === undefined || isId(value.groupId)) &&
      (value.before === undefined || value.before === null || isId(value.before))
    ) {
      return {
        in: "group",
        ...(value.groupId !== undefined && { groupId: value.groupId }),
        ...(value.before !== undefined && { before: value.before }),
      };
    }
  }
  throw new InvalidInputError("Open it in place, to the side, beside or in a group.");
}

export function requireGroup(layout: Pick<WindowLayout, "groups">, groupId: string): LayoutGroup {
  const group = layout.groups.find((each) => each.id === groupId);
  if (!group) throw new InvalidInputError("This window has no such group.");
  return group;
}

export function requireTab(
  layout: Pick<WindowLayout, "groups">,
  tabId: string,
): { group: LayoutGroup; tab: LayoutTab } {
  for (const group of layout.groups) {
    const tab = group.tabs.find((each) => each.id === tabId);
    if (tab) return { group, tab };
  }
  throw new InvalidInputError("This window has no such tab.");
}

export const focusedGroup = (
  layout: Pick<WindowLayout, "groups" | "focusedGroupId">,
): LayoutGroup =>
  (layout.groups.find((group) => group.id === layout.focusedGroupId) ??
    layout.groups[0]) as LayoutGroup;

/**
 * Puts a tab in a group at `index`, or after the shown tab. Among the pinned
 * tabs it is pinned; after them it isn't.
 */
export function insert(group: LayoutGroup, tab: LayoutTab, index?: number): void {
  const pinned = group.tabs.filter((each) => each.pinned).length;
  const active = group.tabs.findIndex((each) => each.id === group.activeTabId);
  const wanted = index ?? Math.max(active === -1 ? group.tabs.length : active + 1, pinned);
  const at = Math.max(0, Math.min(wanted, group.tabs.length));
  tab.pinned = at < pinned || (tab.pinned && at === pinned);
  group.tabs.splice(at, 0, tab);
}

/** Takes a tab out of its group; the tab after it (or else before it) is shown if it was. */
export function takeOut(group: LayoutGroup, tab: LayoutTab): number {
  const index = group.tabs.indexOf(tab);
  group.tabs.splice(index, 1);
  if (group.activeTabId === tab.id) {
    group.activeTabId = group.tabs[Math.min(index, group.tabs.length - 1)]?.id ?? null;
  }
  return index;
}

export interface ReplacedTab {
  tab: LayoutTab;
  groupId: string;
  groupIndex: number;
  index: number;
}

/** Replaces `tabId` in place with a fresh tab for `item`, or drops it when `existing` already holds `item`. */
export function replaceTabInLayout(
  layout: Pick<WindowLayout, "groups">,
  tabId: string,
  item: TabItem,
  place: DocumentPlace | undefined,
  existing: { group: LayoutGroup; tab: LayoutTab } | null,
  newId: () => string,
): { group: LayoutGroup; tab: LayoutTab; existed: boolean; replaced?: ReplacedTab } | null {
  for (let groupIndex = 0; groupIndex < layout.groups.length; groupIndex += 1) {
    const group = layout.groups[groupIndex];
    if (!group) continue;
    const at = group.tabs.findIndex((each) => each.id === tabId);
    if (at < 0) continue;
    const oldTab = group.tabs[at];
    if (!oldTab) return null;
    if (existing) {
      if (existing.tab !== oldTab) {
        const index = takeOut(group, oldTab);
        return {
          group: existing.group,
          tab: existing.tab,
          existed: true,
          replaced: { tab: oldTab, groupId: group.id, groupIndex, index },
        };
      }
      return { group: existing.group, tab: existing.tab, existed: true };
    }
    const tab: LayoutTab = {
      id: newId(),
      item,
      preview: false,
      pinned: oldTab.pinned,
      place: place ?? null,
      opened: place ? 1 : 0,
    };
    group.tabs.splice(at, 1, tab);
    return {
      group,
      tab,
      existed: false,
      replaced: { tab: oldTab, groupId: group.id, groupIndex, index: at },
    };
  }
  return null;
}

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** The place of a file's check last gone to; null for anything else. */
export function readLooked(value: unknown): LookedPlace | null {
  if (!isRecord(value) || !isId(value.checkId)) return null;
  const { checkId, rank, at } = value;
  return isCount(rank) && isCount(at) ? { checkId, rank, at } : null;
}

const WINDOW_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function parseWindowId(value: unknown): string {
  if (typeof value !== "string" || !WINDOW_ID.test(value)) {
    throw new InvalidInputError("A window is named by a short ID.");
  }
  return value;
}
