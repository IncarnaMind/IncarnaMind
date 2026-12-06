import type { LayoutGroup, TabItem } from "./api";

/**
 * Leaves out of each group the tabs of what isn't there any more; says whether any went. A group
 * whose shown tab went shows its neighbour, as a close does, not its first tab.
 */
export function pruneTabs(
  groups: readonly LayoutGroup[],
  keep: (item: TabItem) => boolean,
): boolean {
  let removed = false;
  for (const group of groups) {
    const kept = group.tabs.filter((tab) => keep(tab.item));
    if (kept.length === group.tabs.length) continue;
    removed = true;
    const shown = group.tabs.findIndex((tab) => tab.id === group.activeTabId);
    if (shown >= 0 && !kept.some((tab) => tab.id === group.activeTabId)) {
      const keptBefore = group.tabs.slice(0, shown).filter((tab) => keep(tab.item)).length;
      group.activeTabId = kept[Math.min(keptBefore, kept.length - 1)]?.id ?? null;
    }
    group.tabs = kept;
  }
  return removed;
}
