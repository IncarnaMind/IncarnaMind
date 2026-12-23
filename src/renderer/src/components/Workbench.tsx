import { type ReactNode, type RefObject, useLayoutEffect, useMemo, useState } from "react";
import { currentTabOf, useCardWidth } from "../layoutSlice";
import { useOwnAiRead } from "../ownAiPanel";
import { useAppStore } from "../store";
import { firstGroupLead, lastGroupTrail } from "../stripEnds";
import { focusTabContent } from "../tabFocus";
import { PanelBoundary } from "./PanelBoundary";
import { TabGroups } from "./tabs/TabGroups";
import { UndoPill } from "./UndoPill";

/** After the card's Reload, the focus goes back into the tab in front, its Note at its place. */
function focusShownTab(): void {
  const tab = currentTabOf(useAppStore.getState().layout);
  if (tab) focusTabContent(tab.id);
}

/** Everything right of the sidebar: the card with the tab groups. */
export function Workbench({
  ref,
  sidebarHidden,
  cardOverlay,
}: {
  ref: RefObject<HTMLDivElement | null>;
  sidebarHidden: boolean;
  /** Drawn over the card, such as where dropped links go. */
  cardOverlay: ReactNode;
}) {
  useOwnAiRead();
  const [card, setCard] = useState<HTMLDivElement | null>(null);
  useMeasuredCard(card, sidebarHidden);
  // The same element every time: the groups draw again only as far as their own measurements change.
  const groups = useMemo(() => <TabGroups />, []);

  return (
    <div
      ref={ref}
      data-testid="workbench"
      data-sidebar-hidden={sidebarHidden || undefined}
      className="workbench"
    >
      <div
        ref={setCard}
        data-testid="card"
        data-sidebar-hidden={sidebarHidden || undefined}
        className="app-card"
      >
        <PanelBoundary name="card" onReloaded={focusShownTab}>
          {groups}
        </PanelBoundary>
        {cardOverlay}
        <UndoPill />
      </div>
    </div>
  );
}

/** Keeps the card's width, and what the groups need of it, where the groups read it (`useCardWidth`). */
function useMeasuredCard(card: HTMLElement | null, sidebarHidden: boolean): void {
  const groups = useAppStore((state) => state.layout?.groups.length ?? 1);
  useLayoutEffect(() => {
    useCardWidth.setState({ groups, lead: firstGroupLead(sidebarHidden) });
  }, [groups, sidebarHidden]);
  // Before the sidebar's slide starts, so the groups merge or part first and what they draw slides too.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `sidebarHidden` is when to measure again.
  useLayoutEffect(() => {
    if (!card) return;
    // The laid-out width: a slide's transform must not count.
    const measure = () =>
      useCardWidth.setState({ width: card.offsetWidth, trail: lastGroupTrail() });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(card);
    return () => observer.disconnect();
  }, [card, sidebarHidden]);
}
