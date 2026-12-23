import type { LayoutChange, TabItem, WindowLayout } from "../core/api";
import { documentOpensOver } from "./documentPlace";
import { findOpenTab, oneTabEach, sameTabItem } from "./layoutReveal";

const MAX_TAB_GROUPS = 3;

interface SimTab {
  id: string;
  item: TabItem;
  pinned: boolean;
  preview: boolean;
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
  for (const group of groups) {
    if (!group.tabs.some((tab) => tab.id === group.activeTabId)) {
      group.activeTabId = group.tabs[0]?.id ?? null;
    }
  }
}

function findTab(groups: SimGroup[], tabId: string): { group: SimGroup; tab: SimTab } | null {
  for (const group of groups) {
    const tab = group.tabs.find((each) => each.id === tabId);
    if (tab) return { group, tab };
  }
  return null;
}

/**
 * Predicts whether `change` will leave a Document viewer beside a Note (`viewerBesideNote`, D76)
 * so the renderer can fold or unfold the sidebar in the same frame as the click before
 * `core.changeLayout` resolves. Returns null when only the core can know (e.g. `reopen`, or a
 * change the core would refuse because a tab/group id or resize vector is invalid).
 */
export function predictViewerBesideNote(
  layout: WindowLayout,
  change: LayoutChange,
  merged: boolean,
): boolean | null {
  const groups: SimGroup[] = layout.groups.map((group) => ({
    id: group.id,
    activeTabId: group.activeTabId,
    tabs: group.tabs.map((tab) => ({
      id: tab.id,
      item: tab.item,
      pinned: tab.pinned,
      preview: tab.preview,
    })),
  }));
  const focused = () => groups.find((group) => group.id === layout.focusedGroupId) ?? groups[0];
  const result = () => {
    tidyEmpty(groups);
    return merged ? false : hasViewerAndMind(groups);
  };

  switch (change.type) {
    case "open": {
      const where = change.where ?? { in: "place" };
      const behind = change.behind === true;
      const preview = change.preview === true && change.item.kind === "document";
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
        if (target && !behind) target.activeTabId = found.tab.id;
        return result();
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
        target = documentOpensOver(shown?.item) ? from : neighborOrNew(groups, from, leftFirst);
      } else {
        target = from;
      }
      if (!target) return null;

      const here = target.tabs.find((tab) => sameTabItem(tab.item, change.item));
      const replaced = preview ? target.tabs.find((tab) => tab.preview) : undefined;
      if (here) {
        if (!behind) target.activeTabId = here.id;
      } else if (found) {
        const moved = from.tabs.find((tab) => tab.id === found.tab.id);
        if (!moved) return null;
        removeTab(from, moved.id);
        if (moved.preview) {
          const displaced = target.tabs.find((tab) => tab.preview);
          if (displaced) removeTab(target, displaced.id);
        }
        target.tabs.push(moved);
        if (!behind || target.activeTabId === null) target.activeTabId = moved.id;
      } else if (replaced) {
        replaced.item = change.item;
        if (!behind) target.activeTabId = replaced.id;
      } else {
        const tabId = "__pending_tab__";
        target.tabs.push({ id: tabId, item: change.item, pinned: false, preview });
        if (!behind || target.activeTabId === null) target.activeTabId = tabId;
      }
      return result();
    }

    case "show": {
      const hit = findTab(groups, change.tabId);
      if (!hit) return null;
      hit.group.activeTabId = hit.tab.id;
      return result();
    }

    case "close": {
      const hit = findTab(groups, change.tabId);
      if (!hit) return null;
      removeTab(hit.group, hit.tab.id);
      return result();
    }

    case "closeGroup": {
      const group = groups.find((each) => each.id === change.groupId);
      if (!group) return null;
      group.tabs = [];
      group.activeTabId = null;
      return result();
    }

    case "closeOthers": {
      const hit = findTab(groups, change.tabId);
      if (!hit) return null;
      hit.group.tabs = hit.group.tabs.filter((tab) => tab.id === change.tabId || tab.pinned);
      hit.group.activeTabId = change.tabId;
      return result();
    }

    case "closeToTheRight": {
      const hit = findTab(groups, change.tabId);
      if (!hit) return null;
      const at = hit.group.tabs.findIndex((tab) => tab.id === change.tabId);
      const removing = hit.group.tabs.slice(at + 1).filter((tab) => !tab.pinned);
      for (const tab of [...removing].reverse()) removeTab(hit.group, tab.id);
      return result();
    }

    case "move": {
      const hit = findTab(groups, change.tabId);
      const to = groups.find((each) => each.id === change.groupId);
      if (!hit || !to) return null;
      removeTab(hit.group, hit.tab.id);
      const twin =
        hit.group === to ? undefined : to.tabs.find((each) => sameTabItem(each.item, hit.tab.item));
      if (twin) {
        to.activeTabId = twin.id;
      } else {
        to.tabs.push(hit.tab);
        to.activeTabId = hit.tab.id;
      }
      return result();
    }

    case "split": {
      if (groups.length >= MAX_TAB_GROUPS) return result();
      const hit = findTab(groups, change.tabId);
      if (!hit) return null;
      const beside =
        change.groupId === undefined
          ? hit.group
          : groups.find((each) => each.id === change.groupId);
      if (!beside) return null;
      const copy = change.copy && !oneTabEach(hit.tab.item);
      if (!copy && hit.group === beside && hit.group.tabs.length === 1) return result();
      const index = groups.indexOf(beside);
      const created: SimGroup = { id: "__pending__", tabs: [], activeTabId: null };
      groups.splice(change.side === "left" ? index : index + 1, 0, created);
      if (!copy) removeTab(hit.group, hit.tab.id);
      const movedId = copy ? "__pending_tab__" : hit.tab.id;
      created.tabs.push({ id: movedId, item: hit.tab.item, pinned: false, preview: false });
      created.activeTabId = movedId;
      return result();
    }

    case "keep":
    case "looked":
    case "pin": {
      return findTab(groups, change.tabId) ? result() : null;
    }

    case "focus": {
      return groups.some((group) => group.id === change.groupId) ? result() : null;
    }

    case "resize": {
      if (
        change.widths.length !== groups.length ||
        !change.widths.every(
          (width) => typeof width === "number" && Number.isFinite(width) && width > 0,
        )
      ) {
        return null;
      }
      return result();
    }

    case "equalize":
    case "assistant":
    case "conversation":
    case "sidebar":
      return result();

    case "reopen":
      return null;
  }
}
