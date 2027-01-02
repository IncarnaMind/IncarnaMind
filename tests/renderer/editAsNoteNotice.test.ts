import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CheckItem } from "../../src/core/api";

let container: HTMLElement;
const editFileAsNote = vi.fn();

beforeEach(() => {
  const doc = new DOMParser().parseFromString(
    "<!doctype html><html><body><div id='root'></div></body></html>",
    "text/html",
  );
  const bridge = new Proxy(
    { on: () => () => undefined, editFileAsNote },
    {
      get: (each, name) =>
        name in each ? each[name as keyof typeof each] : () => Promise.resolve([]),
    },
  );
  const win = Object.assign(doc.defaultView, { incarnamind: bridge, incarnamindFiles: bridge });
  const globals = {
    window: win,
    document: doc,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Node: win.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
  container = doc.getElementById("root") as HTMLElement;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// protects=the notice of a failed Edit as a note goes when the User tries again, also after the file's tab was closed and opened; fails_when=it stays on the screen once the Note opened; no_claim=the notice's look.
test("a second Edit as a note takes the first one's notice away, in a tab opened anew too", async () => {
  const { useEditAsNote } = await import("../../src/renderer/src/viewer/useEditAsNote");
  const { useNotices } = await import("../../src/renderer/src/notices");
  const item: CheckItem = { kind: "file", documentId: "doc-1" };
  const press = async () => {
    let edit: ReturnType<typeof useEditAsNote> = null;
    function Tab() {
      edit = useEditAsNote(item, "version", { name: "Harbour report", onOpened: () => undefined });
      return null;
    }
    const root = createRoot(container);
    await act(async () => root.render(createElement(Tab)));
    await act(async () => edit?.run());
    await act(async () => root.unmount());
  };

  editFileAsNote.mockRejectedValueOnce(new Error("Another app is using it."));
  await press();
  await vi.waitFor(() => expect(useNotices.getState().errors).toHaveLength(1));

  editFileAsNote.mockResolvedValueOnce({ kind: "changed" });
  await press();
  expect(useNotices.getState().errors).toEqual([]);
});

// protects=Edit as a note only replaces the preview tab when it still shows the file being converted; fails_when=opening another file in that preview tab during conversion lets the new Note replace the second file; no_claim=tab layout rendering.
test("Edit as a note replaces the tab only while it still shows the same file, else opens beside it", async () => {
  const { useEditAsNote } = await import("../../src/renderer/src/viewer/useEditAsNote");
  const { TabPlaceContext } = await import("../../src/renderer/src/components/tabs/tabItems");
  const { useAppStore } = await import("../../src/renderer/src/store");
  const showNewMind = vi.fn(async () => true);
  const originalShowNewMind = useAppStore.getState().showNewMind;
  const makeLayout = (documentId: string) =>
    ({
      focusedGroupId: "g1",
      groups: [
        {
          id: "g1",
          activeTabId: "tab-preview",
          tabs: [
            {
              id: "tab-preview",
              item: { kind: "document" as const, documentId },
              preview: true,
              pinned: false,
            },
          ],
        },
      ],
    }) as never;

  const runInTab = async (switchDuringConvertTo: string | null) => {
    let resolveConvert: ((value: unknown) => void) | null = null;
    editFileAsNote.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveConvert = resolve;
        }),
    );
    showNewMind.mockClear();
    useAppStore.setState({ layout: makeLayout("doc-1"), showNewMind });

    let edit: ReturnType<typeof useEditAsNote> = null;
    function Tab() {
      edit = useEditAsNote({ kind: "file", documentId: "doc-1" }, "version", {
        name: "Harbour report",
        onOpened: () => undefined,
      });
      return null;
    }
    const root = createRoot(container);
    await act(async () =>
      root.render(
        createElement(
          TabPlaceContext.Provider,
          { value: { tabId: "tab-preview", groupId: "g1" } },
          createElement(Tab),
        ),
      ),
    );
    await act(async () => edit?.run());
    if (switchDuringConvertTo) {
      useAppStore.setState({ layout: makeLayout(switchDuringConvertTo) });
    }
    await act(async () => {
      resolveConvert?.({ kind: "opened", mind: { id: "mind-new", title: "Harbour report" } });
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => root.unmount());
  };

  try {
    await runInTab(null);
    expect(showNewMind).toHaveBeenCalledWith(
      { id: "mind-new", title: "Harbour report" },
      undefined,
      "tab-preview",
    );

    await runInTab("doc-2");
    expect(showNewMind).toHaveBeenCalledWith(
      { id: "mind-new", title: "Harbour report" },
      undefined,
      undefined,
    );
  } finally {
    useAppStore.setState({ showNewMind: originalShowNewMind, layout: null });
  }
});
