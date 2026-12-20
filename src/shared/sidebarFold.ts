import type { LayoutChange, TabItem, WindowLayout } from "../core/api";
import { findOpenTab, oneTabEach } from "./layoutReveal";

const MAX_TAB_GROUPS = 3;

interface SimTab {
  id: string;
  item: TabItem;
  pinned: boolean;
}

interface SimGroup {
  id: string;
  tabs: SimTab[];
  activeTabId: string | null;
}

/**
 * Whether `layout` shows a Document viewer and a Note side-by-side (DESIGN.md, D76).
 * Always false when groups are merged into one strip.
 */
export function isViewerBesideNote(layout: Pick<WindowLayout, "groups">, merged: boolean): boolean {
  if (merged || layout.groups.length < 2) return false;
  let hasViewer = false;
  let hasMind = false;
  for (const group of layout.groups) {
    const active = group.tabs.find((tab) => tab.id === group.activeTabId);
    if (active?.item.kind === "document") hasViewer = true;
    else if (active?.item.kind === "mind") hasMind = true;
  }
  return hasViewer && hasMind;
}

function activeOf(group: SimGroup): SimTab | undefined {
  return group.tabs.find((tab) => tab.id === group.activeTabId);
}

function hasViewerAndMind(groups: readonly SimGroup[]): boolean {
  if (groups.length < 2) return false;
  let hasViewer = false;
  let hasMind = false;
  for (const group of groups) {
    const active = activeOf(group);
    if (active?.item.kind === "document") hasViewer = true;
    else if (active?.item.kind === "mind") hasMind = true;
  }
  return hasViewer && hasMind;
}

function neighborOrNew(groups: SimGroup[], from: SimGroup, leftFirst: boolean): SimGroup {
  if (from.tabs.length === 0) return from;
  const index = groups.indexOf(from);
  const first = leftFirst ? groups[index - 1] : groups[index + 1];
  if (first) return first;
  if (groups.length < MAX_TAB_GROUPS) {
    const created: SimGroup = { id: "__pending__", tabs: [], activeTabId: null };
    groups.splice(leftFirst ? index : index + 1, 0, created);
    return created;
  }
  return (leftFirst ? groups[index + 1] : groups[index - 1]) ?? from;
}

function removeTab(group: SimGroup, tabId: string): void {
  const index = group.tabs.findIndex((tab) => tab.id === tabId);
  if (index === -1) return;
  group.tabs.splice(index, 1);
  if (group.activeTabId === tabId) {
    group.activeTabId = group.tabs[Math.min(index, group.tabs.length - 1)]?.id ?? null;
  }
}

function tidyEmpty(groups: SimGroup[]): void {
  for (let i = 0; i < groups.length && groups.length > 1; ) {
    if ((groups[i]?.tabs.length ?? 0) > 0) {
      i += 1;
      continue;
    }
    groups.splice(i, 1);
  }
}

/**
 * Predicts whether `change` will leave a Document viewer beside a Note (`viewerBesideNote`, D76)
 * so the renderer can fold or unfold the sidebar in the same frame as the click before
 * `core.changeLayout` resolves. Returns null for changes that do not affect the fold state.
 */
export function predictViewerBesideNote(
  layout: WindowLayout,
  change: LayoutChange,
  merged: boolean,
): boolean | null {
  if (merged) return false;
  const groups: SimGroup[] = layout.groups.map((group) => ({
    id: group.id,
    activeTabId: group.activeTabId,
    tabs: group.tabs.map((tab) => ({ id: tab.id, item: tab.item, pinned: tab.pinned })),
  }));
  const focused = () => groups.find((group) => group.id === layout.focusedGroupId) ?? groups[0];

  switch (change.type) {
    case "open": {
      if (change.behind) return null;
      const where = change.where ?? { in: "place" };
      const from =
        where.in === "side" && where.from !== undefined
          ? groups.find((group) => group.id === where.from)
          : focused();
      if (!from) return null;
      const shown = activeOf(from);
      const found =
        where.in !== "group" || oneTabEach(change.item) ? findOpenTab(layout, change.item) : null;
      const behindMind =
        found !== null &&
        found.group.id === from.id &&
        found.tab.id !== shown?.id &&
        shown?.item.kind === "mind" &&
        (change.item.kind === "document" || change.item.kind === "figures") &&
        (where.in === "side" || where.in === "beside");
      if (found && !behindMind) {
        const target = groups.find((group) => group.id === found.group.id);
        if (target) target.activeTabId = found.tab.id;
        return hasViewerAndMind(groups);
      }
      if (found && behindMind) {
        removeTab(from, found.tab.id);
      }
      const leftFirst = change.item.kind === "document";
      let target: SimGroup | undefined;
      if (where.in === "group") {
        target =
          where.groupId === undefined
            ? focused()
            : groups.find((group) => group.id === where.groupId);
      } else if (where.in === "side") {
        target = neighborOrNew(groups, from, leftFirst);
      } else if (where.in === "beside") {
        target = shown?.item.kind === "document" ? from : neighborOrNew(groups, from, leftFirst);
      } else {
        target = from;
      }
      if (!target) return null;
      const tabId = "__pending_tab__";
      target.tabs.push({ id: tabId, item: change.item, pinned: false });
      target.activeTabId = tabId;
      return hasViewerAndMind(groups);
    }

    case "show": {
      for (const group of groups) {
        if (group.tabs.some((tab) => tab.id === change.tabId)) {
          group.activeTabId = change.tabId;
          return hasViewerAndMind(groups);
        }
      }
      return null;
    }

    case "close": {
      const group = groups.find((each) => each.tabs.some((tab) => tab.id === change.tabId));
      if (!group) return null;
      removeTab(group, change.tabId);
      tidyEmpty(groups);
      return hasViewerAndMind(groups);
    }

    case "closeGroup": {
      const group = groups.find((each) => each.id === change.groupId);
      if (!group) return null;
      group.tabs = [];
      group.activeTabId = null;
      tidyEmpty(groups);
      return hasViewerAndMind(groups);
    }

    case "closeOthers": {
      const group = groups.find((each) => each.tabs.some((tab) => tab.id === change.tabId));
      if (!group) return null;
      group.tabs = group.tabs.filter((tab) => tab.id === change.tabId || tab.pinned);
      group.activeTabId = change.tabId;
      return hasViewerAndMind(groups);
    }

    case "closeToTheRight": {
      const group = groups.find((each) => each.tabs.some((tab) => tab.id === change.tabId));
      if (!group) return null;
      const at = group.tabs.findIndex((tab) => tab.id === change.tabId);
      const removing = group.tabs.slice(at + 1).filter((tab) => !tab.pinned);
      for (const tab of [...removing].reverse()) removeTab(group, tab.id);
      tidyEmpty(groups);
      return hasViewerAndMind(groups);
    }

    default:
      return null;
  }
}
