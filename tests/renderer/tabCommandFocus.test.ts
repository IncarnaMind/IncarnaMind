import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { Core, LayoutChange } from "../../src/core";
import type { CommandId } from "../../src/shared/commands";
import { createTempDataFolder, startCore } from "../helpers/core";
import { stubEditorDom } from "../helpers/editorDom";

/*
 * A tab shown by a command, by its shortcut or from ⌘K, takes the focus into its Note (#3115). Run
 * from the registry, as the window runs them, with the core's own layouts behind the bridge.
 */

let core: Core | null = null;
const running = () => {
  if (!core) throw new Error("No core is running.");
  return core;
};
const bridge = new Proxy(
  {},
  {
    get: (_target, name) =>
      name === "getLayout"
        ? (windowId: string) => running().getLayout(windowId)
        : name === "changeLayout"
          ? (windowId: string, change: LayoutChange) => running().changeLayout(windowId, change)
          : () => () => undefined,
  },
);

type Registry = typeof import("../../src/renderer/src/commands/registry");
type Store = typeof import("../../src/renderer/src/store");
type Slice = typeof import("../../src/renderer/src/layoutSlice");
type TabFocus = typeof import("../../src/renderer/src/tabFocus");
let registry: Registry;
let store: Store;
let slice: Slice;
let tabFocus: TabFocus;

beforeAll(async () => {
  stubEditorDom();
  Object.assign(window, { incarnamind: bridge, incarnamindFiles: bridge });
  await import("../../src/renderer/src/commands/app");
  registry = await import("../../src/renderer/src/commands/registry");
  store = await import("../../src/renderer/src/store");
  slice = await import("../../src/renderer/src/layoutSlice");
  tabFocus = await import("../../src/renderer/src/tabFocus");
});

afterEach(() => {
  core = null;
});

const NOWHERE = { selection: [], focus: null, surface: "mind" } as const;

/** A window with three Notes' tabs, the last shown, each Note's text ready to take the focus. */
async function threeNotes() {
  core = startCore(await createTempDataFolder());
  for (const title of ["Alpha", "Beta", "Gamma"]) {
    const mind = await running().createMind({ title });
    await running().changeLayout("main", { type: "open", item: { kind: "mind", mindId: mind.id } });
  }
  await store.useAppStore.getState().loadLayout();
  const group = () => {
    const layout = store.useAppStore.getState().layout;
    if (!layout) throw new Error("The window has no layout.");
    return slice.focusedGroupOf(layout);
  };
  const tab = (index: number) => {
    const found = group().tabs[index];
    if (!found) throw new Error(`There is no tab ${index}.`);
    return found.id;
  };
  const taken: string[] = [];
  for (const each of group().tabs) tabFocus.takeContentFocus(each.id, () => taken.push(each.id));
  const shown = () => slice.activeTabOf(group())?.id;
  return { tab, taken, shown };
}

describe("a tab shown by a command", () => {
  // protects=Next tab, Previous tab and Go to Tab put the focus in the shown Note's text (#3115); fails_when=the User's shortcut leaves the focus off the Note; no_claim=the tab strip's own keys, which tabFocus.test.ts holds.
  test.each<[CommandId, number]>([
    ["tab.next", 0],
    ["tab.previous", 1],
    ["tab.show1", 0],
  ])("%s puts the focus into the Note it shows", async (id, index) => {
    const window = await threeNotes();
    const wanted = window.tab(index);
    await registry.commands.run(id, NOWHERE);
    await vi.waitFor(() => expect(window.shown()).toBe(wanted));
    expect(window.taken).toEqual([wanted]);
  });
});

test.each(["tab.closeOthers", "group.close"] as const)(
  "%s forgets closed tabs' old focus returns when they reopen",
  async (command) => {
    const windowState = await threeNotes();
    const closed = windowState.tab(0);
    const kept = windowState.tab(2);
    const origin = document.createElement("button");
    const closedTab = document.createElement("button");
    const remaining = document.createElement("button");
    closedTab.dataset.tabId = closed;
    if (command === "tab.closeOthers") remaining.dataset.tabId = kept;
    else remaining.dataset.testid = "new-tab";
    const group = document.createElement("section");
    group.dataset.testid = "tab-group";
    group.dataset.groupId = store.useAppStore.getState().layout?.groups[0]?.id;
    group.append(remaining);
    document.body.append(origin, closedTab, group);
    const oldFocus = vi.fn();
    const remainingFocus = vi.fn();
    origin.focus = oldFocus;
    remaining.focus = remainingFocus;
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    let focused: Element = origin;
    Object.defineProperty(document, "activeElement", { configurable: true, get: () => focused });
    tabFocus.rememberTabReturn(closed, origin);

    await registry.commands.run(command, NOWHERE);
    expect(store.useAppStore.getState().layout?.groups[0]?.tabs.map(({ id }) => id)).toEqual(
      command === "tab.closeOthers" ? [kept] : [],
    );
    await registry.commands.run("tab.reopen", NOWHERE);
    await vi.waitFor(() => expect(windowState.shown()).toBe(closed));

    focused = closedTab;
    store.useAppStore.getState().closeTab(closed);
    focused = document.body;
    await vi.waitFor(() =>
      expect(windowState.shown()).toBe(command === "tab.closeOthers" ? kept : undefined),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(oldFocus).not.toHaveBeenCalled();
    expect(remainingFocus).toHaveBeenCalledOnce();
  },
);

test("a layout change keeps the focus return of a tab that remains open", async () => {
  const windowState = await threeNotes();
  const tabId = windowState.tab(0);
  const origin = document.createElement("button");
  const tab = document.createElement("button");
  tab.dataset.tabId = tabId;
  document.body.append(origin, tab);
  const returned = vi.fn();
  origin.focus = returned;
  let focused: Element = origin;
  Object.defineProperty(document, "activeElement", { configurable: true, get: () => focused });
  tabFocus.rememberTabReturn(tabId, origin);

  await store.useAppStore.getState().changeLayout({ type: "show", tabId });
  focused = tab;
  store.useAppStore.getState().closeTab(tabId);
  focused = document.body;
  await vi.waitFor(() => expect(windowState.shown()).not.toBe(tabId));
  await vi.waitFor(() => expect(returned).toHaveBeenCalledOnce());
});
