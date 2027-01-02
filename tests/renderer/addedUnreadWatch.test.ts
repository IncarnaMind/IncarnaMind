/**
 * A slow add whose undo line expired while files were still reading re-shows its line once the
 * last file finishes and at least one couldn't be read (#5038).
 */
import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Document, UnreadFile } from "../../src/core/api";

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
Object.assign(page.defaultView, { reportError: () => undefined });
Object.assign(globalThis, {
  window: page.defaultView,
  document: page,
  Node: page.defaultView.Node,
  Element: page.defaultView.Element,
  HTMLElement: page.defaultView.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
});

const listUnreadFiles = vi.fn<() => Promise<UnreadFile[]>>();

vi.mock("../../src/renderer/src/core", () => ({
  core: {
    on: () => () => undefined,
    listUnreadFiles: (...args: unknown[]) => listUnreadFiles(...(args as [])),
    olderVersionOf: () => Promise.resolve(null),
  },
  files: {},
}));

vi.mock("../../src/renderer/src/commands/keymap", () => ({
  shortcutLabel: () => "⌘Z",
}));

vi.mock("../../src/renderer/src/motion", () => ({
  useFade: () => undefined,
  useBreathing: () => undefined,
}));

import { useAllView } from "../../src/renderer/src/allView";
import { documentsAdded } from "../../src/renderer/src/changes";
import { useAddedUnreadWatch } from "../../src/renderer/src/components/AddedUnread";
import { HomeJustAdded } from "../../src/renderer/src/components/home/HomeJustAdded";
import { UndoLine } from "../../src/renderer/src/components/UndoLine";
import { latestAddedIds, useJustAdded } from "../../src/renderer/src/justAdded";
import { useAppStore } from "../../src/renderer/src/store";
import { type Undoable, useUndo } from "../../src/renderer/src/undo";

function doc(id: string, status: Document["status"]): Document {
  return {
    id,
    name: `${id}.pdf`,
    kind: "pdf",
    status,
    createdAt: "2026-10-01T00:00:00Z",
    updatedAt: "2026-10-01T00:00:00Z",
  } as Document;
}

function addChange(ids: string[]): Undoable {
  return {
    said: () => `Added ${ids.length} Documents`,
    addedDocuments: new Set(ids),
    undo: async () => undefined,
  };
}

function Host() {
  useAddedUnreadWatch();
  return createElement(UndoLine);
}

let container: HTMLDivElement | null = null;
let root: Root | null = null;

async function mount() {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(createElement(Host));
  });
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  listUnreadFiles.mockReset();
  useUndo.setState({
    done: [],
    undone: [],
    aside: [],
    line: null,
    running: null,
    making: 0,
    places: [],
  });
  useAppStore.setState({
    documents: [],
    layout: null,
    settings: { language: "en", motion: "off" } as never,
  });
  useAllView.setState({ batchIds: null });
  useJustAdded.setState({ ids: new Set(), last: new Set(), adds: [] });
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  container?.remove();
  container = null;
  root = null;
});

function unreadFile(id: string, reason: UnreadFile["reason"]): UnreadFile {
  return {
    id,
    documentId: id,
    name: `${id}.pdf`,
    extension: ".pdf",
    reason,
    pages: [],
  };
}

describe("useAddedUnreadWatch", () => {
  test("re-shows the add line once slow files finish with unread files", async () => {
    listUnreadFiles.mockResolvedValue([unreadFile("d1", "damaged"), unreadFile("d2", "password")]);
    await mount();
    const added = addChange(["d1", "d2"]);
    await act(async () => {
      useAppStore.setState({ documents: [doc("d1", "extracting"), doc("d2", "extracting")] });
      useUndo.getState().push(added);
    });
    // Simulate the 10 s expiry while extraction is still running.
    await act(async () => {
      useUndo.getState().dismiss();
    });
    expect(useUndo.getState().line).toBeNull();
    expect(listUnreadFiles).not.toHaveBeenCalled();

    // First file finishes; second is still reading.
    await act(async () => {
      useAppStore.setState({ documents: [doc("d1", "failed"), doc("d2", "extracting")] });
    });
    await flush();
    expect(useUndo.getState().line).toBeNull();
    expect(listUnreadFiles).not.toHaveBeenCalled();

    // Last file finishes; the line re-shows.
    await act(async () => {
      useAppStore.setState({ documents: [doc("d1", "failed"), doc("d2", "failed")] });
    });
    await flush();
    expect(useUndo.getState().line?.change).toBe(added);
    const callsAfterReshow = listUnreadFiles.mock.calls.length;
    expect(callsAfterReshow).toBeGreaterThanOrEqual(1);

    // Dismissing again and receiving another document update does not re-show a second time.
    await act(async () => {
      useUndo.getState().dismiss();
      useAppStore.setState({
        documents: [doc("d1", "failed"), doc("d2", "failed"), doc("d3", "ready")],
      });
    });
    await flush();
    expect(useUndo.getState().line).toBeNull();
    expect(listUnreadFiles).toHaveBeenCalledTimes(callsAfterReshow);
  });

  test("does not re-show when all slow files finish cleanly", async () => {
    listUnreadFiles.mockResolvedValue([]);
    await mount();
    const added = addChange(["d1", "d2"]);
    await act(async () => {
      useAppStore.setState({ documents: [doc("d1", "extracting"), doc("d2", "extracting")] });
      useUndo.getState().push(added);
      useUndo.getState().dismiss();
    });
    await act(async () => {
      useAppStore.setState({ documents: [doc("d1", "ready"), doc("d2", "ready")] });
    });
    await flush();
    expect(listUnreadFiles).toHaveBeenCalledTimes(1);
    expect(useUndo.getState().line).toBeNull();
  });

  test("does not re-show when the add was undone before extraction finished", async () => {
    listUnreadFiles.mockResolvedValue([unreadFile("d1", "damaged")]);
    await mount();
    const added = addChange(["d1"]);
    await act(async () => {
      useAppStore.setState({ documents: [doc("d1", "extracting")] });
      useUndo.getState().push(added);
    });
    await act(async () => {
      await useUndo.getState().undo();
      useAppStore.setState({ documents: [doc("d1", "failed")] });
    });
    await flush();
    expect(useUndo.getState().line).toBeNull();
    expect(listUnreadFiles).not.toHaveBeenCalled();
  });

  test("does not replace another active line, then shows the slow add once that line goes", async () => {
    listUnreadFiles.mockResolvedValue([unreadFile("d1", "damaged")]);
    await mount();
    const added = addChange(["d1"]);
    const other: Undoable = { said: () => "Moved folder", undo: async () => undefined };
    await act(async () => {
      useAppStore.setState({ documents: [doc("d1", "extracting")] });
      useUndo.getState().push(added);
      useUndo.getState().push(other);
    });
    await act(async () => {
      useAppStore.setState({ documents: [doc("d1", "failed")] });
    });
    await flush();
    expect(useUndo.getState().line?.change).toBe(other);
    expect(listUnreadFiles).not.toHaveBeenCalled();

    // Once the other line goes, the slow add's unread line appears (and only once).
    await act(async () => {
      useUndo.getState().dismiss();
    });
    await flush();
    expect(useUndo.getState().line?.change).toBe(added);
    expect(container?.querySelector('[data-testid="undo-action"]')).toBeNull();
    const callsAfter = listUnreadFiles.mock.calls.length;

    await act(async () => {
      useUndo.getState().dismiss();
    });
    await flush();
    expect(useUndo.getState().line).toBeNull();
    expect(listUnreadFiles).toHaveBeenCalledTimes(callsAfter);
  });

  test("restoring an older add keeps useJustAdded order unchanged and hides Undo when another change sits on top", async () => {
    listUnreadFiles.mockResolvedValue([unreadFile("d1", "damaged")]);
    await mount();
    const olderAdd = addChange(["d1"]);
    const undoLog: string[] = [];
    const newer: Undoable = {
      said: () => "Moved folder",
      undo: async () => {
        undoLog.push("newer");
      },
    };
    await act(async () => {
      useAppStore.setState({ documents: [doc("d1", "extracting")] });
      useUndo.getState().push(olderAdd);
      useUndo.getState().push(newer);
      useUndo.getState().dismiss();
    });
    const addsBefore = [...useJustAdded.getState().adds];
    expect(addsBefore).toHaveLength(1);

    await act(async () => {
      useAppStore.setState({ documents: [doc("d1", "failed")] });
    });
    await flush();
    expect(useUndo.getState().line?.change).toBe(olderAdd);
    expect(useJustAdded.getState().adds).toEqual(addsBefore);
    expect(container?.querySelector('[data-testid="undo-action"]')).toBeNull();
    expect(undoLog).toEqual([]);
  });
});

describe("Home just-added row and add Undo", () => {
  test("after two adds in a row, count and Show them use the last add only while Check keeps the draft from the first", async () => {
    const draft = {
      ...doc("draft-1", "ready"),
      name: "Harbour report.docx",
      kind: "docx" as const,
    };
    const source1 = { ...doc("src-1", "ready"), name: "Facts.md", kind: "markdown" as const };
    const source2 = { ...doc("src-2", "ready"), name: "Ramps.md", kind: "markdown" as const };
    const openLibrary = vi.fn();
    await act(async () => {
      useAppStore.setState({ documents: [draft, source1, source2], openLibrary });
      useUndo.getState().push(addChange([draft.id, source1.id]));
      useUndo.getState().push(addChange([source2.id]));
    });
    const { ids, adds } = useJustAdded.getState();
    const shownIds = latestAddedIds(ids, adds);
    expect([...shownIds]).toEqual([source2.id]);

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(
        createElement(HomeJustAdded, {
          ids,
          shownIds,
          adds,
          count: shownIds.size,
        }),
      );
    });
    expect(container.querySelector('[data-testid="home-just-added-count"]')?.textContent).toBe(
      "Added 1 Document",
    );
    expect(container.querySelector('[data-testid="home-just-added-check"]')?.textContent).toContain(
      "Harbour report",
    );

    const show = container.querySelector<HTMLButtonElement>('[data-testid="home-just-added-show"]');
    await act(async () => {
      show?.click();
    });
    expect(openLibrary).toHaveBeenCalledWith("all");
    expect([...(useAllView.getState().batchIds ?? [])]).toEqual([source2.id]);
    expect(useJustAdded.getState().ids.size).toBe(0);
  });

  test("Undo of an add clears All's batch filter after Show them and keeps remaining ids when only a subset is undone", async () => {
    const first = documentsAdded(["d1", "d2"], async () => [
      { kind: "document", id: "d1" },
      { kind: "document", id: "d2" },
    ]);
    useAllView.setState({ batchIds: new Set(["d1", "d2"]) });
    await first.undo();
    expect(useAllView.getState().batchIds).toBeNull();

    const second = documentsAdded(["d2"], async () => [{ kind: "document", id: "d2" }]);
    useAllView.setState({ batchIds: new Set(["d1", "d2"]) });
    await second.undo();
    expect([...(useAllView.getState().batchIds ?? [])]).toEqual(["d1"]);
  });

  test("opening a Note that already had a tab clears the just-added row on Home", async () => {
    const tabHome = {
      id: "tab-home",
      item: { kind: "home" as const },
      preview: false,
      pinned: false,
    };
    const tabMind = {
      id: "tab-mind",
      item: { kind: "mind" as const, mindId: "mind-1" },
      preview: false,
      pinned: false,
    };
    const makeLayout = (activeTabId: string) =>
      ({
        focusedGroupId: "g1",
        groups: [{ id: "g1", activeTabId, tabs: [tabHome, tabMind] }],
      }) as never;

    await act(async () => {
      useAppStore.setState({ documents: [doc("d1", "ready")], layout: makeLayout("tab-home") });
      useUndo.getState().push(addChange(["d1"]));
    });
    expect([...useJustAdded.getState().ids]).toEqual(["d1"]);

    await act(async () => {
      useAppStore.setState({ layout: makeLayout("tab-mind") });
    });
    expect(useJustAdded.getState().ids.size).toBe(0);
    expect([...useJustAdded.getState().last]).toEqual(["d1"]);
  });
});
