import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { MAX_TAB_GROUPS } from "../../src/core/api";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";

const state = vi.hoisted(() => ({
  groups: 1,
  merged: false,
  noteAskShown: true,
  columnOpen: true,
  splitToTheRight: vi.fn(),
  setColumnOpen: vi.fn(),
  close: vi.fn(),
}));

vi.mock("../../src/renderer/src/store", () => ({
  useAppStore: (select: (store: { layout: { groups: { id: string }[] } }) => unknown) =>
    select({
      layout: {
        groups: Array.from({ length: state.groups }, (_, index) => ({ id: `g-${index}` })),
      },
    }),
}));
vi.mock("../../src/renderer/src/useWindowWidth", () => ({
  useGroupsMerged: () => state.merged,
}));
vi.mock("../../src/renderer/src/ownAiInNote", () => ({
  useNoteAskShown: () => state.noteAskShown,
  useColumnOpen: () => state.columnOpen,
  setColumnOpen: (open: boolean) => state.setColumnOpen(open),
  focusNoteAsk: () => undefined,
}));
vi.mock("../../src/renderer/src/commands/keymap", () => ({
  shortcutLabel: (id: string) => (id === "tab.split" ? "⌘⌥\\" : ""),
}));
vi.mock("../../src/renderer/src/components/tabs/tabActions", () => ({
  splitToTheRight: (tabId: string | undefined) => state.splitToTheRight(tabId),
}));
vi.mock("../../src/renderer/src/i18n", () => ({
  useT: () => (key: MessageKey, params?: MessageParams) => translate("en", key, params),
}));

interface Props {
  mindId: string;
  tabId: string | undefined;
  readOnly: boolean;
  close(): void;
}

let root: Root | null = null;
let container: HTMLElement;
let PageStripMenuItems: ComponentType<Props>;

beforeEach(async () => {
  state.groups = 1;
  state.merged = false;
  state.noteAskShown = true;
  state.columnOpen = true;
  state.splitToTheRight.mockReset();
  state.setColumnOpen.mockReset();
  state.close.mockReset();
  const document = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
  const window = document.defaultView;
  for (const [name, value] of Object.entries({
    document,
    window,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Event: window.Event,
    Node: window.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    vi.stubGlobal(name, value);
  }
  container = document.createElement("div", {});
  document.body.append(container);
  root = createRoot(container);
  const path = "../../src/renderer/src/editor/PageStripMenuItems.tsx";
  ({ PageStripMenuItems } = await import(path));
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function render(readOnly = false) {
  await act(async () => {
    root?.render(
      createElement(PageStripMenuItems, {
        mindId: "mind-1",
        tabId: "tab-1",
        readOnly,
        close: state.close,
      }),
    );
  });
}

test("offers Split view with its shortcut and toggles Hide/Show conversation", async () => {
  await render();
  const conversation = container.querySelector<HTMLButtonElement>(
    '[data-testid="page-conversation"]',
  );
  const split = container.querySelector<HTMLButtonElement>('[data-testid="page-split"]');
  const versions = container.querySelector<HTMLButtonElement>('[data-testid="page-versions"]');
  expect(conversation?.textContent).toContain("Hide conversation");
  expect(split?.textContent).toContain("Split view");
  expect(split?.textContent).toContain("⌘⌥\\");
  expect(split?.disabled).toBe(false);
  expect(versions?.textContent).toContain("Versions");

  await act(async () => {
    conversation?.dispatchEvent(new window.Event("click", { bubbles: true }));
  });
  expect(state.close).toHaveBeenCalledTimes(1);
  expect(state.setColumnOpen).toHaveBeenCalledWith(false);

  state.columnOpen = false;
  await render();
  expect(
    container.querySelector<HTMLButtonElement>('[data-testid="page-conversation"]')?.textContent,
  ).toContain("Show conversation");

  await act(async () => {
    container
      .querySelector<HTMLButtonElement>('[data-testid="page-split"]')
      ?.dispatchEvent(new window.Event("click", { bubbles: true }));
  });
  expect(state.splitToTheRight).toHaveBeenCalledWith("tab-1");
});

test("hides conversation toggle in read-only view and disables Split view at the group limit", async () => {
  state.groups = MAX_TAB_GROUPS;
  await render(true);
  expect(container.querySelector('[data-testid="page-conversation"]')).toBeNull();
  const split = container.querySelector<HTMLButtonElement>('[data-testid="page-split"]');
  expect(split?.disabled).toBe(true);
});
