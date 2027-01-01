import type { TabItem, WindowLayout } from "../../core/api";
import { activeTabOf, focusedGroupOf, groupOfTab, groupsMerged } from "./layoutSlice";

let pending: {
  groupId: string;
  tabId: string;
  finish(): void;
  stop(): void;
} | null = null;

export function resumeTabCloseFocus(): void {
  pending?.finish();
}

export function forgetTabCloseFocus(groupId: string, tabId: string | null): void {
  if (pending?.groupId === groupId && pending.tabId === tabId) pending.stop();
}

function focusOnceDrawn(find: () => HTMLElement | null, from?: Element | null): void {
  requestAnimationFrame(() => {
    const active = document.activeElement;
    if (from !== undefined && active !== from && active !== document.body) return;
    find()?.focus();
  });
}

let pendingTab: { tabId: string; guard: Element | null | undefined } | null = null;

function applyTabFocus(tabId: string, guard: Element | null | undefined): boolean {
  if (typeof document === "undefined") return false;
  const target = document.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(tabId)}"]`);
  if (!target) return false;
  const active = document.activeElement;
  if (guard !== undefined && active !== guard && active !== document.body && active !== target) {
    return true;
  }
  if (active !== target) target.focus();
  return true;
}

/** Re-applies a pending tab focus synchronously after a tab strip commits a reorder. */
export function flushPendingTabFocus(): void {
  if (!pendingTab) return;
  if (applyTabFocus(pendingTab.tabId, pendingTab.guard)) pendingTab = null;
}

/**
 * Moves the keyboard's focus to a tab at once if drawn, and again once its strip commits or draws.
 * With `onlyIfLost`, only if the focus is nowhere by then. With `from`, a place the User focused
 * since the request keeps the focus; without it, one they focused since the tab took it (#5185).
 */
export function focusTab(
  tabId: string | null | undefined,
  { onlyIfLost = false, from }: { onlyIfLost?: boolean; from?: Element | null } = {},
): void {
  forgetContentFocus();
  if (!tabId || typeof document === "undefined") {
    pendingTab = null;
    return;
  }
  const asked = onlyIfLost ? document.body : from;
  const taken = applyTabFocus(tabId, asked);
  const guard = taken && asked === undefined ? document.activeElement : asked;
  pendingTab = { tabId, guard };
  requestAnimationFrame(() => {
    if (pendingTab?.tabId !== tabId) return;
    applyTabFocus(tabId, guard);
    pendingTab = null;
  });
}

/** The Note's text drawn in each tab, as what puts the focus in it where the cursor was. */
const contentTakers = new Map<string, () => void>();
/** The tab whose content is to take the focus once drawn, and where the focus was when that was asked. */
let contentWanted: { tabId: string; origin: Element | null } | null = null;

/** Where a keyboard-opened tab returns focus when closed (e.g. its originating Note or list row). */
interface TabReturnTarget {
  element: HTMLElement | null;
  inEditor: boolean;
  selector: string | null;
  groupId: string | null;
  tabId: string | null;
}
const returnTargets = new Map<string, TabReturnTarget>();

function selectorFor(element: Element | null): string | null {
  if (!(element instanceof HTMLElement)) return null;
  const item = element.closest<HTMLElement>('[data-testid="all-page"] [data-item]');
  if (!item?.dataset.item) return null;
  return `[data-testid="all-page"] [data-item="${CSS.escape(item.dataset.item)}"] [data-all-open]`;
}

/** Remembers where focus was when `tabId` was opened from the keyboard, so closing it returns there. */
export function rememberTabReturn(tabId: string, origin: Element | null): void {
  if (!(origin instanceof HTMLElement) || origin === document.body) {
    returnTargets.delete(tabId);
    return;
  }
  const pane = origin.closest<HTMLElement>('[data-testid="tab-group"]');
  const groupId = pane?.dataset.groupId ?? null;
  const originTabId =
    pane?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.dataset.tabId ?? null;
  returnTargets.set(tabId, {
    element: origin,
    inEditor: origin.closest('[data-testid="mind-editor"]') !== null,
    selector: selectorFor(origin),
    groupId,
    tabId: originTabId,
  });
}

/** Moves focus into `tabId`'s content (e.g. a Document viewer opened from the keyboard), now or once drawn. */
export function focusTabContent(tabId: string): void {
  if (typeof document === "undefined") return;
  contentWanted = null;
  const take = contentTakers.get(tabId);
  if (take) take();
  else contentWanted = { tabId, origin: document.activeElement };
}

/**
 * A click on a tab, or a shortcut that shows one, puts the focus in what it shows (#3115): a Note's
 * text, its cursor where it was, now or once its editor is drawn. No other tab's content takes the
 * focus when it opens, so the focus stays on the tab itself. A place the User focused meanwhile
 * keeps it.
 */
export function focusShownContent(tabId: string, kind: TabItem["kind"]): void {
  if (typeof document === "undefined") return;
  contentWanted = null;
  if (kind !== "mind") {
    focusTab(tabId);
    return;
  }
  focusTabContent(tabId);
}

/**
 * The keyboard is on the tabs now: what a click or shortcut asked of a tab's content no longer
 * holds, so a Note drawn later, as when its copy could only open later, leaves the focus there.
 */
export function forgetContentFocus(): void {
  contentWanted = null;
}

/** The Note's text drawn in `tabId` takes the focus asked of the tab, until the function this returns is called. */
export function takeContentFocus(tabId: string, focus: () => void): () => void {
  contentTakers.set(tabId, focus);
  const wanted = contentWanted;
  if (wanted?.tabId === tabId) {
    contentWanted = null;
    // The place the focus was asked from may have gone with the tab's last content.
    const now = document.activeElement;
    if (now === wanted.origin || now === document.body || now === null) focus();
  }
  return () => {
    if (contentTakers.get(tabId) === focus) contentTakers.delete(tabId);
  };
}

/** Moves focus into a Mind tab's editor after `openMind` opens it in front, without stealing focus if already shown. */
export function focusOpenedMind(
  before: WindowLayout | null,
  after: WindowLayout | null,
  mindId: string,
): void {
  if (!after) return;
  const tab = activeTabOf(focusedGroupOf(after));
  if (tab?.item.kind !== "mind" || tab.item.mindId !== mindId) return;
  const prev = before ? activeTabOf(focusedGroupOf(before)) : null;
  const alreadyShowing = prev?.item.kind === "mind" && prev.item.mindId === mindId;
  const lost =
    typeof document !== "undefined" &&
    (document.activeElement === null || document.activeElement === document.body);
  if (!alreadyShowing || lost) focusTabContent(tab.id);
}

/** Captures focus recovery when a `layout.changed` push removes an active tab (e.g. deleting a Note). */
export function prepareVanishedTabFocus(
  previous: WindowLayout | null,
  next: WindowLayout,
): ((after: WindowLayout) => void) | null {
  if (!previous) return null;
  const live = new Set(next.groups.flatMap((group) => group.tabs.map((tab) => tab.id)));
  const gone = previous.groups
    .map((group) => group.activeTabId)
    .find((id): id is string => id !== null && !live.has(id));
  return gone ? returnFocusAfterTabClose(gone, previous, { recoverFromBody: true }) : null;
}

function groupFallbackTarget(group: WindowLayout["groups"][number]): HTMLElement | null {
  if (group.activeTabId) {
    return document.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(group.activeTabId)}"]`);
  }
  const pane = document.querySelector<HTMLElement>(
    `[data-testid="tab-group"][data-group-id="${CSS.escape(group.id)}"]`,
  );
  return pane?.querySelector<HTMLElement>('[data-testid="new-tab"]') ?? null;
}

/** Captures a closing tab's focus before its layout change removes the focused element (#1309). */
export function returnFocusAfterTabClose(
  tabId: string,
  before: WindowLayout | null,
  { recoverFromBody = false }: { recoverFromBody?: boolean } = {},
): (after: WindowLayout) => void {
  pending?.stop();
  const remembered = returnTargets.get(tabId) ?? null;
  returnTargets.delete(tabId);
  const group = groupOfTab(before, tabId)?.group;
  const origin = document.activeElement;
  const onTab =
    origin?.closest<HTMLElement>("[data-tab-id]")?.dataset.tabId === tabId ||
    origin?.closest<HTMLElement>("[data-tab-slot]")?.dataset.tabSlot === tabId;
  const inPage =
    group?.activeTabId === tabId &&
    origin?.closest<HTMLElement>("[data-group-body]")?.dataset.groupBody === group.id;
  const lost = recoverFromBody && (origin === null || origin === document.body);
  const inEditor = inPage && origin?.closest('[data-testid="mind-editor"]') !== null;
  const returnToEditor = inEditor || (remembered?.inEditor === true && (onTab || inPage));
  return (after) => {
    if (!group || (!onTab && !inPage && !lost)) return;
    const next =
      (!groupsMerged() && after.groups.find((each) => each.id === group.id)) ||
      focusedGroupOf(after);
    const nextTab = activeTabOf(next);
    const originGroup =
      remembered?.inEditor && remembered.tabId
        ? after.groups.find(
            (each) =>
              (remembered.groupId === null || each.id === remembered.groupId) &&
              each.activeTabId === remembered.tabId,
          )
        : undefined;
    const originTab = originGroup ? activeTabOf(originGroup) : undefined;
    const editorGroup = originTab?.item.kind === "mind" && originGroup ? originGroup : next;
    const editorTab = originTab?.item.kind === "mind" ? originTab : nextTab;
    if (returnToEditor && editorTab?.item.kind === "mind") {
      let frame: number | undefined;
      const stop = () => {
        if (frame !== undefined) cancelAnimationFrame(frame);
        document.removeEventListener("focusin", stop, true);
        document.removeEventListener("pointerdown", stop, true);
        document.removeEventListener("keydown", stop, true);
        if (pending?.finish === finish) pending = null;
      };
      const finish = () => {
        if (pending?.finish !== finish) return;
        if (document.activeElement === origin && origin?.isConnected) return;
        if (document.activeElement !== document.body) {
          stop();
          return;
        }
        const tab = document.querySelector<HTMLElement>(
          `[data-tab-id="${CSS.escape(editorTab.id)}"][aria-selected="true"]`,
        );
        if (!tab) return;
        const pane = tab.closest<HTMLElement>('[data-testid="tab-group"]');
        if (pane?.dataset.groupId !== editorGroup.id) {
          stop();
          return;
        }
        const editor = pane.querySelector<HTMLElement>('[data-testid="mind-editor"]');
        if (!editor) return;
        stop();
        // Its cursor is where the User left it (#3115): coming back to it scrolls nothing.
        editor.focus({ preventScroll: true });
      };
      pending = { groupId: editorGroup.id, tabId: editorTab.id, finish, stop };
      document.addEventListener("focusin", stop, true);
      document.addEventListener("pointerdown", stop, true);
      document.addEventListener("keydown", stop, true);
      frame = requestAnimationFrame(finish);
      return;
    }
    if (remembered) {
      focusOnceDrawn(() => {
        if (remembered.element?.isConnected) return remembered.element;
        if (remembered.selector) {
          const matched = document.querySelector<HTMLElement>(remembered.selector);
          if (matched) return matched;
        }
        return groupFallbackTarget(next);
      }, document.body);
      return;
    }
    focusOnceDrawn(() => groupFallbackTarget(next), document.body);
  };
}
