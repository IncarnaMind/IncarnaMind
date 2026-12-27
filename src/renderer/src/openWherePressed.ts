import { currentTabOf } from "./layoutSlice";
import { useAppStore } from "./store";

type Layout = ReturnType<typeof useAppStore.getState>["layout"];

export const placeOf = (layout: Layout) =>
  layout ? { groupId: layout.focusedGroupId, tabId: currentTabOf(layout)?.id ?? null } : null;

/** Opens a Note in the group its command was pressed in, without the caret when the User has moved on. */
export function openWherePressed(mindId: string, place: ReturnType<typeof placeOf>) {
  const { layout, changeLayout, bodyToFocus } = useAppStore.getState();
  const group = layout?.groups.find((each) => each.id === place?.groupId);
  const moved =
    place !== null &&
    (layout?.focusedGroupId !== place.groupId || group?.activeTabId !== place.tabId);
  if (moved && bodyToFocus === mindId) useAppStore.setState({ bodyToFocus: null });
  return changeLayout({
    type: "open",
    item: { kind: "mind", mindId },
    where: group ? { in: "group", groupId: group.id } : { in: "group" },
  });
}
