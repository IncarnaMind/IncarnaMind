import { create } from "zustand";
import type {
  AssistantPlace,
  LayoutChange,
  LayoutGroup,
  LayoutTab,
  TabItem,
  WindowLayout,
} from "../../core/api";
import { revealExistingTab } from "../../shared/layoutReveal";
import { isViewerBesideNote, predictViewerBesideNote } from "../../shared/sidebarFold";
import { core, files } from "./core";
import { groupsMergedAt } from "./groupWidths";
import { windowButtonsReach } from "./windowButtons";

/*
 * The window's tabs and groups, as the core keeps them (see src/core/layout.ts):
 * the store holds the core's last word on them, and changes them only
 * through the bridge.
 */

/** Which window this is: the main process names it in the page's address. */
export const WINDOW_ID =
  new URLSearchParams(globalThis.location?.search ?? "").get("window") ?? "main";

/**
 * The card's width as last measured, which the groups share (null until it is), with how many
 * groups the window has, what the first one's strip keeps before its tabs and what the last one's
 * keeps after its ⋯.
 */
export const useCardWidth = create<{
  width: number | null;
  groups: number;
  lead: number;
  trail: number;
}>()(() => ({ width: null, groups: 1, lead: 0, trail: 0 }));

/**
 * What the first group's strip keeps before its tabs (`.tab-strip > .sidebar-toggle` in
 * styles.css): the sidebar's 28px button with its 8px and 6px, and on macOS, where the button
 * stands in the sidebar while it shows, the traffic lights' 76px beside it while it is hidden.
 */
export const firstGroupLead = (sidebarHidden: boolean): number =>
  files.titleBar !== "inset" ? 42 : sidebarHidden ? 76 + 34 : 0;

/**
 * What the last group's strip keeps for Windows' window buttons past the 4px every strip ends with
 * (`.tab-strip` in styles.css).
 */
export const lastGroupTrail = (): number =>
  files.titleBar === "overlay" ? Math.max(0, windowButtonsReach().right - 4) : 0;

/**
 * Whether there is no room for groups side by side right now: the window is
 * narrow, or the card is (`groupsMergedAt`).
 */
export const groupsMerged = () => {
  const { width, groups, lead, trail } = useCardWidth.getState();
  return groupsMergedAt(window.innerWidth, width, groups, lead, trail);
};

/** What the window keeps free on each side of the card (`.workbench` in styles.css). */
export const CARD_GAP = 8;

/**
 * Whether `groups` groups share one strip even with the sidebar folded away. The fold is decided on
 * this, not on the card as it is: folding widens the card, so its own answer would undo itself.
 */
export const mergedWhenFolded = (windowWidth: number, groups: number, trail: number): boolean =>
  groupsMergedAt(windowWidth, windowWidth - 2 * CARD_GAP, groups, firstGroupLead(true), trail);

/** A line about the tabs, shown in the sidebar foot's one slot. */
export type TabNotice =
  | { kind: "maxGroups" }
  | { kind: "noGroup"; group: number; shortcut: string }
  | { kind: "pinned"; item: TabItem }
  | { kind: "merged" };

export interface LayoutSlice {
  /** Null until loaded. */
  layout: WindowLayout | null;
  /**
   * Optimistic `viewerBesideNote` (D76) applied in the same frame as an open/close click before
   * `core.changeLayout` resolves. Kept if the background save fails; cleared once a later layout
   * confirms or after a restart.
   */
  optimisticViewerBesideNote: boolean | null;
  /** The tab whose name is being typed in it, if any. */
  renamingTabId: string | null;
  /** Reads the window's layout from the core, as it was left. */
  loadLayout(): Promise<void>;
  /**
   * Changes the layout through the core; resolves with it once the store has it (null if refused).
   * `quiet` where the caller says the failure where it happened, as Undo does in its own line.
   */
  changeLayout(change: LayoutChange, options?: { quiet?: boolean }): Promise<WindowLayout | null>;
  /**
   * Moves, resizes, folds or unfolds the assistant: shown at once, then kept
   * through the core (and put back as the core has it if it refuses). A fold or an unfold is the
   * User's own unless `foldedBy` says otherwise.
   */
  placeAssistant(place: Partial<AssistantPlace>): Promise<void>;
  /** Updates this window's sidebar hidden state and/or width, per window (#3937). */
  setSidebar(
    change: { hidden?: boolean; width?: number },
    options?: { commit?: boolean },
  ): Promise<void>;
  /** Starts typing a tab's name in it, or stops (null). */
  renameTab(tabId: string | null): void;
}

type Set = (partial: Partial<LayoutSlice>) => void;
type Get = () => LayoutSlice;

/** How many times the assistant was placed in this window, to tell the latest answer. */
let placings = 0;
/** How many times this window's sidebar was toggled or resized, so older reads don't revert it (#3937). */
let sidebarChanges = 0;
/** How many layout changes have started. */
let layoutChanges = 0;
/**
 * The newest change whose layout is shown, at once or as answered. An older answer never reverts
 * it, but is shown while nothing newer is: what follows the shown tab must see each tab the core
 * showed, or a row lit for a tab that a newer change hid again stays lit (#1741).
 */
let layoutShownFor = 0;
/** The newest change that set an optimistic sidebar fold/unfold, so older answers never clear it. */
let foldShownFor = 0;
/**
 * The newest in-flight `open` for each Document id, so an earlier Citation jump's answer never
 * starts rendering or scrolling to its page while a newer jump for that Document is in flight (#1741).
 */
const latestDocumentOpen = new Map<string, number>();

export function createLayoutSlice(
  set: Set,
  get: Get,
  report: (error: unknown) => void,
): LayoutSlice {
  /** Last layout confirmed by the core, used to roll back a refused optimistic tab switch. */
  let confirmed: WindowLayout | null = null;
  let inFlightOptimistic = 0;
  /**
   * For the core's answer to what is asked now: its assistant is older than a placing made since,
   * which is shown already and kept.
   */
  const keepPlacingsSince = (): ((answered: WindowLayout) => WindowLayout) => {
    const asked = placings;
    const askedSidebar = sidebarChanges;
    return (answered) => {
      const current = get().layout;
      const shown = current?.assistant;
      let next = placings === asked || !shown ? answered : { ...answered, assistant: shown };
      if (sidebarChanges !== askedSidebar && current) {
        next = {
          ...next,
          ...(current.sidebarHidden !== undefined && { sidebarHidden: current.sidebarHidden }),
          ...(current.sidebarWidth !== undefined && { sidebarWidth: current.sidebarWidth }),
        };
      }
      return next;
    };
  };
  return {
    layout: null,
    optimisticViewerBesideNote: null,
    renamingTabId: null,
    async loadLayout() {
      const keep = keepPlacingsSince();
      const seenChange = layoutChanges;
      const layout = keep(await core.getLayout(WINDOW_ID));
      confirmed = layout;
      if (layoutChanges === seenChange) set({ layout, optimisticViewerBesideNote: null });
    },
    async changeLayout(change, options) {
      const keep = keepPlacingsSince();
      const previous = get().layout;
      const immediate = previous ? revealExistingTab(previous, change) : null;
      const merged =
        previous !== null &&
        mergedWhenFolded(window.innerWidth, previous.groups.length, useCardWidth.getState().trail);
      const currentBeside = previous ? isViewerBesideNote(previous, merged) : false;
      const predicted = previous ? predictViewerBesideNote(previous, change, merged) : null;
      const foldsNow =
        predicted !== null && predicted !== (get().optimisticViewerBesideNote ?? currentBeside);
      const changeId = ++layoutChanges;
      const documentOpenId =
        change.type === "open" && change.item.kind === "document" ? change.item.documentId : null;
      if (documentOpenId !== null) latestDocumentOpen.set(documentOpenId, changeId);
      if (immediate || foldsNow) {
        if (immediate) {
          if (inFlightOptimistic === 0) confirmed = previous;
          inFlightOptimistic += 1;
          layoutShownFor = changeId;
        }
        if (foldsNow) foldShownFor = changeId;
        set({
          ...(immediate && { layout: immediate }),
          ...(foldsNow && { optimisticViewerBesideNote: predicted }),
        });
      }
      try {
        const layout = keep(await core.changeLayout(WINDOW_ID, change));
        confirmed = layout;
        const supersededOpen =
          documentOpenId !== null && (latestDocumentOpen.get(documentOpenId) ?? 0) > changeId;
        if (!supersededOpen && changeId >= layoutShownFor) {
          layoutShownFor = changeId;
          set({
            layout,
            ...(changeId >= foldShownFor && { optimisticViewerBesideNote: null }),
          });
        }
        return layout;
      } catch (error) {
        const restore = confirmed ?? previous;
        if (
          (immediate || (documentOpenId !== null && layoutShownFor < changeId)) &&
          restore &&
          changeId === layoutChanges
        ) {
          set({ layout: keep(restore) });
        }
        if (foldsNow) {
          console.error(
            `Saving layout change (${change.type}) after optimistic sidebar ${predicted ? "fold" : "unfold"} failed.`,
            error,
          );
        }
        if (!options?.quiet) report(error);
        return null;
      } finally {
        if (immediate) inFlightOptimistic -= 1;
        if (documentOpenId !== null && latestDocumentOpen.get(documentOpenId) === changeId) {
          latestDocumentOpen.delete(documentOpenId);
        }
      }
    },
    async placeAssistant(asked) {
      const layout = get().layout;
      if (!layout) return;
      const place: Partial<AssistantPlace> =
        asked.folded !== undefined && asked.foldedBy === undefined
          ? { ...asked, foldedBy: "user" }
          : asked;
      const placing = ++placings;
      set({ layout: { ...layout, assistant: { ...layout.assistant, ...place } } });
      try {
        const kept = await core.changeLayout(WINDOW_ID, { type: "assistant", place });
        confirmed = kept;
        // A later move is shown already: its own answer comes next.
        if (placing === placings) set({ layout: kept });
      } catch (error) {
        report(error);
        if (placing === placings) await get().loadLayout().catch(report);
      }
    },
    async setSidebar(change, options) {
      const layout = get().layout;
      if (!layout) return;
      const seq = ++sidebarChanges;
      const keep = keepPlacingsSince();
      set({
        layout: {
          ...layout,
          ...(change.hidden !== undefined && { sidebarHidden: change.hidden }),
          ...(change.width !== undefined && { sidebarWidth: change.width }),
        },
      });
      if (options?.commit === false) return;
      try {
        const kept = await core.changeLayout(WINDOW_ID, { type: "sidebar", ...change });
        confirmed = kept;
        if (seq === sidebarChanges) set({ layout: keep(kept) });
      } catch (error) {
        report(error);
        if (seq === sidebarChanges) await get().loadLayout().catch(report);
      }
    },
    renameTab(tabId) {
      set({ renamingTabId: tabId });
    },
  };
}

/** Follows the core's word on this window's layout, e.g. when a deleted Mind's tab closes. */
export function followLayout(set: Set, report: (error: unknown) => void): void {
  core.on("layout.changed", ({ windowId }) => {
    if (windowId !== WINDOW_ID) return;
    // The event can reach the window after the answers to placings already shown, so the layout
    // is read afresh. It is applied only if no placing of the assistant started after the event:
    // that placing is shown already, and its own answer brings the core's word.
    const asked = placings;
    const askedSidebar = sidebarChanges;
    const seenChange = layoutChanges;
    core.getLayout(WINDOW_ID).then((layout) => {
      if (
        placings === asked &&
        sidebarChanges === askedSidebar &&
        layoutChanges === seenChange &&
        latestDocumentOpen.size === 0
      )
        set({ layout, optimisticViewerBesideNote: null });
    }, report);
  });
}

// ---------------------------------------------------------------------------
// Reading a layout.

export const focusedGroupOf = (layout: WindowLayout): LayoutGroup =>
  (layout.groups.find((group) => group.id === layout.focusedGroupId) ??
    layout.groups[0]) as LayoutGroup;

export const activeTabOf = (group: LayoutGroup | undefined): LayoutTab | null =>
  group?.tabs.find((tab) => tab.id === group.activeTabId) ?? null;

/** The tab the User is in: the focused group's shown tab. */
export const currentTabOf = (layout: WindowLayout | null): LayoutTab | null =>
  layout ? activeTabOf(focusedGroupOf(layout)) : null;

/** The groups on screen: all of them, or only the focused one while they are merged. */
export const visibleGroupsOf = (layout: WindowLayout, merged: boolean): LayoutGroup[] =>
  merged ? [focusedGroupOf(layout)] : layout.groups;

/**
 * The Mind the User is in: the focused group's, else the first Mind shown in
 * a group. Null when no group shows a Mind.
 */
export function currentMindIdOf(layout: WindowLayout | null): string | null {
  if (!layout) return null;
  const shown = [focusedGroupOf(layout), ...layout.groups].map((group) => activeTabOf(group));
  const mind = shown.find((tab) => tab?.item.kind === "mind")?.item;
  return mind?.kind === "mind" ? mind.mindId : null;
}

/** Whether two tabs show the same place: the same Note or its figures, Document, Canvas, Library or Home. */
export function sameTabItem(a: TabItem | null, b: TabItem | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "mind":
    case "figures":
      return b.kind === a.kind && a.mindId === b.mindId;
    case "document":
      return b.kind === "document" && a.documentId === b.documentId;
    case "canvas":
      return b.kind === "canvas" && a.canvasId === b.canvasId;
    case "library":
    case "home":
      return true;
  }
}

function tabsOnScreenOf(layout: WindowLayout, merged: boolean): (LayoutTab | null)[] {
  const focused = focusedGroupOf(layout);
  const shown = [focused, ...visibleGroupsOf(layout, merged).filter((group) => group !== focused)];
  return shown.map((group) => activeTabOf(group));
}

/**
 * The Mind tab the assistant reads and asks in: the focused group's shown
 * tab when it is a Mind, else the first group on screen that shows a Mind
 * (a Document opened beside it, say). Null when no group on screen shows one.
 */
export function assistantTabOf(layout: WindowLayout | null, merged: boolean): LayoutTab | null {
  if (!layout) return null;
  return tabsOnScreenOf(layout, merged).find((tab) => tab?.item.kind === "mind") ?? null;
}

/** The Documents shown on screen, by id, the focused group's first: what "this document" means (#1334). */
export function documentsOnScreenOf(layout: WindowLayout | null, merged: boolean): string[] {
  if (!layout) return [];
  return tabsOnScreenOf(layout, merged).flatMap((tab) =>
    tab?.item.kind === "document" ? [tab.item.documentId] : [],
  );
}

export function frontTabOfMind(
  layout: WindowLayout | null,
  mindId: string,
  merged: boolean,
  accepts?: (tab: LayoutTab) => boolean,
): LayoutTab | null {
  if (!layout) return null;
  const focused = focusedGroupOf(layout);
  const shown = [focused, ...visibleGroupsOf(layout, merged).filter((group) => group !== focused)];
  return (
    shown
      .map((group) => activeTabOf(group))
      .find(
        (tab) =>
          tab?.item.kind === "mind" && tab.item.mindId === mindId && (accepts?.(tab) ?? true),
      ) ?? null
  );
}

/** Whether a group shows this, in its front tab. */
export function isShown(layout: WindowLayout | null, item: TabItem, merged = false): boolean {
  if (!layout) return false;
  return visibleGroupsOf(layout, merged).some((group) => {
    const tab = activeTabOf(group)?.item;
    if (!tab || tab.kind !== item.kind) return false;
    if (tab.kind === "mind") return item.kind === "mind" && tab.mindId === item.mindId;
    if (tab.kind === "document") {
      return item.kind === "document" && tab.documentId === item.documentId;
    }
    if (tab.kind === "canvas") return item.kind === "canvas" && tab.canvasId === item.canvasId;
    return true;
  });
}

/** Where a tab is: its group, and that group's place from the left. */
export function groupOfTab(
  layout: WindowLayout | null,
  tabId: string,
): { group: LayoutGroup; index: number } | null {
  if (!layout) return null;
  const index = layout.groups.findIndex((group) => group.tabs.some((tab) => tab.id === tabId));
  return index === -1 ? null : { group: layout.groups[index] as LayoutGroup, index };
}
