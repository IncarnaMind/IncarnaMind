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

import { useAddedUnreadWatch } from "../../src/renderer/src/components/AddedUnread";
import { UndoLine } from "../../src/renderer/src/components/UndoLine";
import { useJustAdded } from "../../src/renderer/src/justAdded";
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
    settings: { language: "en", motion: "off" } as never,
  });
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
