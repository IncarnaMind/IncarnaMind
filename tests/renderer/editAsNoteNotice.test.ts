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
